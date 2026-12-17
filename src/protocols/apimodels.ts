import { z } from "zod";
import type { HttpTransport } from "../http.ts";
import { httpProviderError, providerError, providerLabel } from "./errors.ts";
import {
  ProviderError,
  type GeneratedImage,
  type JobContext,
  type JobImages,
  type Modality,
  type ModelIdsResult,
  type ModelTarget,
  type ProtocolAdapter,
  type ProviderErrorKind,
  type ProviderTarget,
  type ReferenceImage,
  type SubmittedJob,
  type SubmittedVideoJob,
} from "./protocol.ts";
import { apimodelsGuide } from "./guides/apimodels.ts";
import { multipartBody } from "./multipart.ts";
import { sendToProvider } from "./send.ts";

/**
 * APIMODELS (https://apimodels.app/docs): asynchronous, for images and videos alike (ADR 0005). A Job is one or more
 * tasks submitted to `/images/generations` or `/video/generations`, each polled at the same path with `?task_id=` until
 * it completes. Every model reads its own subset of the request fields; this Protocol sets only the ones they share
 * and passes the rest through from `provider_options`.
 */

const errorSchema = z.object({
  code: z.number().optional(),
  msg: z.string().optional(),
  /** A retired model (410) only: the models to switch to. */
  replacement: z.string().optional(),
  alternatives: z.array(z.string()).optional(),
});

const submittedSchema = z.object({ data: z.object({ taskId: z.string().min(1) }) });

const taskSchema = z.object({
  data: z.object({
    state: z.string(),
    resultUrls: z.array(z.string()).nullish(),
    credits: z.number().nullish(),
    failCode: z.string().nullish(),
    failMsg: z.string().nullish(),
  }),
});

const errorKinds = ["auth", "balance", "refusal", "rate_limit", "unsupported", "rejected_option", "cancelled", "other"] as const satisfies readonly ProviderErrorKind[];
/** An image Job's handle also keeps how many tasks it asked for and why some were never submitted, so a resumed Job reports the same shortfall. */
const resumeSchema = z.object({
  taskIds: z.array(z.string()).min(1),
  requested: z.number().int().positive().optional(),
  submissionFailure: z.object({ kind: z.enum(errorKinds), message: z.string() }).optional(),
});

const videoResumeSchema = z.object({ taskId: z.string().min(1) });

const headers = (credential: string) => ({ authorization: `Bearer ${credential}` });
const baseUrlOf = (target: ProviderTarget) => target.baseUrl.replace(/\/+$/, "");

/** `options` are the `provider_options` keys the request sent, so a rejection naming one is reported as a rejected option. */
async function errorOf(response: Response, providerId: string, options: readonly string[] = []): Promise<ProviderError> {
  const parsed = errorSchema.safeParse(await response.json().catch(() => undefined));
  const error = parsed.success ? parsed.data : undefined;
  const message = error?.msg ?? (response.statusText || undefined);
  if (response.status === 410) {
    const instead = [...new Set([error?.replacement, ...(error?.alternatives ?? [])].filter((id): id is string => id !== undefined))];
    const advice = instead.length === 0 ? "" : ` Choose another Model: switch to ${instead.join(" or ")}.`;
    return providerError("unsupported", providerId, `HTTP 410: ${message ?? "the model has been retired."}${advice}`);
  }
  return httpProviderError(providerId, { status: response.status, message, options });
}

const uploadedSchema = z.object({ data: z.object({ publicUrl: z.string().min(1) }) });

/**
 * Uploads one reference image through APIMODELS' own `POST /files`, which answers with a public link: some models take
 * only links, and the User's images then reach no host but APIMODELS (ADR 0010).
 */
