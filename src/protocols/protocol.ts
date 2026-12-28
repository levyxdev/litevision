import type { HttpTransport } from "../http.ts";
import type { CredentialHeader } from "../platform.ts";
import type { ParameterGuide, RequestFields, ShapeField } from "./parameter-guide.ts";

/** What a Model generates (ADR 0005). */
export const modalities = ["image", "video", "music", "sound"] as const;
export type Modality = (typeof modalities)[number];

/** What a Modality's Models make, in words for a message, e.g. "makes images". */
export const makes: Record<Modality, string> = { image: "images", video: "videos", music: "music", sound: "sound effects" };

/** A Model of a Modality with its article, e.g. "an image Model". */
export const aModel: Record<Modality, string> = { image: "an image Model", video: "a video Model", music: "a music Model", sound: "a sound Model" };

/** The tool that starts a Job of each Modality. */
export const generationTool: Record<Modality, string> = { image: "generate_image", video: "generate_video", music: "generate_music", sound: "generate_sound" };

/** A Reference, already read from disk: an image, for a music Job also a sound, and for a sound Job also a video. */
export interface ReferenceImage {
  /** Absolute path it was read from. */
  path: string;
  /** File name to give the Provider, e.g. `fox.png`. */
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * A generation request in litevision's own terms, independent of any Protocol (ADR 0010). It carries no size: the
 * Agent sets the Model's own size fields in `providerOptions`, and without them the Provider's default applies.
 */
export interface ImageRequest {
  /** Sent verbatim. */
  prompt: string;
  /** How many images the Job brings back: the Provider's count field where it has one, else as many requests. */
  n: number;
  /** Empty for text-to-image; never checked against a count. */
  references: ReferenceImage[];
  /** The Agent's options merged over the Standing Options, sent untouched. Never contains an adapter's `reservedOptions`. */
  providerOptions: Record<string, unknown>;
}

/**
 * A video generation request in litevision's own terms (ADR 0010). It carries no shape, tier or length: the Agent
 * sets the Model's own fields in `providerOptions`, and without them the video Model's defaults apply.
 */
export interface VideoRequest {
  prompt: string;
  firstFrame?: ReferenceImage;
  lastFrame?: ReferenceImage;
  references: ReferenceImage[];
  /** Merged into the Provider request untouched. Never contains an adapter's `reservedVideoOptions`. */
  providerOptions: Record<string, unknown>;
}

/**
 * A music generation request in litevision's own terms (ADR 0010). Lyrics, length, tempo and format are the Model's own
 * fields in `providerOptions`, or for a Model that has none, words in the prompt.
 */
export interface MusicRequest {
  prompt: string;
  /** Sounds or images to generate from, in the order given. */
  references: ReferenceImage[];
  /** Merged into the Provider request untouched. Never contains an adapter's `reservedMusicOptions`. */
  providerOptions: Record<string, unknown>;
}

/**
 * A sound generation request in litevision's own terms (ADR 0022). Length, looping and format are the Model's own fields
 * in `providerOptions`.
 */
export interface SoundRequest {
  prompt: string;
  /** The video the sound is for, audio files or images, in the order given; the adapter sends each where its Model reads it. */
  references: ReferenceImage[];
  /** Merged into the Provider request untouched. Never contains an adapter's `reservedSoundOptions`. */
  providerOptions: Record<string, unknown>;
}

/** Everything an adapter needs to reach one Model. */
export interface ModelTarget {
  providerId: string;
  baseUrl: string;
  modelId: string;
  /** Empty for a Protocol that needs none. */
  credential: string;
}

/** One result file: either its bytes, or a link the Job runner downloads straight away. */
export type GeneratedFile = { bytes: Uint8Array } | { url: string };

/** One result image. */
export type GeneratedImage = GeneratedFile;

/** What a video Job brought back: one video. */
export interface JobVideo {
  video: GeneratedFile;
  /** What the Provider says the Job cost, in its own unit; omitted when it does not say. */
  cost?: number;
}

/** A video Job a Provider has accepted; video Jobs are always asynchronous. */
export interface SubmittedVideoJob {
  wait(): Promise<JobVideo>;
  /** Recorded as soon as the Provider accepts the Job, for `resumeVideo`. */
  resumeHandle: ResumeHandle;
}

/** What a music Job brought back: as many tracks as the Provider makes for one request, usually one or two. */
export interface JobMusic {
  tracks: GeneratedFile[];
  /** What the Provider wrote about the music: its lyrics, and where it gives one, its structure. */
  lyrics?: string;
  /** The Provider's own id for the result, where a later request can name it to edit this music. */
  providerResultId?: string;
  /** What the Provider says the Job cost, in its own unit; omitted when it does not say. */
  cost?: number;
}

/** A music Job a Provider has accepted. Synchronous Protocols do the work in `wait` and have no resume handle. */
export interface SubmittedMusicJob {
  wait(): Promise<JobMusic>;
  /** Asynchronous Protocols only: recorded as soon as the Provider accepts the Job, for `resumeMusic`. */
  resumeHandle?: ResumeHandle;
}

/** What a sound Job brought back: as many sounds as the Provider makes for one request, usually one. */
export interface JobSounds {
  sounds: GeneratedFile[];
  /** What the Provider says the Job cost, in its own unit; omitted when it does not say. */
  cost?: number;
}

/** A sound Job a Provider has accepted. Synchronous Protocols do the work in `wait` and have no resume handle. */
export interface SubmittedSoundJob {
  wait(): Promise<JobSounds>;
  /** Asynchronous Protocols only: recorded as soon as the Provider accepts the Job, for `resumeSound`. */
  resumeHandle?: ResumeHandle;
}

/** What a Job brought back. Fewer images than requested is still a result, as long as there is at least one. */
export interface JobImages {
  images: GeneratedImage[];
  /** Why fewer images than requested came back, in plain language naming the Provider; omitted when none are missing. */
  shortfall?: string;
  /** How what the Provider made departs from the request, where the Provider itself shows it; omitted when it does not. */
  mismatch?: string;
  /** What the Provider says the Job cost, in its own unit; omitted when it does not say. */
  cost?: number;
}

/**
 * What an asynchronous Protocol needs to pick a submitted Job back up after litevision restarts, e.g. the Provider's
 * task ids. Recorded in the Job history, so it must survive `JSON.stringify`, and must never contain the Credential.
 */
export type ResumeHandle = Record<string, unknown>;

/** A Job a Provider has accepted. Synchronous Protocols resolve `wait` immediately. */
export interface SubmittedJob {
  wait(): Promise<JobImages>;
  /** Asynchronous Protocols only: recorded as soon as the Provider accepts the Job, for `resume`. */
  resumeHandle?: ResumeHandle;
}

/** What the Job runner lends an adapter while a Job is under way. */
export interface JobContext {
  /**
   * Resolves after one poll interval, which the Job runner sets. Rejects when litevision shuts down: let that
   * propagate, so the Job is left to be resumed rather than recorded as failed.
   */
  pause(): Promise<void>;
  /**
   * Resolves after the delay before retry number `retry` (1 for the first), longer for each, which the Job runner
   * sets. Rejects when litevision shuts down, like `pause`.
   */
  backoff(retry: number): Promise<void>;
  /**
   * Resolves after `ms`, for a wait the Provider itself calls for, such as a gap between two submissions. Rejects when
   * litevision shuts down, like `pause`.
   */
  wait(ms: number): Promise<void>;
}

/**
 * `rejected_option`: the Provider answered 400 or 422 naming a parameter of the request, which the Agent can fix.
 * `cancelled`: the Job was cancelled with `cancel_job`.
 */
export type ProviderErrorKind = "auth" | "balance" | "refusal" | "rate_limit" | "unsupported" | "rejected_option" | "cancelled" | "other";

/** A failure reported by, or while reaching, a Provider. Its message names the Provider. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    /** For a rejected option: the `provider_options` keys the Provider's answer named, where litevision could tell (ADR 0011). */
    readonly options: readonly string[] = [],
  ) {
    super(message);
  }
}

