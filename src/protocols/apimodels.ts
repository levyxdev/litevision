import { z } from "zod";
import type { HttpTransport } from "../http.ts";
import { httpProviderError, providerError, providerLabel } from "./errors.ts";
import {
  ProviderError,
  type GeneratedImage,
  type JobContext,
  type Modality,
  type ModelIdsResult,
  type ModelTarget,
  type ProtocolAdapter,
  type ProviderErrorKind,
  type ProviderTarget,
  type ReferenceImage,
  type SubmittedJob,
  type SubmittedSoundJob,
  type SubmittedVideoJob,
} from "./protocol.ts";
import { apimodelsGuide } from "./guides/apimodels.ts";
import { multipartBody } from "./multipart.ts";
import { sendToProvider } from "./send.ts";
import { gatherTaskImages, tasksFromHandle, tasksHandle, tasksHandleSchema, type SubmittedTasks } from "./tasks.ts";

/**
 * APIMODELS (https://apimodels.app/docs): asynchronous, for images, videos and sounds alike (ADR 0005, ADR 0022). A Job
 * is one or more tasks submitted to `/images/generations`, `/video/generations` or `/audio/generations`, each polled at
 * the same path with `?task_id=` until it completes. Every model reads its own subset of the request fields; this Protocol sets only the ones they share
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
 * Uploads one Reference through APIMODELS' own `POST /files`, which answers with a public link: some models take only
 * links, and the User's files then reach no host but APIMODELS (ADR 0010). It takes images, sounds and videos.
 */
