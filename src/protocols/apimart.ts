import { z } from "zod";
import type { HttpTransport } from "../http.ts";
import { classifyProviderError, httpProviderError, providerError, providerLabel } from "./errors.ts";
import {
  ProviderError,
  type GeneratedImage,
  type JobContext,
  type JobImages,
  type Modality,
  type ModelIdsResult,
  type ModelTarget,
  type ProtocolAdapter,
  type ProviderTarget,
  type ReferenceImage,
  type SubmittedJob,
  type SubmittedMusicJob,
} from "./protocol.ts";
import { apimartGuide, apimartMusicGuide } from "./guides/apimart.ts";
import { multipartBody } from "./multipart.ts";
import { sendToProvider } from "./send.ts";
import { gatherTaskImages, tasksFromHandle, tasksHandle, tasksHandleSchema, type SubmittedTasks } from "./tasks.ts";

/**
 * APIMart (https://docs.apimart.ai/en): asynchronous. A Job is one or more tasks submitted to `/images/generations`,
 * or to a model's own route such as Midjourney's `/midjourney/generations`, each polled at `/tasks/{task_id}` until it
 * completes. Result links expire after 24 hours, so the Job runner
 * downloads them as soon as a task completes. Every model has its own docs page and request fields; this Protocol sets
 * only the fields they share and passes the rest through from `provider_options`. Music is one task submitted to
 * `/music/generations` and polled at `/music/tasks/{task_id}`.
 */

const docsBase = "https://docs.apimart.ai/en/api-reference/images";

const errorSchema = z.object({
  error: z.object({
    code: z.union([z.number(), z.string()]).nullish(),
    message: z.string().optional(),
    type: z.string().nullish(),
  }),
});

const taskErrorSchema = errorSchema.shape.error.extend({ reason: z.string().nullish() });

const submittedSchema = z.object({
  data: z.array(z.object({ task_id: z.string() })).min(1),
});

const taskSchema = z.object({
  data: z.object({
    status: z.string(),
    cost: z.number().optional(),
    result: z
      .object({
        images: z
          .array(
            z.object({
              url: z.union([z.array(z.string()), z.string()]),
              /** On a layered SVG only, whose `url` also links a flattened PNG preview of it. */
              svg_url: z.string().optional(),
            }),
          )
          .optional(),
      })
      .nullish(),
    error: taskErrorSchema.nullish(),
  }),
});

const musicTaskSchema = z.object({
  data: taskSchema.shape.data.extend({
    result: z.object({ music: z.array(z.object({ audio_url: z.string().nullish(), lyrics: z.string().nullish() })).optional() }).nullish(),
  }),
});

/**
 * The Midjourney prompt flags a failed task's message names, e.g. `q` and `quality` in "--q / --quality is not
 * supported by niji 8": the fields it rejected, which its other words (here `niji`) are not.
 */
const flagsNamed = (message = "") => [...new Set([...message.matchAll(/--([a-z]+)/gi)].map((match) => match[1]!.toLowerCase()))];

/** What APIMart appends to the error of a refunded task; it says nothing about why the task failed. */
const refundNote = /\s*Any deducted quota has been refunded automatically\.?/i;

const resumeSchema = tasksHandleSchema.extend({ svg: z.boolean().optional() });

/**
 * Whether the request asks for a layered SVG. Its result's `url` then lists the SVG first and a flattened PNG preview
 * of it second, which is no result of its own (GPT Image 2.6 also names it in `svg_url`; Nano Banana 3 does not).
 */
const asksForSvg = (options: Record<string, unknown>) =>
  options.output_format === "svg" || options.task === "svg" || options.generation_type === "svg_layering";

interface KnownModel {
  matches: RegExp;
  docsPage: string;
  /** True when one task makes all `n` images; otherwise each image is its own task. */
  batches: boolean;
  /**
   * A model served on a route of its own rather than `/images/generations`, which names the model itself and makes a
   * fixed number of images per task: a Job submits as many tasks as it takes to reach `n` (ADR 0010).
   */
  route?: { path: string; imagesPerTask: number };
}

/**
 * The models whose docs page litevision knows, and whether one task makes all `n` images (their docs give `n` a
 * range, as their Parameter Guide entries say). Any other model gets one task per image, which always works.
 */
