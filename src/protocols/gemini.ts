import { z } from "zod";
import type { HttpTransport } from "../http.ts";
import { geminiGuide, geminiMusicGuide } from "./guides/gemini.ts";
import { classifyProviderError, providerError, providerLabel } from "./errors.ts";
import { inParallel } from "./parallel.ts";
import type {
  GeneratedFile,
  GeneratedImage,
  ImageRequest,
  JobContext,
  JobMusic,
  Modality,
  ModelIdsResult,
  ModelTarget,
  MusicRequest,
  ProtocolAdapter,
  ProviderError,
  ProviderErrorKind,
  ProviderTarget,
} from "./protocol.ts";
import { sendToProvider } from "./send.ts";

const contentSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  mime_type: z.string().optional(),
  data: z.string().optional(),
  uri: z.string().optional(),
});

const interactionSchema = z.object({
  id: z.string().optional(),
  status: z.string(),
  steps: z.array(z.object({ type: z.string(), content: z.array(contentSchema).optional() })).optional(),
  errors: z.array(z.object({ code: z.string().optional(), message: z.string().optional() })).optional(),
});

/**
 * The Interactions API's `{ error: { code, message } }`, and Google's older `{ error: { code, message, status, details } }`.
 * `/interactions` answers a key it does not accept with the older shape wrapped in an array, which this unwraps.
 */
const errorSchema = z.preprocess(
  (body) => (Array.isArray(body) && body.length === 1 ? body[0] : body),
  z.object({
    error: z.object({
      code: z.union([z.string(), z.number()]).optional(),
      message: z.string().optional(),
      status: z.string().optional(),
      details: z.array(z.object({ reason: z.string().optional() })).optional(),
    }),
  }),
);

/** Codes Gemini gives when policy or safety blocked the output (https://ai.google.dev/gemini-api/docs/api-errors). */
const blockedCodes = new Set([
  "safety",
  "recitation",
  "language",
  "prohibited_content",
  "spii",
  "blocklist",
  "image_safety",
  "image_prohibited_content",
  "image_recitation",
  "image_other",
  "content_blocked",
]);

/** What an Interaction makes, as `response_format.type` names it. */
type OutputType = "image" | "audio";

