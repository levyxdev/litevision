import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError, loadConfig, type ResolvedModel } from "./config.ts";
import { serialised, writeFileAtomic } from "./config-store.ts";
import type { Dirs } from "./dirs.ts";
import type { HttpTransport } from "./http.ts";
import { adapterFor, credentialFor } from "./protocols/index.ts";
import type { Platform } from "./platform.ts";
import type { ParameterGuide } from "./protocols/parameter-guide.ts";
import { aModel, makes, type ProviderModelInfo } from "./protocols/protocol.ts";

/**
 * What litevision knows about one Model's parameters (ADR 0010): the built-in Parameter Guide, and the Provider's own
 * description where its Protocol can ask for one, cached (ADR 0004). The Provider's description wins.
 */

export interface ModelInfoDeps {
  dirs: Dirs;
  http: HttpTransport;
  now: () => Date;
  /** How long to wait for the Provider before falling back; defaults to {@link defaultModelInfoTimeoutMs}. */
  timeoutMs?: number;
  /** Where litevision runs, which decides how a Credential reaches a Provider (ADR 0018). Defaults to `local`. */
  platform?: Platform;
}

export interface ModelInfo {
  docsUrl: string;
  /** The Provider's own description of the Model's parameters, when it publishes one; it wins over `guide` (ADR 0010). */
  parameterSchema?: unknown;
  /** The built-in Parameter Guide entry for the Model's family; omitted when litevision knows none. */
  guide?: ParameterGuide;
}

/** A day: Providers change their Models rarely, and the settings page refreshes whenever the User touches one. */
export const modelInfoTtlMs = 24 * 60 * 60 * 1000;

export const defaultModelInfoTimeoutMs = 5000;

/** Entries written by an earlier litevision also hold `capabilities`, which is ignored. */
const entrySchema = z.object({
  fetchedAt: z.string(),
  /** Omitted when the Provider had nothing to say about the model id. */
  parameterSchema: z.unknown().optional(),
  /** The Model's own docs page, where the Provider named one. */
  docsUrl: z.string().optional(),
});

type CacheEntry = z.infer<typeof entrySchema>;

/** Named for what it held before ADR 0010, so earlier caches are still read. */
const cachePath = (dirs: Dirs) => join(dirs.home, "capabilities.json");

/** Keyed by where the Model lives rather than its Alias, which the User may rename. */
function cacheKey({ model, provider }: ResolvedModel): string {
  return `${model.protocol} ${provider.baseUrl ?? provider.id} ${model.modelId}`;
}

/**
 * Everything known about a Model, of any Modality. Asks the Provider when the cached answer is missing or older than
 * a day, or when `refresh` is set; when the Provider cannot be asked, falls back to the cached answer, then to the
 * built-in one. Throws a ConfigError for a video, music or sound Model whose Protocol makes none.
 */
