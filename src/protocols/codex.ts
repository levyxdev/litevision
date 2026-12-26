import { readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { z } from "zod";
import { CodexClient, CodexUnavailable } from "../codex/client.ts";
import { codexModelId } from "../codex/provider.ts";
import { classifyProviderError, providerError, providerLabel } from "./errors.ts";
import { codexGuide } from "./guides/codex.ts";
import { inParallel } from "./parallel.ts";
import { ProviderError, type ConnectionResult, type GeneratedImage, type ImageRequest, type JobContext, type JobImages, type ProtocolAdapter } from "./protocol.ts";

/**
 * The User's own Codex, whose built-in image tool makes images on their ChatGPT plan (ADR 0021). Only a language model
 * can call that tool, so each image is one short turn: a small model, given nothing but the tool, passes the arguments
 * on as they are. Codex reports the prompt the tool got, so a changed one is noticed.
 */

/** What Codex's language model is told in place of Codex's own instructions, which are about writing code. */
const relayInstructions =
  "You relay image requests. Each user message is a JSON object. Call the image_gen imagegen tool exactly once with that object as its arguments: every field, every value character for character, nothing translated, rewritten, added or left out. Do not look at referenced images first. Show the image with generatedImage, then reply only: done. If the call fails, reply with the tool's exact error and do not try again.";

/** Everything Codex can do that an image does not need: off, it can touch nothing, and a turn costs half the tokens. Unknown names are ignored. */
const unneededFeatures = ["apps", "plugins", "hooks", "multi_agent", "shell_tool", "unified_exec", "tool_suggest", "goals", "computer_use", "browser_use", "in_app_browser", "sleep_tool"];

const accountSchema = z.object({ account: z.object({ type: z.string(), planType: z.string().nullish() }).nullish() });

const modelsSchema = z.object({
  data: z.array(z.object({ id: z.string(), isDefault: z.boolean().optional(), supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional() })),
});

const configSchema = z.object({ config: z.object({ mcp_servers: z.record(z.string(), z.unknown()).nullish() }) });

const startedThreadSchema = z.object({ thread: z.object({ id: z.string() }) });
const startedTurnSchema = z.object({ turn: z.object({ id: z.string() }) });

const imageItemSchema = z.object({
  type: z.literal("imageGeneration"),
  result: z.string().optional(),
  savedPath: z.string().nullish(),
  revisedPrompt: z.string().nullish(),
  failure: z.object({ type: z.string(), resetsAt: z.number().nullish() }).nullish(),
});
const messageItemSchema = z.object({ type: z.literal("agentMessage"), text: z.string() });
const itemCompletedSchema = z.object({ threadId: z.string(), item: z.unknown() });

const turnErrorSchema = z.object({ message: z.string(), codexErrorInfo: z.unknown() });
const turnCompletedSchema = z.object({ threadId: z.string(), turn: z.object({ error: turnErrorSchema.nullish() }) });

const rateLimitsSchema = z.object({
  rateLimits: z.object({ primary: limitWindow().nullish(), secondary: limitWindow().nullish() }),
});
function limitWindow() {
  return z.object({ usedPercent: z.number(), windowDurationMins: z.number().nullish() });
}

const signInHint = "Codex is not signed in on this computer. Ask the User to run `codex login` in a terminal and sign in with their ChatGPT account.";

/** The plan's limit is used up; `resetsAt` is in Unix seconds. */
function limitReached(providerId: string, said: string | undefined, resetsAt?: number | null): ProviderError {
  const until = resetsAt == null ? "" : `, until ${new Date(resetsAt * 1000).toISOString()}`;
  return new ProviderError(
    "balance",
    `${providerLabel(providerId)}: the User's ChatGPT plan has used up its Codex limit${until}. Tell the User, and wait or choose another Model.${said === undefined ? "" : ` Codex said: ${said}`}`,
  );
}

/** A turn's error as Codex gives it: its own words, or the API's error as JSON text. */
function readable(message: string): string {
  try {
    const parsed = z.object({ error: z.object({ message: z.string() }) }).safeParse(JSON.parse(message));
    return parsed.success ? parsed.data.error.message : message;
  } catch {
    return message;
  }
}

function turnFailed(providerId: string, error: z.infer<typeof turnErrorSchema>, version: string | undefined): ProviderError {
  const said = readable(error.message);
  const code = typeof error.codexErrorInfo === "string" ? error.codexErrorInfo : undefined;
  if (code !== undefined && /limitExceeded$/i.test(code) && code !== "rateLimitExceeded") return limitReached(providerId, said);
  if (code === "unauthorized") return new ProviderError("auth", `${providerLabel(providerId)}: ${signInHint} Codex said: ${said}`);
  if (/newer version of codex|not supported when using codex/i.test(said)) {
    return new ProviderError(
      "unsupported",
      `${providerLabel(providerId)}: the installed Codex${version === undefined ? "" : ` (${version})`} is too old. Ask the User to update it (\`npm install -g @openai/codex@latest\`), then try again. Codex said: ${said}`,
    );
  }
  if (code === "rateLimitExceeded" || code === "serverOverloaded") return providerError("rate_limit", providerId, said);
  if (code !== undefined && /policy/i.test(code)) return providerError("refusal", providerId, said);
  return providerError(classifyProviderError({ status: 0, message: said }), providerId, said);
}

/** The turn ended with words instead of an image: the tool's error, which Codex's model was told to repeat. */
function noImage(providerId: string, said: string | undefined, options: readonly string[]): ProviderError {
  if (said === undefined) return providerError("other", providerId, "it ended without an image and gave no reason.");
  // The error goes on to list the fields the tool does take, which were not rejected.
  const unknown = /unknown field `([^`]+)`/.exec(said)?.[1];
  if (unknown !== undefined) return providerError("rejected_option", providerId, said, options.filter((option) => option === unknown));
  return providerError(classifyProviderError({ status: 400, message: said, options }), providerId, said, options.filter((option) => said.includes(`\`${option}\``)));
}