async function upload(image: ReferenceImage, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<string> {
  const { body, contentType } = multipartBody([], [{ name: "file", ...image }]);
  const init = { method: "POST", headers: { ...headers(target.credential), "content-type": contentType }, body };
  const failed = (error: Error) =>
    new ProviderError(
      error instanceof ProviderError ? error.kind : "other",
      `Could not upload the reference image ${image.fileName} to ${providerLabel(target.providerId)}. ${error.message}`,
    );
  let response: Response;
  try {
    response = await sendToProvider(http, target.providerId, `${baseUrlOf(target)}/files`, init, { context });
  } catch (error) {
    throw error instanceof ProviderError ? failed(error) : error;
  }
  if (!response.ok) throw failed(await errorOf(response, target.providerId));
  const parsed = uploadedSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw failed(providerError("other", target.providerId, "its answer to the upload had no link."));
  return parsed.data.data.publicUrl;
}

/** Uploads every image before any generation request, so a failed upload costs nothing. */
const uploadAll = (images: ReferenceImage[], target: ModelTarget, http: HttpTransport, context: JobContext) =>
  Promise.all(images.map((image) => upload(image, target, http, context)));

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
  const response = await sendToProvider(http, target.providerId, `${baseUrlOf(target)}${path}`, init, { context });
  if (!response.ok) throw await errorOf(response, target.providerId, options);
  const parsed = submittedSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw providerError("other", target.providerId, "its answer to the submission had no task id.");
  return parsed.data.data.taskId;
}

/**
 * The gap between two submissions of the same request. APIMODELS answers an identical request it got within 5 seconds
 * with the task it already has; it compares only the fields the model reads, so no field of litevision's own can tell
 * them apart.
 */
const submissionGapMs = 6_000;

/** How many times in a row a submission may still come back as a task this Job already has before litevision gives up on the rest. */
const maxMerges = 2;

/**
 * Submits `n` identical tasks one after another, each at least {@link submissionGapMs} after the one before; a task id
 * that comes back twice anyway is submitted again after another gap. Only when the first submission fails does the Job
 * fail; a later failure ends the submitting, and the Job keeps the tasks it has.
 */
async function submitTasks(
  n: number,
  path: string,
  body: Record<string, unknown>,
  options: readonly string[],
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
): Promise<{ taskIds: string[]; failure?: Error }> {
  const taskIds: string[] = [];
  let merges = 0;
  while (taskIds.length < n) {
    if (taskIds.length > 0) await context.wait(submissionGapMs);
    let taskId: string;
    try {
      taskId = await submitTask(path, body, options, target, http, context);
    } catch (error) {
      if (taskIds.length === 0 || !(error instanceof ProviderError)) throw error;
      return { taskIds, failure: error };
    }
    if (!taskIds.includes(taskId)) {
      taskIds.push(taskId);
      merges = 0;
      continue;
    }
    if (++merges > maxMerges) {
      return { taskIds, failure: providerError("other", target.providerId, `it kept answering every new request with task ${taskId}.`) };
    }
  }
  return { taskIds };
}

/**
 * The kind of a failed task, from its `failCode`. Its `retryable` is not read: APIMODELS sets it for a reference link
 * that cannot be fetched too, where sending the task again fails the same way, so the Agent decides.
 */
const failCodeKinds: Record<string, ProviderErrorKind> = {
  CONTENT_MODERATION: "refusal",
  INSUFFICIENT_BALANCE: "balance",
  INVALID_INPUT: "rejected_option",
};

/** Polls one task until it ends, and returns its result links and cost, or its typed error. */
async function pollTask(
  path: string,
  taskId: string,
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
): Promise<{ urls: string[]; cost?: number }> {
  const url = `${baseUrlOf(target)}${path}?task_id=${encodeURIComponent(taskId)}`;
  for (;;) {
    // A failed check is retried without submitting the task again.
    const response = await sendToProvider(http, target.providerId, url, { headers: headers(target.credential) }, { context, poll: true });
    if (!response.ok) throw await errorOf(response, target.providerId);
    const parsed = taskSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("other", target.providerId, `its status for task ${taskId} could not be read.`);
    const task = parsed.data.data;
    if (task.state === "completed") {
      const urls = task.resultUrls ?? [];
      if (urls.length === 0) throw providerError("other", target.providerId, `task ${taskId} completed without results.`);
      return { urls, ...(task.credits == null ? {} : { cost: task.credits }) };
    }
    if (task.state === "failed") {
      const kind = failCodeKinds[task.failCode ?? ""] ?? "other";
      throw providerError(kind, target.providerId, task.failMsg ?? task.failCode ?? `task ${taskId} failed.`);
    }
    // "pending" or "processing".
    await context.pause();
  }
}