export async function modelInfo(deps: ModelInfoDeps, resolved: ResolvedModel, options: { refresh?: boolean } = {}): Promise<ModelInfo> {
  const { model } = resolved;
  const adapter = adapterFor(model);
  const modality = model.modality ?? "image";
  const submits = { image: adapter.submit, video: adapter.submitVideo, music: adapter.submitMusic, sound: adapter.submitSound }[modality];
  if (submits === undefined) {
    throw new ConfigError(`Model "${model.alias}" is ${aModel[modality]}, but its Protocol "${model.protocol}" makes no ${makes[modality]} in litevision.`);
  }
  const guide = adapter.parameterGuide?.(model.modelId, modality);
  const builtIn: ModelInfo = {
    docsUrl: adapter.docsUrl(model.modelId, modality),
    ...(guide === undefined ? {} : { guide }),
  };
  const fetchModelInfo = adapter.fetchModelInfo;
  if (fetchModelInfo === undefined) return builtIn;

  const key = cacheKey(resolved);
  const cached = (await readCache(deps.dirs))[key];
  const fresh = cached !== undefined && deps.now().getTime() - Date.parse(cached.fetchedAt) < modelInfoTtlMs;
  let entry = fresh && !options.refresh ? cached : undefined;

  if (entry === undefined) {
    const credential = await credentialFor(deps.dirs, resolved.provider, adapter, deps.platform).catch((error: unknown) => {
      if (error instanceof ConfigError) return undefined;
      throw error;
    });
    const reported =
      credential === undefined
        ? undefined
        : await withTimeout(
            fetchModelInfo.call(
              adapter,
              { providerId: resolved.provider.id, baseUrl: resolved.provider.baseUrl ?? "", modelId: resolved.model.modelId, credential },
              deps.http,
            ),
            deps.timeoutMs ?? defaultModelInfoTimeoutMs,
          ).then(
            (info) => ({ info }),
            () => undefined,
          );
    if (reported !== undefined) {
      entry = toEntry(reported.info, deps.now());
      await writeCacheEntry(deps.dirs, key, entry);
    } else {
      entry = cached;
    }
  }

  // A Parameter Guide's page is about the Model's family; without one, the Provider's own page beats a generic index.
  return {
    ...builtIn,
    ...(entry?.docsUrl === undefined || guide !== undefined ? {} : { docsUrl: entry.docsUrl }),
    ...(entry?.parameterSchema === undefined ? {} : { parameterSchema: entry.parameterSchema }),
  };
}

/** Asks the Provider again about the Model with this Alias, e.g. after the User added it. Never fails. */
export async function refreshModelInfo(deps: ModelInfoDeps, alias: string): Promise<void> {
  await refreshMatching(deps, (resolved) => resolved.model.alias === alias);
}

/** Asks the Provider again about each of its Models that use `protocol`, e.g. after a successful "test connection". Never fails. */
export async function refreshProviderModelInfo(deps: ModelInfoDeps, providerId: string, protocol: string): Promise<void> {
  await refreshMatching(deps, (resolved) => resolved.provider.id === providerId && resolved.model.protocol === protocol);
}

async function refreshMatching(deps: ModelInfoDeps, wanted: (resolved: ResolvedModel) => boolean): Promise<void> {
  try {
    const config = await loadConfig(deps.dirs);
    const resolved = config.models.flatMap((model) => {
      const provider = config.providers.find((candidate) => candidate.id === model.provider);
      return provider === undefined ? [] : [{ model, provider }];
    });
    await Promise.all(resolved.filter(wanted).map((model) => modelInfo(deps, model, { refresh: true }).catch(() => undefined)));
  } catch {
    // Refreshing is a courtesy; a broken configuration is reported where the User is editing it.
  }
}

function toEntry(info: ProviderModelInfo | undefined, now: Date): CacheEntry {
  return {
    fetchedAt: now.toISOString(),
    ...(info?.parameterSchema === undefined ? {} : { parameterSchema: info.parameterSchema }),
    ...(info?.docsUrl === undefined ? {} : { docsUrl: info.docsUrl }),
  };
}

async function readCache(dirs: Dirs): Promise<Record<string, CacheEntry>> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(cachePath(dirs), "utf8"));
  } catch {
    // Missing or unreadable: the cache is only a cache.
    return {};
  }
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  if (!parsed.success) return {};
  const entries: Record<string, CacheEntry> = {};
  for (const [key, raw] of Object.entries(parsed.data)) {
    const entry = entrySchema.safeParse(raw);
    if (entry.success) entries[key] = entry.data;
  }
  return entries;
}

function writeCacheEntry(dirs: Dirs, key: string, entry: CacheEntry): Promise<void> {
  return serialised(cachePath(dirs), async () => {
    const entries = await readCache(dirs);
    entries[key] = entry;
    await writeFileAtomic(cachePath(dirs), `${JSON.stringify(entries, null, 2)}\n`);
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