const knownModels: KnownModel[] = [
  { matches: /^gpt-image-2-official$/, docsPage: "gpt-image-2/official", batches: true },
  { matches: /^gpt-image-2(-ext)?$/, docsPage: "gpt-image-2/generation", batches: false },
  { matches: /^gpt-image-2\.5-(flare|sunburst)$/, docsPage: "gpt-image-2.5/generation", batches: true },
  { matches: /^gpt-image-2\.6-(flare|sunburst)$/, docsPage: "gpt-image-2.6/generation", batches: true },
  { matches: /^gpt-image-2\.5-ext$/, docsPage: "gpt-image-2.5-ext/generation", batches: true },
  { matches: /^gpt-image-2\.6-ext$/, docsPage: "gpt-image-2.6-ext/generation", batches: false },
  { matches: /^gpt-image-1(\.5)?(-official)?$/, docsPage: "gpt-image-1/generation", batches: true },
  { matches: /^gemini-nano-banana-3$/, docsPage: "gemini-nano-banana-3/generation", batches: true },
  { matches: /^gemini-nano-banana-2\.1$/, docsPage: "gemini-nano-banana-2.1/generation", batches: true },
  { matches: /^(gemini-3\.1-flash-lite-image(-ext)?|nano-banana-2-lite)$/, docsPage: "gemini-3.1-flash/generation-lite", batches: true },
  { matches: /^(gemini-3-pro-image-preview(-official)?|nano-banana-pro(-ext)?)$/, docsPage: "gemini-3-pro/generation", batches: false },
  // Seedream takes `n` up to 15, but text-to-image alone cannot make several in one task, so each image is its own.
  { matches: /^seedream-4[.-]5$/i, docsPage: "seedream-4.5/generation", batches: false },
  // Only `/midjourney/generations` bills an Imagine; `/images/generations` answers that `midjourney` has no price (#84).
  { matches: /^midjourney$/, docsPage: "midjourney/imagine", batches: false, route: { path: "midjourney/generations", imagesPerTask: 4 } },
];

const known = (modelId: string) => knownModels.find((model) => model.matches.test(modelId));

const headers = (credential: string) => ({ authorization: `Bearer ${credential}` });
const baseUrlOf = (target: ProviderTarget) => target.baseUrl.replace(/\/+$/, "");

/** `options` are the `provider_options` keys the request sent, so a rejection naming one is reported as a rejected option. */
async function errorOf(response: Response, providerId: string, options: readonly string[] = []): Promise<ProviderError> {
  const parsed = errorSchema.safeParse(await response.json().catch(() => undefined));
  const error = parsed.success ? parsed.data.error : undefined;
  return httpProviderError(providerId, {
    status: response.status,
    codes: [error?.type],
    message: error?.message ?? (response.statusText || undefined),
    options,
  });
}

const uploadedSchema = z.object({ url: z.string().min(1) });

/**
 * Uploads one reference image through APIMart's own `POST /uploads/images`, which answers with a public link: some
 * models take only links, and the User's images then reach no host but APIMart (ADR 0010).
 */