/** What every thread of a Job starts with. */
interface Relay {
  model: string;
  effort: string | undefined;
  config: Record<string, unknown>;
}

/** Checks that Codex is signed in, and picks its small language model, which is enough to pass a request on. */
async function prepare(codex: CodexClient, providerId: string): Promise<Relay> {
  const [account, models, config] = await Promise.all([
    codex.request("account/read", {}).then((answer) => accountSchema.parse(answer)),
    codex.request("model/list", {}).then((answer) => modelsSchema.parse(answer).data),
    codex.request("config/read", {}).then((answer) => configSchema.parse(answer).config),
  ]);
  if (account.account == null) throw new ProviderError("auth", `${providerLabel(providerId)}: ${signInHint}`);
  const model = models.find(({ id }) => /-luna$/.test(id)) ?? models.find(({ isDefault }) => isDefault) ?? models[0];
  if (model === undefined) throw providerError("other", providerId, "it offers this account no models.");
  return {
    model: model.id,
    effort: model.supportedReasoningEfforts?.some(({ reasoningEffort }) => reasoningEffort === "low") ? "low" : undefined,
    config: {
      web_search: "disabled",
      project_doc_max_bytes: 0,
      skills: { include_instructions: false },
      features: Object.fromEntries(unneededFeatures.map((name) => [name, false])),
      // The User's MCP servers, which may include litevision itself, would all start for nothing.
      mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }])),
    },
  };
}

interface MadeImage {
  bytes: Uint8Array;
  prompt: string | undefined;
}

/** One turn on a thread of its own, up to its image. */
async function makeImage(codex: CodexClient, relay: Relay, request: ImageRequest, providerId: string): Promise<MadeImage> {
  const toolArguments = {
    prompt: request.prompt,
    ...request.providerOptions,
    ...(request.references.length === 0 ? {} : { referenced_image_paths: request.references.map((reference) => reference.path) }),
  };
  const { thread } = startedThreadSchema.parse(
    await codex.request("thread/start", {
      model: relay.model,
      modelProvider: "openai",
      cwd: tmpdir(),
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      baseInstructions: relayInstructions,
      config: relay.config,
    }),
  );
  let stopListening = () => {};
  const item = new Promise<z.infer<typeof imageItemSchema>>((resolve, reject) => {
    let said: string | undefined;
    stopListening = codex.listen(({ method, params }) => {
      if (method === "item/completed") {
        const completed = itemCompletedSchema.safeParse(params);
        if (!completed.success || completed.data.threadId !== thread.id) return;
        const image = imageItemSchema.safeParse(completed.data.item);
        if (image.success && image.data.failure != null) {
          const { type, resetsAt } = image.data.failure;
          reject(type === "usageLimitExceeded" ? limitReached(providerId, undefined, resetsAt) : providerError("other", providerId, type));
        } else if (image.success && (image.data.result || image.data.savedPath)) {
          resolve(image.data);
        }
        const message = messageItemSchema.safeParse(completed.data.item);
        if (message.success) said = message.data.text;
      } else if (method === "turn/completed") {
        const completed = turnCompletedSchema.safeParse(params);
        if (!completed.success || completed.data.threadId !== thread.id) return;
        const { error } = completed.data.turn;
        reject(error == null ? noImage(providerId, said, Object.keys(request.providerOptions)) : turnFailed(providerId, error, codex.version));
      }
    }, reject);
  });
  item.catch(() => {}); // Handled below; the turn may fail before it is awaited.
  try {
    const { turn } = startedTurnSchema.parse(
      await codex.request("turn/start", {
        threadId: thread.id,
        ...(relay.effort === undefined ? {} : { effort: relay.effort }),
        input: [{ type: "text", text: JSON.stringify(toolArguments), text_elements: [] }],
      }),
    );
    const { result, savedPath, revisedPrompt } = await item;
    // The rest of the turn only says "done", and costs the plan another request.
    await codex.request("turn/interrupt", { threadId: thread.id, turnId: turn.id }).catch(() => {});
    const bytes = result ? Buffer.from(result, "base64") : await readFile(savedPath!);
    if (savedPath != null) await removeCopy(savedPath, thread.id);
    return { bytes, prompt: revisedPrompt ?? undefined };
  } finally {
    stopListening();
  }
}