async function upload(image: ReferenceImage, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<string> {
  const { body, contentType } = multipartBody([], [{ name: "file", ...image }]);
  const init = { method: "POST", headers: { ...headers(target.credential), "content-type": contentType }, body };
  const failed = (error: Error) =>
    new ProviderError(
      error instanceof ProviderError ? error.kind : "other",
      `Could not upload the ${image.mimeType.startsWith("image/") ? "reference image" : "Reference"} ${image.fileName} to ${providerLabel(target.providerId)}. ${error.message}`,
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
): Promise<SubmittedTasks> {
  const taskIds: string[] = [];
  let merges = 0;
  while (taskIds.length < n) {
    if (taskIds.length > 0) await context.wait(submissionGapMs);
    let taskId: string;
    try {
      taskId = await submitTask(path, body, options, target, http, context);
    } catch (error) {
      if (taskIds.length === 0 || !(error instanceof ProviderError)) throw error;
      return { taskIds, requested: n, submissionFailure: error };
    }
    if (!taskIds.includes(taskId)) {
      taskIds.push(taskId);
      merges = 0;
      continue;
    }
    if (++merges > maxMerges) {
      return { taskIds, requested: n, submissionFailure: providerError("other", target.providerId, `it kept answering every new request with task ${taskId}.`) };
    }
  }
  return { taskIds, requested: n };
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

/** Waits for every task of an image Job; see {@link gatherTaskImages}. */
function waitForImages(tasks: SubmittedTasks, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedJob {
  return {
    resumeHandle: tasksHandle(tasks),
    wait: () =>
      gatherTaskImages(tasks, target.providerId, async (taskId) => {
        const { urls, cost } = await pollTask(imagePath, taskId, target, http, context);
        return { images: urls.map((url): GeneratedImage => ({ url })), ...(cost === undefined ? {} : { cost }) };
      }),
  };
}

const audioPath = "/audio/generations";

const referenceKinds = ["video", "audio", "image"] as const;
type ReferenceKind = (typeof referenceKinds)[number];
/** One Reference of each kind, and what a model that reads the kind takes, as an error names them. */
const oneOfKind: Record<ReferenceKind, string> = { video: "a video", audio: "an audio file", image: "an image" };
const kindAsRead: Record<ReferenceKind, string> = { video: "a video", audio: "audio files", image: "an image" };

/** Where one sound model reads the prompt and each kind of Reference from. */
interface SoundModel {
  /** The field the prompt goes in, where it is not `prompt`. */
  promptField?: string;
  /** The field each kind of Reference goes in; the model reads no Reference of a kind that has none. */
  referenceFields: Partial<Record<ReferenceKind, string>>;
  /** The video field holds one link where the others hold a list. */
  oneVideo?: true;
}

/**
 * The sound-effect models of `/audio/generations`, which APIMODELS' model list marks `audio` like its speech and
 * transcription models (ADR 0022), with the fields its docs give each (docs/kling-audio, docs/seed-audio).
 */
const soundModels: Record<string, SoundModel> = {
  "eleven-sfx-v3": { referenceFields: {} },
  "kling-sound-effects": { referenceFields: {} },
  "kling-video-to-audio": { promptField: "sound_effect_prompt", referenceFields: { video: "video_url" }, oneVideo: true },
  "seed-audio-1.5-video-to-audio": { referenceFields: { video: "video_urls", audio: "audio_urls" } },
};

/** A model id not named above is sent every kind, in the lists APIMODELS' audio endpoint names them by. */
const unlistedSoundModel: SoundModel = { referenceFields: { video: "video_urls", audio: "audio_urls", image: "image_urls" } };

const soundResumeSchema = z.object({ taskId: z.string().min(1) });

/** Polls a sound task until it is made or has failed; every link it gives is one sound. */
function waitForSound(taskId: string, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedSoundJob {
  return {
    resumeHandle: { taskId },
    async wait() {
      const { urls, cost } = await pollTask(audioPath, taskId, target, http, context);
      return { sounds: urls.map((url) => ({ url })), ...(cost === undefined ? {} : { cost }) };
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

/** The public `GET /models`, keeping the image and video models, and the sound models this Protocol knows. */
async function fetchModelIds(target: ProviderTarget, http: HttpTransport): Promise<ModelIdsResult> {
  const response = await settingsRequest(`${baseUrlOf(target)}/models`, target, http);
  if (typeof response === "string") return { ok: false, message: response };
  const parsed = modelListSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return { ok: false, message: `${providerLabel(target.providerId)} answered, but not with an APIMODELS model list. Check the base URL.` };
  const modalities: Record<string, Modality> = {};
  for (const model of parsed.data.data) {
    if (model.modality === "image" || model.modality === "video") modalities[model.id] = model.modality;
    else if (model.modality === "audio" && Object.hasOwn(soundModels, model.id)) modalities[model.id] = "sound";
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

  parameterGuide: (modelId, modality) => (modality === "music" ? undefined : apimodelsGuide(modelId, modality)),

  // APIMODELS has an image docs index but none for video; its sound models are on the audio page.
  docsUrl: (modelId, modality = "image") =>
    (modality === "music" ? undefined : apimodelsGuide(modelId, modality))?.sources[0] ??
    { image: "https://apimodels.app/docs/image", video: "https://apimodels.app/docs", music: "https://apimodels.app/docs", sound: "https://apimodels.app/docs/audio" }[modality],

  requestFields: {
    image: { shape: ["aspect_ratio", "size"], resolution: "resolution", format: "output_format" },
    video: { shape: ["aspect_ratio"], duration: "duration", resolution: "resolution" },
    sound: { shape: [] },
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
    return waitForImages(await submitTasks(request.n, imagePath, body, Object.keys(request.providerOptions), target, http, context), target, http, context);
  },

  reservedVideoOptions: ["model", "prompt", "async", "first_frame_url", "last_frame_url", "reference_image_urls", "images"],

  async submitVideo(request, target, http, context) {
    const [firstUrl, lastUrl] = await Promise.all(
      [request.firstFrame, request.lastFrame].map((frame) => (frame === undefined ? undefined : upload(frame, target, http, context))),
    );
    const referenceUrls = await uploadAll(request.references, target, http, context);
    // `reference_image_urls` is the field APIMODELS documents for every video model; a guide names the exceptions.
    const referenceField = apimodelsGuide(target.modelId, "video")?.referencesField ?? "reference_image_urls";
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

  // Between them, the fields every sound model reads the prompt and the References from.
  reservedSoundOptions: ["model", "prompt", "sound_effect_prompt", "video_url", "video_urls", "audio_urls", "image_urls"],

  async submitSound(request, target, http, context) {
    const model = soundModels[target.modelId.toLowerCase()] ?? unlistedSoundModel;
    const ofKind = (kind: ReferenceKind) => request.references.filter((reference) => reference.mimeType.startsWith(`${kind}/`));
    // A Reference the model has no field for cannot be sent at all, so it is refused before any upload (ADR 0022).
    const read = referenceKinds.filter((kind) => model.referenceFields[kind] !== undefined);
    const unread = referenceKinds.filter((kind) => !read.includes(kind) && ofKind(kind).length > 0);
    if (unread.length > 0) {
      const why =
        read.length === 0
          ? `${target.modelId} takes no references, so nothing was sent. Leave out \`references\` and describe the sound in the prompt.`
          : `${target.modelId} has no field for ${unread.map((kind) => oneOfKind[kind]).join(" or ")}, so nothing was sent. It reads ${read.map((kind) => kindAsRead[kind]).join(" and ")} from \`references\`.`;
      throw providerError("unsupported", target.providerId, why);
    }
    if (model.oneVideo && ofKind("video").length > 1) {
      throw providerError(
        "unsupported",
        target.providerId,
        `\`${model.referenceFields.video}\` holds one link on ${target.modelId}, and \`references\` holds ${ofKind("video").length} videos, so nothing was sent. Give the one video the sound is for.`,
      );
    }
    const linked = await Promise.all(read.map(async (kind) => ({ kind, links: await uploadAll(ofKind(kind), target, http, context) })));
    const referenceFields = Object.fromEntries(
      linked.filter(({ links }) => links.length > 0).map(({ kind, links }) => [model.referenceFields[kind], kind === "video" && model.oneVideo ? links[0] : links]),
    );
    const body = { model: target.modelId, [model.promptField ?? "prompt"]: request.prompt, ...referenceFields, ...request.providerOptions };
    const taskId = await submitTask(audioPath, body, Object.keys(request.providerOptions), target, http, context);
    return waitForSound(taskId, target, http, context);
  },

  resumeSound(handle, target, http, context) {
    const parsed = soundResumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task id to pick the sound Job up from.");
    return waitForSound(parsed.data.taskId, target, http, context);
  },

  resumeVideo(handle, target, http, context) {
    const parsed = videoResumeSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task id to pick the video Job up from.");
    return waitForVideo(parsed.data.taskId, target, http, context);
  },

  resume(handle, target, http, context) {
    const parsed = tasksHandleSchema.safeParse(handle);
    if (!parsed.success) throw providerError("other", target.providerId, "the Job history holds no task ids to pick the Job up from.");
    return waitForImages(tasksFromHandle(parsed.data), target, http, context);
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