/**
 * The video models that read their reference images from `images` (their docs pages say so); every other one reads
 * `reference_image_urls`, the field APIMODELS documents for all video models. This is the only wire format that
 * differs by model, so it is the only model-id rule here: the rest is the Parameter Guide.
 */
const referencesInImages = /^(grok-imagine-video|minimax-h3)/;

const imagePath = "/images/generations";
const videoPath = "/video/generations";

/** Polls a video task until it is made or has failed. */
function waitForVideo(taskId: string, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedVideoJob {
  return {
    resumeHandle: { taskId },
    async wait() {
      const { urls, cost } = await pollTask(videoPath, taskId, target, http, context);
      return { video: { url: urls[0]! }, ...(cost === undefined ? {} : { cost }) };
    },
  };
}

/**
 * Waits for every task of an image Job and keeps whatever images came back; only when none did does the Job fail.
 * `requested` is how many tasks the Job asked for, `submissionFailure` why it has fewer.
 */
function waitForImages(
  taskIds: string[],
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
  requested = taskIds.length,
  submissionFailure?: Error,
): SubmittedJob {
  return {
    resumeHandle: {
      taskIds,
      ...(requested === taskIds.length ? {} : { requested }),
      ...(submissionFailure === undefined
        ? {}
        : {
            submissionFailure: {
              kind: submissionFailure instanceof ProviderError ? submissionFailure.kind : "other",
              message: submissionFailure.message,
            },
          }),
    },
    async wait(): Promise<JobImages> {
      const settled = await Promise.allSettled(taskIds.map((taskId) => pollTask(imagePath, taskId, target, http, context)));
      const abandoned = settled.find((outcome) => outcome.status === "rejected" && !(outcome.reason instanceof ProviderError));
      if (abandoned !== undefined && abandoned.status === "rejected") throw abandoned.reason;
      const done = settled.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
      const failures = settled.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason as Error] : []));
      const missing = requested - taskIds.length + failures.length;
      if (submissionFailure !== undefined) failures.push(submissionFailure);
      const images = done.flatMap((result) => result.urls.map((url): GeneratedImage => ({ url })));
      if (images.length === 0) throw failures[0] ?? providerError("other", target.providerId, "it returned no images.");
      const costs = done.flatMap((result) => (result.cost === undefined ? [] : [result.cost]));
      return {
        images,
        ...(costs.length === 0 ? {} : { cost: costs.reduce((sum, cost) => sum + cost, 0) }),
        ...(missing === 0
          ? {}
          : { shortfall: `${missing} of ${requested} tasks at ${providerLabel(target.providerId)} failed: ${failures[0]!.message}` }),
      };
    },
  };
}

const modelListSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), aliases: z.array(z.string()).nullish(), modality: z.string().optional(), docs_url: z.string().nullish() }),
  ),
});

const balanceSchema = z.object({ data: z.object({ balance: z.number(), currency: z.string().optional() }) });

/** Reaches the Provider for the settings page, where a failure is a plain-language message, not a Job error. */
async function settingsRequest(url: string, target: ProviderTarget, http: HttpTransport): Promise<Response | string> {
  const label = providerLabel(target.providerId);
  let response: Response;
  try {
    response = await http(url, { headers: headers(target.credential) });
  } catch (error) {
    return `Could not reach ${label}: ${(error as Error).message}`;
  }
  if (!response.ok) return (await errorOf(response, target.providerId)).message;
  return response;
}

/** The public `GET /models`, keeping the image and video models. */
async function fetchModelIds(target: ProviderTarget, http: HttpTransport): Promise<ModelIdsResult> {
  const response = await settingsRequest(`${baseUrlOf(target)}/models`, target, http);
  if (typeof response === "string") return { ok: false, message: response };
  const parsed = modelListSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return { ok: false, message: `${providerLabel(target.providerId)} answered, but not with an APIMODELS model list. Check the base URL.` };
  const modalities: Record<string, Modality> = {};
  for (const model of parsed.data.data) {
    if (model.modality === "image" || model.modality === "video") modalities[model.id] = model.modality;
  }
  return { ok: true, modelIds: Object.keys(modalities).sort(), modalities };
}

