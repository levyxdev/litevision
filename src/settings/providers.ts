import { z } from "zod";
import { providerSchema } from "../config.ts";
import { isPlainObject, readConfigObject, readCredentialsObject, updateConfig, updateCredentials } from "../config-store.ts";
import type { Dirs } from "../dirs.ts";
import { codexProtocol, codexProviderId, isCodexProvider } from "../codex/provider.ts";
import { addedOnlyByInstall, localProviderId } from "../local/provider.ts";

/** A request the settings API refuses. Its message is shown on the page. */
export class SettingsError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A Provider as the page sees it: its Credential only ever by its last 4 characters. */
export interface ProviderView {
  id: string;
  baseUrl: string;
  credential: { last4: string } | null;
  /** True for the local Provider, which has neither a base URL nor a Credential. */
  local?: true;
  /** True for the User's Codex, which has neither either (ADR 0021). */
  codex?: true;
}

export interface ProviderPreset {
  id: string;
  label: string;
  /** Absent for the User's Codex, which litevision runs instead of calling (ADR 0021). */
  baseUrl?: string;
  /** The Protocol its Models usually speak, used by default for "test connection". */
  protocol: string;
}

export const providerPresets: ProviderPreset[] = [
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", protocol: "openai-images" },
  { id: "gemini", label: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", protocol: "gemini" },
  { id: "venice", label: "Venice", baseUrl: "https://api.venice.ai/api/v1", protocol: "venice" },
  { id: "apimart", label: "APIMart", baseUrl: "https://api.apimart.ai/v1", protocol: "apimart" },
  { id: "apimodels", label: "APIMODELS", baseUrl: "https://api.apimodels.app/v1", protocol: "apimodels" },
  { id: codexProviderId, label: "ChatGPT plan (through Codex)", protocol: codexProtocol },
];

/** A short User-chosen name, such as a Provider id or an Alias. `what` names it in the error, e.g. "A Provider id". */
export function shortName(what: string) {
  return z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, `${what} is 1–64 letters, digits, '.', '_' or '-', starting with a letter or digit.`);
}

const providerId = shortName("A Provider id");

const baseUrl = z
  .string()
  .trim()
  .refine((value) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol), "The base URL must be an http(s) URL.")
  .transform((value) => value.replace(/\/+$/, ""));

const credential = z.string().trim().min(1, "The Credential is empty.");

export const addProviderInput = z
  .object({ id: providerId, baseUrl: baseUrl.optional(), credential: credential.optional() })
  .refine((input) => input.baseUrl !== undefined || input.id === codexProviderId || input.id === localProviderId, "Give the Provider's base URL.")
  .refine((input) => input.credential === undefined || !isCodexProvider(input), "Codex signs in itself, so it takes no Credential here.");
export const updateProviderInput = z.object({ baseUrl: baseUrl.optional(), credential: credential.optional() });

const storedProviders = z.array(providerSchema);

/** The Providers in `config.json`, with their Credentials masked. */
export async function listProviders(dirs: Dirs): Promise<ProviderView[]> {
  const providers = providersOf(await readConfigObject(dirs));
  const credentials = await readCredentialsObject(dirs);
  return providers.map((provider) => view(provider, credentials[provider.id]?.apiKey));
}

export async function getProvider(dirs: Dirs, id: string): Promise<ProviderView> {
  const provider = (await listProviders(dirs)).find((candidate) => candidate.id === id);
  if (provider === undefined) throw notFound(id);
  return provider;
}

export async function addProvider(dirs: Dirs, input: z.infer<typeof addProviderInput>): Promise<ProviderView> {
  if (input.id === localProviderId) throw new SettingsError(400, addedOnlyByInstall);
  await updateConfig(dirs, (config) => {
    const providers = providersOf(config);
    if (providers.some((provider) => provider.id === input.id)) {
      throw new SettingsError(409, `A Provider named "${input.id}" already exists.`);
    }
    config.providers = [...providers, { id: input.id, ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }) }];
  });
  if (input.credential !== undefined) await saveCredential(dirs, input.id, input.credential);
  return getProvider(dirs, input.id);
}

/** Changes a Provider's base URL and/or replaces its Credential. */
export async function updateProvider(dirs: Dirs, id: string, input: z.infer<typeof updateProviderInput>): Promise<ProviderView> {
  await updateConfig(dirs, (config) => {
    const provider = providersOf(config).find((candidate) => candidate.id === id);
    if (provider === undefined) throw notFound(id);
    if (isCodexProvider(provider) && (input.baseUrl !== undefined || input.credential !== undefined)) {
      throw new SettingsError(400, `"${id}" is the User's own Codex, which has no base URL or Credential. Give a relay another name.`);
    }
    if (input.baseUrl !== undefined) provider.baseUrl = input.baseUrl;
  });
  if (input.credential !== undefined) await saveCredential(dirs, id, input.credential);
  return getProvider(dirs, id);
}

export async function removeCredential(dirs: Dirs, id: string): Promise<ProviderView> {
  await getProvider(dirs, id);
  await deleteCredential(dirs, id);
  return getProvider(dirs, id);
}

/** Removes a Provider and its Credential, unless a Model still uses it. */
export async function removeProvider(dirs: Dirs, id: string): Promise<void> {
  await updateConfig(dirs, (config) => {
    const providers = providersOf(config);
    if (!providers.some((provider) => provider.id === id)) throw notFound(id);
    const users = (Array.isArray(config.models) ? config.models : [])
      .filter((model) => isPlainObject(model) && model.provider === id)
      .map((model) => String((model as Record<string, unknown>).alias));
    if (users.length > 0) {
      throw new SettingsError(409, `Provider "${id}" is used by Model(s) ${users.join(", ")}. Remove those Models first.`);
    }
    config.providers = providers.filter((provider) => provider.id !== id);
  });
  await deleteCredential(dirs, id);
}

/** Reads one Provider's saved Credential, for Provider calls only. Never return it to the page. */
export async function savedCredential(dirs: Dirs, id: string): Promise<string | undefined> {
  return (await readCredentialsObject(dirs))[id]?.apiKey;
}

function saveCredential(dirs: Dirs, id: string, apiKey: string): Promise<void> {
  return updateCredentials(dirs, (credentials) => {
    credentials[id] = { ...credentials[id], apiKey };
  });
}

async function deleteCredential(dirs: Dirs, id: string): Promise<void> {
  if ((await readCredentialsObject(dirs))[id] === undefined) return;
  await updateCredentials(dirs, (credentials) => {
    delete credentials[id];
  });
}

/** The stored Provider objects themselves, so edits keep any fields litevision does not know. */
function providersOf(config: Record<string, unknown>): Array<z.infer<typeof providerSchema> & Record<string, unknown>> {
  if (config.providers === undefined) return [];
  const parsed = storedProviders.safeParse(config.providers);
  if (!parsed.success) throw new SettingsError(409, `The Providers in config.json are invalid: ${z.prettifyError(parsed.error)}`);
  return config.providers as Array<z.infer<typeof providerSchema> & Record<string, unknown>>;
}

function view(provider: z.infer<typeof providerSchema>, apiKey: string | undefined): ProviderView {
  const { id, baseUrl = "" } = provider;
  return {
    id,
    baseUrl,
    credential: apiKey === undefined ? null : { last4: apiKey.slice(-4) },
    ...(id === localProviderId && { local: true as const }),
    ...(isCodexProvider(provider) && { codex: true as const }),
  };
}

function notFound(id: string): SettingsError {
  return new SettingsError(404, `There is no Provider named "${id}".`);
}