function interactionBody(request: ImageRequest | MusicRequest, type: OutputType, target: ModelTarget): Record<string, unknown> {
  const { response_format: extraFormat, ...options } = request.providerOptions;
  return {
    model: target.modelId,
    input: [
      { type: "text", text: request.prompt },
      ...request.references.map((reference) => ({
        // A music Model also takes a sound to work from.
        type: reference.mimeType.startsWith("audio/") ? "audio" : "image",
        mime_type: reference.mimeType,
        data: Buffer.from(reference.bytes).toString("base64"),
      })),
    ],
    ...options,
    // provider_options set the rest of the response format (`aspect_ratio`, `image_size`, `mime_type`); the
    // type is litevision's, since it reads that type back, and `response_format.type` is reserved so it is never replaced.
    response_format: { ...(isObject(extraFormat) ? extraFormat : {}), type },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Interaction error codes may be bare (`image_safety`) or a URI ending in one. `options` are the `provider_options` keys sent. */
function kindOf(status: number, codes: Array<string | undefined>, message: string | undefined, options: readonly string[] = []): ProviderErrorKind {
  const bare = codes.filter((code) => code !== undefined).map((code) => code.split(/[/#]/).pop()!.toLowerCase());
  if (bare.some((code) => blockedCodes.has(code))) return "refusal";
  return classifyProviderError({ status, codes, message, options });
}

type Interaction = z.infer<typeof interactionSchema>;
type Content = z.infer<typeof contentSchema>;

/** Sends one Interaction and returns it with what it made; only `model_output` steps hold results, not interim `thought` ones. */
async function sendInteraction(
  request: ImageRequest | MusicRequest,
  type: OutputType,
  target: ModelTarget,
  http: HttpTransport,
  context: JobContext,
): Promise<{ interaction: Interaction; content: Content[] }> {
  const init = {
    method: "POST",
    headers: { "x-goog-api-key": target.credential, "content-type": "application/json" },
    body: JSON.stringify(interactionBody(request, type, target)),
  };
  const response = await sendToProvider(http, target.providerId, `${trimmed(target.baseUrl)}/interactions`, init, { context });

  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = errorSchema.safeParse(body);
    const error = parsed.success ? parsed.data.error : undefined;
    const message = error?.message ?? (response.statusText || undefined);
    const codes = [typeof error?.code === "string" ? error.code : undefined, error?.status, ...(error?.details ?? []).map((detail) => detail.reason)];
    const detail = message === undefined ? `HTTP ${response.status}` : `HTTP ${response.status}: ${message}`;
    throw providerError(kindOf(response.status, codes, message, Object.keys(request.providerOptions)), target.providerId, detail);
  }

  const parsed = interactionSchema.safeParse(body);
  if (!parsed.success) {
    throw providerError("other", target.providerId, "its response could not be read as a Gemini Interaction.");
  }
  const interaction = parsed.data;
  return { interaction, content: (interaction.steps ?? []).filter((step) => step.type === "model_output").flatMap((step) => step.content ?? []) };
}

/** The content blocks that hold a file of this type. */
const filesIn = (content: Content[], type: OutputType) => content.filter((block) => block.type === type && (block.data !== undefined || block.uri !== undefined));

const fileOf = (block: Content): GeneratedFile => (block.data !== undefined ? { bytes: Buffer.from(block.data, "base64") } : { url: block.uri! });

const textIn = (content: Content[], separator: string) => content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join(separator);

/** One Interaction, one image. */
async function makeImage(request: ImageRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<GeneratedImage[]> {
  const { interaction, content } = await sendInteraction(request, "image", target, http, context);
  const images = filesIn(content, "image");
  // Like the SDK's `output_image`, keep the last image: one request is one image. The `svg_layering` task answers with
  // an SVG and then a flattened PNG preview of it; the SVG is what was asked for.
  const image = images.find((block) => block.mime_type === "image/svg+xml") ?? images.at(-1);
  if (image !== undefined) return [fileOf(image)];
  throw nothingMade(interaction, content, "image", target.providerId);
}

/**
 * One Interaction, one track, with the lyrics and song plan the Model writes beside it. Its id lets a later Job edit the
 * track, as `previous_interaction_id`.
 */
async function makeMusic(request: MusicRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<JobMusic> {
  const { interaction, content } = await sendInteraction(request, "audio", target, http, context);
  const track = filesIn(content, "audio").at(-1);
  if (track === undefined) throw nothingMade(interaction, content, "music", target.providerId);
  const lyrics = textIn(content, "\n").trim();
  return {
    tracks: [fileOf(track)],
    ...(lyrics === "" ? {} : { lyrics }),
    ...(interaction.id === undefined ? {} : { providerResultId: interaction.id }),
  };
}

/** Why an Interaction that was answered made nothing. */
function nothingMade(interaction: Interaction, content: Content[], wanted: string, providerId: string): ProviderError {
  // A blocked generation still answers HTTP 200, with the reason in `errors`.
  const errors = interaction.errors ?? [];
  if (errors.length > 0) {
    const message = errors.map((error) => error.message ?? error.code).join(" ");
    return providerError(kindOf(200, errors.map((error) => error.code), message), providerId, message);
  }
  const said = textIn(content, " ");
  return providerError(
    "other",
    providerId,
    `the Interaction ended "${interaction.status}" with no ${wanted}.${said === "" ? "" : ` The model wrote: ${said}`}`,
  );
}

/** Gemini's Interactions API (`POST /interactions`): synchronous, one image or one track per request, references sent inline. */
export const gemini: ProtocolAdapter = {
  credentialHeader: { name: "x-goog-api-key" },

  // Gemini's `/models` says nothing about a model's parameters, so there is no `fetchModelInfo` (ADR 0004).

  // The image generation guide documents `image_size` and the other response format fields `provider_options` may set.
  docsUrl: (_modelId, modality) =>
    modality === "music" ? "https://ai.google.dev/gemini-api/docs/music-generation" : "https://ai.google.dev/gemini-api/docs/image-generation",

  parameterGuide: (modelId, modality) => (modality === "image" ? geminiGuide(modelId) : modality === "music" ? geminiMusicGuide(modelId) : undefined),

  requestFields: {
    image: { shape: ["response_format.aspect_ratio"], resolution: "response_format.image_size", format: "response_format.mime_type" },
    music: { shape: [], format: "response_format.mime_type" },
  },

  reservedOptions: ["model", "input", "response_format.type"],

  async submit(request, target, http, context) {
    return { wait: () => inParallel(request.n, target.providerId, () => makeImage(request, target, http, context)) };
  },

  reservedMusicOptions: ["model", "input", "response_format.type"],

  async submitMusic(request, target, http, context) {
    return { wait: () => makeMusic(request, target, http, context) };
  },

  async testConnection(target, http) {
    const list = await fetchModelIds(target, http);
    if (!list.ok) return list;
    return {
      ok: true,
      message: `Connected to Provider "${target.providerId}". It offers ${countOf(list, "image")} image and ${countOf(list, "music")} music model id(s).`,
    };
  },

  listModelIds: fetchModelIds,
};

const modelListSchema = z.object({
  models: z.array(z.object({ name: z.string() })).optional(),
  nextPageToken: z.string().optional(),
});

/** Gemini lists every model and not what it makes; these name patterns pick out the image and music ones. */
function modalityOf(modelId: string): Modality | undefined {
  if (/image|nano-banana/.test(modelId)) return "image";
  // Lyria RealTime streams over a WebSocket, which litevision does not speak.
  return /^lyria-(?!realtime)/.test(modelId) ? "music" : undefined;
}

const countOf = (list: { modalities?: Record<string, Modality> }, wanted: Modality) =>
  Object.values(list.modalities ?? {}).filter((modality) => modality === wanted).length;

/** `GET {baseUrl}/models`, every page, keeping image and music model ids. Model ids come back sorted, without `models/`. */
async function fetchModelIds(target: ProviderTarget, http: HttpTransport): Promise<ModelIdsResult> {
  const label = providerLabel(target.providerId);
  const modelIds: string[] = [];
  let pageToken: string | undefined;
  do {
    const url = `${trimmed(target.baseUrl)}/models?pageSize=1000${pageToken === undefined ? "" : `&pageToken=${encodeURIComponent(pageToken)}`}`;
    let response: Response;
    try {
      response = await http(url, { headers: { "x-goog-api-key": target.credential } });
    } catch (error) {
      return { ok: false, message: `Could not reach ${label}: ${(error as Error).message}` };
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const parsed = errorSchema.safeParse(body);
      const detail = (parsed.success ? parsed.data.error.message : undefined) ?? response.statusText;
      return { ok: false, message: `${label} returned HTTP ${response.status}: ${detail}` };
    }
    const parsed = modelListSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, message: `${label} answered, but not with a Gemini model list. Check the base URL.` };
    }
    modelIds.push(...(parsed.data.models ?? []).map((model) => model.name.replace(/^models\//, "")));
    pageToken = parsed.data.nextPageToken || undefined;
  } while (pageToken !== undefined);

  const modalities = Object.fromEntries(
    modelIds.sort().flatMap((modelId) => {
      const modality = modalityOf(modelId);
      return modality === undefined ? [] : [[modelId, modality] as const];
    }),
  );
  return { ok: true, modelIds: Object.keys(modalities), modalities };
}

function trimmed(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}
