import { z } from "zod";
import type { HttpTransport } from "../http.ts";
import { catalog, localModelOf } from "../local/catalog.ts";
import { httpProviderError, providerError } from "./errors.ts";
import { sdcppGuide } from "./guides/sdcpp.ts";
import { sendToProvider } from "./send.ts";
import type { GeneratedImage, JobContext, JobImages, ModelTarget, ProtocolAdapter, SubmittedJob } from "./protocol.ts";

/**
 * stable-diffusion.cpp's `sd-server`, a Runtime on the User's own machine: no account, no Credential. Jobs go through
 * its native asynchronous API. A Model's model id is the id of a recipe in the Runtime's model folder whose `models`
 * name the weight files; a built-in recipe names none. Each Job names its recipe, and the Runtime loads it, with those
 * files, in place of whatever it holds when the Job starts. A Model that edits only with a LoRA gets it on each Job with
 * References.
 */

const docs = "https://github.com/leejet/stable-diffusion.cpp/blob/master/examples/server/api.md";

const errorSchema = z.object({ error: z.string().optional(), message: z.string().optional(), code: z.string().optional() });

const submittedSchema = z.object({ id: z.string() });

const jobSchema = z.object({
  status: z.string(),
  result: z.object({ images: z.array(z.object({ b64_json: z.string() })) }).nullish(),
  error: z.object({ code: z.string().optional(), message: z.string().optional() }).nullish(),
});

const baseUrlOf = (target: { baseUrl: string }) => target.baseUrl.replace(/\/+$/, "");

/**
 * The typed error for an error answer: sd-server says what went wrong in `error`, sometimes with more in `message`,
 * and about the Model the request names, a `code`.
 */
async function errorOf(response: Response, providerId: string, options: readonly string[] = []) {
  const parsed = errorSchema.safeParse(await response.json().catch(() => undefined));
  const body = parsed.success ? parsed.data : {};
  const message = [body.error, body.message].filter((part) => part !== undefined).join(": ") || response.statusText || "no reason given";
  return httpProviderError(providerId, { status: response.status, codes: [body.code], message, options });
}

/** The LoRA a Model litevision installs edits with, as sd-server names it in `loras/`; none for most. */
const editLoraOf = (modelId: string) => localModelOf(catalog, modelId)?.editLora?.name;

const dataUrl = (reference: { mimeType: string; bytes: Uint8Array }) =>
  `data:${reference.mimeType};base64,${Buffer.from(reference.bytes).toString("base64")}`;

/** Polls sd-server's task for a Job until it ends and returns its images, or its typed error. */
async function pollJob(jobId: string, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<JobImages> {
  const url = `${baseUrlOf(target)}/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`;
  for (;;) {
    const response = await sendToProvider(http, target.providerId, url, undefined, { context, poll: true });
    if (response.status === 404 || response.status === 410) {
      throw providerError(
        "other",
        target.providerId,
        `the Runtime no longer has task ${jobId}: sd-server forgets every task when it restarts, and keeps a finished one for a day when litevision started it, else for 10 minutes by default. Generate again.`,
      );
    }
    if (!response.ok) throw await errorOf(response, target.providerId);
    const parsed = jobSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("other", target.providerId, `its status for task ${jobId} could not be read.`);
    const job = parsed.data;
    if (job.status === "completed") {
      const images = (job.result?.images ?? []).map((image): GeneratedImage => ({ bytes: Buffer.from(image.b64_json, "base64") }));
      if (images.length === 0) throw providerError("other", target.providerId, `task ${jobId} completed without images.`);
      return { images };
    }
    if (job.status === "cancelled") throw providerError("cancelled", target.providerId, job.error?.message ?? `task ${jobId} cancelled.`);
    if (job.status === "failed") {
      throw providerError("other", target.providerId, job.error?.message ?? `task ${jobId} ${job.status}.`);
    }
    // "queued" or "generating".
    await context.pause();
  }
}

function waitForJob(jobId: string, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedJob {
  return { resumeHandle: { jobId }, wait: () => pollJob(jobId, target, http, context) };
}

export const sdcpp: ProtocolAdapter = {
  needsCredential: false,

  onRuntime: true,

  docsUrl: () => `${docs}#post-sdcppv1img_gen`,

  requestFields: { image: { shape: [{ width: "width", height: "height" }], format: "output_format" } },

  parameterGuide: (modelId, modality) => (modality === "image" ? sdcppGuide(modelId) : undefined),

  reservedOptions: ["model", "prompt", "ref_images"],

  async submit(request, target, http, context) {
    const editLora = request.references.length === 0 ? undefined : editLoraOf(target.modelId);
    const body = {
      prompt: request.prompt,
      batch_count: request.n,
      model: { recipe: target.modelId },
      ...(request.references.length === 0 ? {} : { ref_images: request.references.map(dataUrl) }),
      ...(editLora === undefined ? {} : { lora: [{ path: editLora, multiplier: 1 }] }),
      ...request.providerOptions,
    };
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    const response = await sendToProvider(http, target.providerId, `${baseUrlOf(target)}/sdcpp/v1/img_gen`, init, { context });
    if (!response.ok) throw await errorOf(response, target.providerId, Object.keys(request.providerOptions));
    const parsed = submittedSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("other", target.providerId, "its answer to the submission had no task id.");
    return waitForJob(parsed.data.id, target, http, context);
  },

  resume(handle, target, http, context) {
    return waitForJob(String(handle.jobId), target, http, context);
  },

  /** sd-server cancels a queued task at once, and a generating one at its next step; the Model stays loaded. */
  async cancel(handle, target, http) {
    const url = `${baseUrlOf(target)}/sdcpp/v1/jobs/${encodeURIComponent(String(handle.jobId))}/cancel`;
    const response = await http(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch((error: Error) => {
      throw providerError("other", target.providerId, `cancelling task ${String(handle.jobId)} failed: ${error.message}`);
    });
    // A task the Runtime no longer has, or one already finished, needs no cancelling.
    if (!response.ok && response.status !== 404 && response.status !== 409 && response.status !== 410) throw await errorOf(response, target.providerId);
  },
};