/**
 * Codex keeps a copy of each image in a folder named after its thread. litevision saves its own, and deleting a Job
 * must leave nothing behind, so that copy goes.
 */
async function removeCopy(path: string, threadId: string): Promise<void> {
  const folder = dirname(path);
  if (basename(folder) !== threadId) return;
  await rm(path, { force: true }).catch(() => {});
  await rmdir(folder).catch(() => {});
}

/** `work`, unless the Job is cancelled or litevision shuts down first, which `pause` reports. */
async function unlessStopped<T>(work: Promise<T>, context: JobContext): Promise<T> {
  const done = work.then((value) => ({ value }));
  for (;;) {
    const outcome = await Promise.race([done, context.pause()]);
    if (outcome !== undefined) return outcome.value;
  }
}

/** Reports a Codex that is missing, broken or answers in a way litevision cannot read as the Provider's error. */
function asProviderError(error: unknown, providerId: string): unknown {
  if (error instanceof CodexUnavailable) return new ProviderError("other", `${providerLabel(providerId)}: ${error.message}`);
  if (error instanceof z.ZodError) return providerError("other", providerId, "Codex answered in a form litevision cannot read; the User may need to update Codex or litevision.");
  return error;
}

async function makeImages(request: ImageRequest, providerId: string, context: JobContext): Promise<JobImages> {
  const codex = await CodexClient.start();
  const make = async (): Promise<JobImages> => {
    const relay = await prepare(codex, providerId);
    const changed = new Set<string>();
    const images = await inParallel(request.n, providerId, async (): Promise<GeneratedImage[]> => {
      const { bytes, prompt } = await makeImage(codex, relay, request, providerId).catch((error: unknown) => {
        throw asProviderError(error, providerId);
      });
      if (prompt !== undefined && prompt.trim() !== request.prompt.trim()) changed.add(prompt);
      return [{ bytes }];
    });
    return { ...images, ...(changed.size === 0 ? {} : { mismatch: `Codex changed the prompt to: ${[...changed].join(" | ")}` }) };
  };
  try {
    return await unlessStopped(make(), context);
  } finally {
    // Stops whatever still runs when the Job was cancelled.
    codex.close();
  }
}

/** The plan as OpenAI writes it, e.g. `Plus `; empty when Codex does not say. */
function planName(plan: string | null | undefined): string {
  return plan ? `${plan[0]!.toUpperCase()}${plan.slice(1)} ` : "";
}

/** A limit's window in words, e.g. `5-hour` or `7-day`. */
function windowName(minutes: number): string {
  return minutes % 1440 === 0 ? `${minutes / 1440}-day` : `${Math.round(minutes / 60)}-hour`;
}

async function testConnection(): Promise<ConnectionResult> {
  let codex: CodexClient | undefined;
  try {
    codex = await CodexClient.start();
    const { account } = accountSchema.parse(await codex.request("account/read", {}));
    if (account == null) return { ok: false, message: signInHint };
    const running = `Codex${codex.version === undefined ? "" : ` ${codex.version}`} is`;
    if (account.type !== "chatgpt") {
      return { ok: true, message: `${running} signed in with an API key rather than a ChatGPT account, so each image is billed to that key.` };
    }
    // How much is used is a courtesy; the connection works without it.
    const limits = rateLimitsSchema.safeParse(await codex.request("account/rateLimits/read", {}).catch(() => undefined));
    const used = (limits.success ? [limits.data.rateLimits.primary, limits.data.rateLimits.secondary] : [])
      .flatMap((limit) => (limit?.windowDurationMins == null ? [] : [`${limit.usedPercent}% of the ${windowName(limit.windowDurationMins)} limit`]))
      .join(" and ");
    return { ok: true, message: `${running} signed in with a ChatGPT ${planName(account.planType)}plan` + `.${used === "" ? "" : ` Used so far: ${used}.`}` };
  } catch (error) {
    return { ok: false, message: error instanceof z.ZodError ? "Codex answered in a form litevision cannot read. Update Codex or litevision." : (error as Error).message };
  } finally {
    codex?.close();
  }
}

export const codex: ProtocolAdapter = {
  needsCredential: false,

  needsBaseUrl: false,

  docsUrl: () => "https://learn.chatgpt.com/docs/image-generation",

  parameterGuide: (_modelId, modality) => (modality === "image" ? codexGuide : undefined),

  requestFields: { image: { shape: [] } },

  reservedOptions: ["prompt", "referenced_image_paths", "num_last_images_to_include"],

  // No resume handle: a turn ends with the Codex that ran it, and that one with litevision.
  async submit(request, target, _http, context) {
    return {
      wait: () =>
        makeImages(request, target.providerId, context).catch((error: unknown) => {
          throw asProviderError(error, target.providerId);
        }),
    };
  },

  testConnection,

  listModelIds: async () => ({ ok: true, modelIds: [codexModelId], modalities: { [codexModelId]: "image" } }),
};