export const apimodels: ProtocolAdapter = {
  /** The public model list names each model's own docs page, but not its parameters. */
  async fetchModelInfo(target, http) {
    const response = await http(`${baseUrlOf(target)}/models`, { headers: headers(target.credential) });
    if (!response.ok) throw await errorOf(response, target.providerId);
    const parsed = modelListSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("other", target.providerId, "its model list could not be read.");
    const wanted = target.modelId.toLowerCase();
    const model = parsed.data.data.find((entry) => [entry.id, ...(entry.aliases ?? [])].some((id) => id.toLowerCase() === wanted));
    return model?.docs_url == null ? undefined : { docsUrl: model.docs_url };
  },

  parameterGuide: (modelId, modality) => apimodelsGuide(modelId, modality),

  // APIMODELS has an image docs index but none for video.
  docsUrl: (modelId, modality = "image") =>
    apimodelsGuide(modelId, modality)?.sources[0] ?? (modality === "image" ? "https://apimodels.app/docs/image" : "https://apimodels.app/docs"),

  requestFields: {
    image: { shape: ["aspect_ratio", "size"], resolution: "resolution", format: "output_format" },
    video: { shape: ["aspect_ratio"], duration: "duration", resolution: "resolution" },
  },

  reservedOptions: ["model", "prompt", "async", "image_urls"],

  async submit(request, target, http, context) {
    const imageUrls = await uploadAll(request.references, target, http, context);
    const body = {
      model: target.modelId,
      prompt: request.prompt,
      ...(imageUrls.length === 0 ? {} : { image_urls: imageUrls }),
      ...request.providerOptions,
      async: true,
    };
    const { taskIds, failure } = await submitTasks(request.n, imagePath, body, Object.keys(request.providerOptions), target, http, context);
    return waitForImages(taskIds, target, http, context, request.n, failure);
  },

  reservedVideoOptions: ["model", "prompt", "async", "first_frame_url", "last_frame_url", "reference_image_urls", "images"],

  async submitVideo(request, target, http, context) {
    const [firstUrl, lastUrl] = await Promise.all(
      [request.firstFrame, request.lastFrame].map((frame) => (frame === undefined ? undefined : upload(frame, target, http, context))),
    );
    const referenceUrls = await uploadAll(request.references, target, http, context);
    const referenceField = referencesInImages.test(target.modelId) ? "images" : "reference_image_urls";
    const body = {
      model: target.modelId,
      prompt: request.prompt,
      ...(firstUrl === undefined ? {} : { first_frame_url: firstUrl }),
      ...(referenceUrls.length === 0 ? {} : { [referenceField]: referenceUrls }),
      ...(lastUrl === undefined ? {} : { last_frame_url: lastUrl }),
      ...request.providerOptions,
      async: true,
    };
    const taskId = await submitTask(videoPath, body, Object.keys(request.providerOptions), target, http, context);
    return waitForVideo(taskId, target, http, context);
  },

  resumeVideo(handle, target, http, context) {
    const parsed = videoResumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task id to pick the video Job up from.");
    return waitForVideo(parsed.data.taskId, target, http, context);
  },

  resume(handle, target, http, context) {
    const parsed = resumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task ids to pick the Job up from.");
    const { taskIds, requested, submissionFailure } = parsed.data;
    const failure = submissionFailure === undefined ? undefined : new ProviderError(submissionFailure.kind, submissionFailure.message);
    return waitForImages(taskIds, target, http, context, requested, failure);
  },

  /** The model list is public, so the balance is what checks the Credential. */
  async testConnection(target, http) {
    const response = await settingsRequest(`${baseUrlOf(target)}/balance`, target, http);
    if (typeof response === "string") return { ok: false, message: response };
    const parsed = balanceSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) return { ok: false, message: `${providerLabel(target.providerId)} answered, but not with an APIMODELS balance. Check the base URL.` };
    const { balance, currency = "USD" } = parsed.data.data;
    return { ok: true, message: `Connected to Provider "${target.providerId}". Its balance is ${balance} ${currency}.` };
  },

  listModelIds: fetchModelIds,
};