/** Everything an adapter needs to reach a Provider before any Model is chosen. */
export interface ProviderTarget {
  providerId: string;
  baseUrl: string;
  credential: string;
}

/** The outcome of "test connection". Its message is plain language and never contains the Credential. */
export interface ConnectionResult {
  ok: boolean;
  message: string;
}

/**
 * A Provider's model list, for the settings page. `modalities` gives each model id's Modality when the Provider says;
 * a failure message is plain language and never contains the Credential.
 */
export type ModelIdsResult =
  | { ok: true; modelIds: string[]; modalities?: Record<string, Modality> }
  | { ok: false; message: string };

/** What a Provider itself reports about one of its Models. */
export interface ProviderModelInfo {
  /** The Provider's own description of the Model's request parameters (usually JSON Schema), shown to the Agent as is. */
  parameterSchema?: unknown;
  /** The Model's own docs page, where the Provider names one: the docs link of a Model with no Parameter Guide. */
  docsUrl?: string;
}

/** The code that speaks one Protocol (ADR 0002). */
export interface ProtocolAdapter {
  /**
   * False for a Protocol that reaches a program on the User's own machine, which has no account (the Runtime) or is
   * signed in itself (Codex): its Providers need no Credential, and the adapter gets an empty one. True when omitted.
   */
  needsCredential?: boolean;
  /** False for a Protocol whose Provider has no base URL, as litevision runs it itself (Codex, ADR 0021). True when omitted. */
  needsBaseUrl?: boolean;
  /**
   * The header a Provider reads the Credential from, where it is not `Authorization: Bearer`: what an Agent platform
   * that adds the Credential to requests needs to know (ADR 0018).
   */
  credentialHeader?: CredentialHeader;
  /**
   * True for a Protocol whose Jobs run on the Runtime (ADR 0014): they wait for their turn in the machine-wide queue,
   * and go to the shared Runtime litevision installed, started when none runs, instead of the Provider's base URL.
   */
  onRuntime?: boolean;
  /**
   * Asks the Provider to stop a Job it has, from the resume handle its `submit` gave. The Job then ends when the
   * Provider says it was cancelled, which `wait` reports as a ProviderError of kind `cancelled`. Optional: without it,
   * `cancel_job` stops waiting for the Job, and the Provider may still finish it.
   */
  cancel?(handle: ResumeHandle, target: ModelTarget, http: HttpTransport): Promise<void>;
  /**
   * Asks the Provider to describe one Model, of any Modality; its parameter schema wins over the built-in Parameter
   * Guide (ADR 0010), so an adapter whose Provider describes its Models less well than the guide does resolves to
   * undefined for a model id the guide covers (APIMart, ADR 0019). Optional. Resolves to undefined when the Provider knows nothing about the model id; a failure is
   * thrown.
   */
  fetchModelInfo?(target: ModelTarget, http: HttpTransport): Promise<ProviderModelInfo | undefined>;
  /**
   * Where the Agent can read which `provider_options` a Model accepts: the page for the Model's family where the
   * adapter knows one, else the Provider's API reference (ADR 0006).
   */
  docsUrl(modelId: string, modality?: Modality): string;
  /**
   * The built-in Parameter Guide entry for the model id's family (ADR 0010); undefined when litevision knows no family
   * for it, never a guessed entry.
   */
  parameterGuide?(modelId: string, modality: Modality): ParameterGuide | undefined;
  /**
   * The request fields this Protocol carries the shape (and, for video, the length) and the file format in, which the
   * result check reads when the Model's Parameter Guide entry names none of its own, and the resolution tier.
   */
  requestFields: { image: RequestFields; video?: RequestFields; music?: RequestFields; sound?: RequestFields };
  /** Request fields the adapter sets itself, dotted one level deep for a nested one; `provider_options` may not set them. */
  reservedOptions: readonly string[];
  submit(request: ImageRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<SubmittedJob>;
  /** Video Protocols only (ADR 0005): request fields the adapter sets itself for a video Job. */
  reservedVideoOptions?: readonly string[];
  /** Video Protocols only: submits a video Job. */
  submitVideo?(request: VideoRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<SubmittedVideoJob>;
  /** Video Protocols only: picks a video Job up from the resume handle `submitVideo` gave. */
  resumeVideo?(handle: ResumeHandle, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedVideoJob;
  /** Music Protocols only (ADR 0005): request fields the adapter sets itself for a music Job. */
  reservedMusicOptions?: readonly string[];
  /** Music Protocols only: submits a music Job. */
  submitMusic?(request: MusicRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<SubmittedMusicJob>;
  /** Asynchronous music Protocols only: picks a music Job up from the resume handle `submitMusic` gave. */
  resumeMusic?(handle: ResumeHandle, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedMusicJob;
  /** Sound Protocols only (ADR 0022): request fields the adapter sets itself for a sound Job. */
  reservedSoundOptions?: readonly string[];
  /** Sound Protocols only: submits a sound Job. */
  submitSound?(request: SoundRequest, target: ModelTarget, http: HttpTransport, context: JobContext): Promise<SubmittedSoundJob>;
  /** Asynchronous sound Protocols only: picks a sound Job up from the resume handle `submitSound` gave. */
  resumeSound?(handle: ResumeHandle, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedSoundJob;
  /**
   * Asynchronous Protocols only: picks up a Job from the resume handle its `submit` gave, after the litevision that
   * submitted it has gone. Without it, a Job lost with its process is reported as failed.
   */
  resume?(handle: ResumeHandle, target: ModelTarget, http: HttpTransport, context: JobContext): SubmittedJob;
  /**
   * Checks that a Provider's base URL and Credential work with this Protocol, for the settings page's
   * "test connection". Optional: the page reports "not supported yet" for a Protocol without it.
   */
  testConnection?(target: ProviderTarget, http: HttpTransport): Promise<ConnectionResult>;
  /**
   * The model ids a Provider offers through this Protocol, for picking Models in the settings page.
   * Optional: without it, the User types the model id.
   */
  listModelIds?(target: ProviderTarget, http: HttpTransport): Promise<ModelIdsResult>;
}