async function uploadReference(reference: ReferenceImage, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<string> {
  const { body, contentType } = multipartBody([], [{ name: "file", ...reference }]);
  const init = { method: "POST", headers: { ...headers(target.credential), "content-type": contentType }, body };
  const failed = (error: Error) =>
    new ProviderError(error instanceof ProviderError ? error.kind : "other", `Could not upload the reference image ${reference.fileName} to APIMart. ${error.message}`);
  let response: Response;
  try {
    response = await sendToProvider(http, target.providerId, `${baseUrlOf(target)}/uploads/images`, init, { context });
  } catch (error) {
    throw error instanceof ProviderError ? failed(error) : error;
  }
  if (!response.ok) throw failed(await errorOf(response, target.providerId));
  const parsed = uploadedSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw failed(providerError("other", target.providerId, "its answer to the upload had no link."));
  return parsed.data.url;
}

async function submitTask(
  path: string,
  body: Record<string, unknown>,
  options: readonly string[],
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
): Promise<string> {
  const init = {
    method: "POST",
    headers: { ...headers(target.credential), "content-type": "application/json" },
    body: JSON.stringify(body),
  };
  const response = await sendToProvider(http, target.providerId, `${baseUrlOf(target)}/${path}`, init, { context });
  if (!response.ok) throw await errorOf(response, target.providerId, options);
  const parsed = submittedSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw providerError("other", target.providerId, "its answer to the submission had no task id.");
  return parsed.data.data[0]!.task_id;
}

/** Polls the task at `path` until it completes and returns it, or throws its typed error. */
async function pollTask<Task extends z.infer<typeof taskSchema>["data"] | z.infer<typeof musicTaskSchema>["data"]>(
  path: string,
  taskId: string,
  schema: z.ZodType<{ data: Task }>,
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
): Promise<Task> {
  // `language=en` asks for the error message of a failed task in English.
  const url = `${baseUrlOf(target)}/${path}/${encodeURIComponent(taskId)}?language=en`;
  for (;;) {
    // A failed check is retried without submitting the task again.
    const response = await sendToProvider(http, target.providerId, url, { headers: headers(target.credential) }, { context, poll: true });
    if (!response.ok) throw await errorOf(response, target.providerId);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("other", target.providerId, `its status for task ${taskId} could not be read.`);
    const task = parsed.data.data;
    if (task.status === "completed") return task;
    if (task.status === "failed") {
      const error = task.error ?? undefined;
      // A Midjourney task fails this way on a field its version does not take, e.g. `quality` on Niji 8 (#84).
      const kind =
        error?.reason === "invalid_parameter"
          ? "rejected_option"
          : classifyProviderError({
              status: typeof error?.code === "number" ? error.code : 0,
              codes: [error?.type],
              message: error?.message?.replace(refundNote, ""),
            });
      throw providerError(kind, target.providerId, error?.message ?? `task ${taskId} failed.`, kind === "rejected_option" ? flagsNamed(error?.message) : []);
    }
    if (task.status === "cancelled") throw providerError("other", target.providerId, `task ${taskId} was cancelled.`);
    // "pending" or "processing", or for music "unknown", which APIMart says to keep checking.
    await context.pause();
  }
}

/** The images of one task, once it completes. */
async function pollImages(taskId: string, svg: boolean, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<JobImages> {
  const task = await pollTask("tasks", taskId, taskSchema, target, http, context);
  const images = (task.result?.images ?? [])
    .flatMap((image) => image.svg_url ?? (svg ? [image.url].flat().slice(0, 1) : image.url))
    .map((url): GeneratedImage => ({ url }));
  if (images.length === 0) throw providerError("other", target.providerId, `task ${taskId} completed without images.`);
  return { images, ...(task.cost === undefined ? {} : { cost: task.cost }) };
}

const musicResumeSchema = z.object({ musicTaskId: z.string().min(1) });

/** Waits for a music task: every track it made, and their lyrics, once each where the tracks sing the same ones. */
function waitForMusic(musicTaskId: string, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedMusicJob {
  return {
    resumeHandle: { musicTaskId },
    async wait() {
      const task = await pollTask("music/tasks", musicTaskId, musicTaskSchema, target, http, context);
      const music = task.result?.music ?? [];
      const tracks = music.flatMap(({ audio_url }) => (audio_url ? [{ url: audio_url }] : []));
      if (tracks.length === 0) throw providerError("other", target.providerId, `task ${musicTaskId} completed without music.`);
      const lyrics = [...new Set(music.flatMap(({ lyrics }) => (lyrics?.trim() ? [lyrics.trim()] : [])))].join("\n\n");
      return { tracks, ...(lyrics === "" ? {} : { lyrics }), ...(task.cost === undefined ? {} : { cost: task.cost }) };
    },
  };
}

/**
 * The music models of `/music/generations`, which APIMart's model list does not say are music, and the field each reads
 * the prompt from. Any other model id gets `prompt`.
 */
const musicModels: Record<string, { promptField: string }> = {
  "ai-music": { promptField: "prompt" },
  flowmusic: { promptField: "sound_prompt" },
};

/** Waits for every task of a Job; see {@link gatherTaskImages}. */
function waitForTasks(tasks: SubmittedTasks, svg: boolean, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedJob {
  return {
    resumeHandle: svg ? { ...tasksHandle(tasks), svg } : tasksHandle(tasks),
    wait: () => gatherTaskImages(tasks, target.providerId, (taskId) => pollImages(taskId, svg, target, http, context)),
  };
}

/** `GET /models/{model}/schema` answers with the request's JSON Schema at the top level, beside its endpoint and version. */
const schemaResponse = z.object({ input_schema: z.unknown() });

const modelListSchema = z.object({
  data: z.array(z.object({ id: z.string(), category: z.string().optional() })),
});

/** `GET {baseUrl}/models` with categories, keeping only image models, and the music models APIMart's docs name. */
async function fetchModelIds(target: ProviderTarget, http: HttpTransport): Promise<ModelIdsResult> {
  const label = providerLabel(target.providerId);
  let response: Response;
  try {
    response = await http(`${baseUrlOf(target)}/models?expand=category&category=image`, { headers: headers(target.credential) });
  } catch (error) {
    return { ok: false, message: `Could not reach ${label}: ${(error as Error).message}` };
  }
  if (!response.ok) {
    const parsed = errorSchema.safeParse(await response.json().catch(() => undefined));
    const detail = parsed.success ? parsed.data.error.message : response.statusText;
    return { ok: false, message: `${label} returned HTTP ${response.status}: ${detail}` };
  }
  const parsed = modelListSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return { ok: false, message: `${label} answered, but not with an APIMart model list. Check the base URL.` };
  const ids = parsed.data.data.filter((model) => model.category === "image").map((model) => model.id);
  const modalities: Record<string, Modality> = {
    ...Object.fromEntries(ids.map((id) => [id, "image" as const])),
    ...Object.fromEntries(Object.keys(musicModels).map((id) => [id, "music" as const])),
  };
  return { ok: true, modelIds: Object.keys(modalities).sort(), modalities };
}

export const apimart: ProtocolAdapter = {
  async fetchModelInfo(target, http) {
    // APIMart answers most model ids with one generic schema, so the Parameter Guide wins wherever it covers the model
    // id, and the schema only fills the gaps (ADR 0019).
    if (apimartGuide(target.modelId) !== undefined || apimartMusicGuide(target.modelId) !== undefined) return undefined;
    const response = await http(`${baseUrlOf(target)}/models/${encodeURIComponent(target.modelId)}/schema`, {
      headers: headers(target.credential),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw await errorOf(response, target.providerId);
    const parsed = schemaResponse.safeParse(await response.json());
    const parameterSchema = parsed.success ? parsed.data.input_schema : undefined;
    return parameterSchema === undefined ? undefined : { parameterSchema };
  },

  docsUrl: (modelId, modality) => {
    if (modality === "music") return apimartMusicGuide(modelId)?.sources[0] ?? "https://docs.apimart.ai/en";
    const model = known(modelId);
    return model === undefined ? "https://docs.apimart.ai/en" : `${docsBase}/${model.docsPage}`;
  },

  parameterGuide: (modelId, modality) => (modality === "image" ? apimartGuide(modelId) : modality === "music" ? apimartMusicGuide(modelId) : undefined),

  requestFields: { image: { shape: ["size"], resolution: "resolution" }, music: { shape: [], format: "audio_format" } },

  reservedOptions: ["model", "prompt", "image_urls"],

  async submit(request, target, http, context) {
    const model = known(target.modelId);
    // Every upload finishes before any generation request, so a failed one costs nothing.
    const imageUrls = await Promise.all(request.references.map((reference) => uploadReference(reference, target, http, context)));
    const references = imageUrls.length === 0 ? {} : { image_urls: imageUrls };
    const route = model?.route;
    const batches = model?.batches ?? false;
    const [path, body, taskCount] =
      route === undefined
        ? ["images/generations", { model: target.modelId, prompt: request.prompt, n: batches ? request.n : 1, ...references, ...request.providerOptions }, batches ? 1 : request.n]
        : [route.path, { prompt: request.prompt, ...references, ...request.providerOptions }, Math.ceil(request.n / route.imagesPerTask)];
    const options = Object.keys(request.providerOptions);
    const settled = await Promise.allSettled(Array.from({ length: taskCount }, () => submitTask(path, body, options, target, http, context)));
    const taskIds = settled.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
    const failures = settled.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason as Error] : []));
    if (taskIds.length === 0) throw failures[0]!;
    const tasks: SubmittedTasks = { taskIds, requested: settled.length, ...(failures.length === 0 ? {} : { submissionFailure: failures[0] }) };
    return waitForTasks(tasks, asksForSvg(request.providerOptions), target, http, context);
  },

  resume(handle, target, http, context) {
    const parsed = resumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task ids to pick the Job up from.");
    return waitForTasks(tasksFromHandle(parsed.data), parsed.data.svg ?? false, target, http, context);
  },

  // Between them, the fields every music model reads the prompt from.
  reservedMusicOptions: ["model", "prompt", "sound_prompt"],

  async submitMusic(request, target, http, context) {
    if (request.references.length > 0) {
      throw providerError("unsupported", target.providerId, "its music generation takes no references, so nothing was sent. Leave out `references` and describe the music in the prompt.");
    }
    const promptField = musicModels[target.modelId.toLowerCase()]?.promptField ?? "prompt";
    const body = { model: target.modelId, [promptField]: request.prompt, ...request.providerOptions };
    const taskId = await submitTask("music/generations", body, Object.keys(request.providerOptions), target, http, context);
    return waitForMusic(taskId, target, http, context);
  },

  resumeMusic(handle, target, http, context) {
    const parsed = musicResumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task id to pick the music Job up from.");
    return waitForMusic(parsed.data.musicTaskId, target, http, context);
  },

  async testConnection(target, http) {
    const list = await fetchModelIds(target, http);
    if (!list.ok) return list;
    return { ok: true, message: `Connected to Provider "${target.providerId}". It offers ${Object.values(list.modalities ?? {}).filter((modality) => modality === "image").length} image model id(s).` };
  },

  listModelIds: fetchModelIds,
};
