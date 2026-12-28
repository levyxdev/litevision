import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { deleteJobs } from "../deletion.ts";
import type { Dirs } from "../dirs.ts";
import type { HttpTransport } from "../http.ts";
import type { Catalog } from "../local/catalog.ts";
import { checkLocal } from "../local/check.ts";
import type { Hardware } from "../local/hardware.ts";
import { localProviderId } from "../local/provider.ts";
import { refreshModelInfo, refreshProviderModelInfo, type ModelInfoDeps } from "../model-info.ts";
import { supportedProtocols } from "../protocols/index.ts";
import { fetchModelIds, testConnection } from "./connection.ts";
import { jobFilterInput, jobHistoryPage, jobHistoryQuery, jobImage, jobReference, pickFromPage, pickInput, rateJobFromPage, rateJobInput, type ServedFile } from "./job-history.ts";
import {
  addModel,
  addModelInput,
  listModels,
  listOptionStatuses,
  removeModel,
  setDefaultModel,
  setDefaultInput,
  undoModelNotes,
  undoModelStandingOptions,
  updateModel,
  updateModelInput,
} from "./models.ts";
import {
  addProvider,
  addProviderInput,
  getProvider,
  listProviders,
  providerPresets,
  removeCredential,
  removeProvider,
  SettingsError,
  updateProvider,
  updateProviderInput,
} from "./providers.ts";

export interface RouteContext {
  params: Record<string, string>;
  /** The URL's query. */
  query: URLSearchParams;
  /** The parsed JSON body; `undefined` for GET. */
  body: unknown;
  dirs: Dirs;
  http: HttpTransport;
  now: () => Date;
  /** What the local Provider's connection test reads. */
  local: { catalog: Catalog; hardware: () => Promise<Hardware> };
}

/** `undefined` answers 204 No Content; `image` answers with the image's own bytes rather than JSON. */
export type RouteResult = { status?: number; body: unknown } | { image: ServedFile } | undefined;

interface Route {
  method: string;
  /** Path segments; `:name` captures one segment into `params.name`. */
  path: string;
  handler(context: RouteContext): Promise<RouteResult>;
}

/**
 * The settings JSON API. Every route sits behind the three checks of ADR 0001.
 */
const routes: Route[] = [
  {
    method: "GET",
    path: "/api/presets",
    handler: async () => ({ body: { presets: providerPresets } }),
  },
  {
    method: "GET",
    path: "/api/providers",
    handler: async ({ dirs }) => ({ body: { providers: await listProviders(dirs) } }),
  },
  {
    method: "POST",
    path: "/api/providers",
    handler: async ({ dirs, body }) => ({ status: 201, body: { provider: await addProvider(dirs, parse(addProviderInput, body)) } }),
  },
  {
    method: "GET",
    path: "/api/providers/:id",
    handler: async ({ dirs, params }) => ({ body: { provider: await getProvider(dirs, params.id!) } }),
  },
  {
    method: "PATCH",
    path: "/api/providers/:id",
    handler: async ({ dirs, params, body }) => ({
      body: { provider: await updateProvider(dirs, params.id!, parse(updateProviderInput, body)) },
    }),
  },
  {
    method: "DELETE",
    path: "/api/providers/:id",
    handler: async ({ dirs, params }) => {
      await removeProvider(dirs, params.id!);
      return undefined;
    },
  },
  {
    method: "DELETE",
    path: "/api/providers/:id/credential",
    handler: async ({ dirs, params }) => ({ body: { provider: await removeCredential(dirs, params.id!) } }),
  },
  {
    method: "POST",
    path: "/api/providers/:id/test-connection",
    handler: async ({ dirs, http, now, params, body, local }) => {
      if (params.id === localProviderId) {
        await getProvider(dirs, params.id);
        return { body: await checkLocal(dirs, local.catalog, await local.hardware()) };
      }
      const { protocol } = parse(protocolInput, body);
      const result = await testConnection(dirs, http, params.id!, protocol);
      if (result.result === "success") await refreshProviderModelInfo(infoDeps(dirs, http, now), params.id!, protocol);
      return { body: result };
    },
  },
  {
    method: "POST",
    path: "/api/providers/:id/model-ids",
    handler: async ({ dirs, http, params, body }) => {
      const { protocol } = parse(protocolInput, body);
      return { body: await fetchModelIds(dirs, http, params.id!, protocol) };
    },
  },
  {
    method: "GET",
    path: "/api/protocols",
    handler: async () => ({ body: { protocols: supportedProtocols() } }),
  },
  {
    method: "GET",
    path: "/api/models",
    handler: async ({ dirs }) => ({ body: await listModels(dirs) }),
  },
  {
    // Read-only (ADR 0011): no route changes an Option Status.
    method: "GET",
    path: "/api/option-statuses",
    handler: async ({ dirs }) => ({ body: await listOptionStatuses(dirs) }),
  },
  {
    method: "POST",
    path: "/api/models",
    handler: async ({ dirs, http, now, body }) => {
      const model = await addModel(dirs, parse(addModelInput, body), now());
      await refreshModelInfo(infoDeps(dirs, http, now), model.alias);
      return { status: 201, body: { model } };
    },
  },
  {
    method: "PATCH",
    path: "/api/models/:alias",
    handler: async ({ dirs, http, now, params, body }) => {
      const model = await updateModel(dirs, params.alias!, parse(updateModelInput, body), now());
      await refreshModelInfo(infoDeps(dirs, http, now), model.alias);
      return { body: { model } };
    },
  },
  {
    method: "POST",
    path: "/api/models/:alias/notes/undo",
    handler: async ({ dirs, now, params }) => ({ body: { model: await undoModelNotes(dirs, params.alias!, now()) } }),
  },
  {
    method: "POST",
    path: "/api/models/:alias/standing-options/undo",
    handler: async ({ dirs, now, params }) => ({ body: { model: await undoModelStandingOptions(dirs, params.alias!, now()) } }),
  },
  {
    method: "DELETE",
    path: "/api/models/:alias",
    handler: async ({ dirs, params }) => {
      await removeModel(dirs, params.alias!);
      return undefined;
    },
  },
  {
    method: "PUT",
    path: "/api/default-image-model",
    handler: async ({ dirs, body }) => ({
      body: { defaultImageModel: (await setDefaultModel(dirs, "image", parse(setDefaultInput, body).alias)).alias },
    }),
  },
  {
    method: "PUT",
    path: "/api/default-video-model",
    handler: async ({ dirs, body }) => ({
      body: { defaultVideoModel: (await setDefaultModel(dirs, "video", parse(setDefaultInput, body).alias)).alias },
    }),
  },
  {
    method: "PUT",
    path: "/api/default-music-model",
    handler: async ({ dirs, body }) => ({
      body: { defaultMusicModel: (await setDefaultModel(dirs, "music", parse(setDefaultInput, body).alias)).alias },
    }),
  },
  {
    method: "PUT",
    path: "/api/default-sound-model",
    handler: async ({ dirs, body }) => ({
      body: { defaultSoundModel: (await setDefaultModel(dirs, "sound", parse(setDefaultInput, body).alias)).alias },
    }),
  },
  {
    method: "GET",
    path: "/api/jobs",
    handler: async ({ dirs, query }) => ({ body: await jobHistoryPage(dirs, parse(jobHistoryQuery, Object.fromEntries(query))) }),
  },
  {
    // Deletes for good, as delete_jobs does; the page asks the User first.
    method: "POST",
    path: "/api/jobs/delete",
    handler: async ({ dirs, body }) => {
      const { jobIds, filter } = parse(deleteJobsInput, body);
      return { body: await deleteJobs(dirs, jobIds !== undefined ? { jobIds } : { filter: filter! }) };
    },
  },
  {
    method: "POST",
    path: "/api/jobs/:id/rating",
    handler: async ({ dirs, now, params, body }) => ({
      body: { rating: await rateJobFromPage(dirs, params.id!, parse(rateJobInput, body), now()) },
    }),
  },
  {
    method: "POST",
    path: "/api/comparisons/:id/pick",
    handler: async ({ dirs, now, params, body }) => ({
      body: { pick: await pickFromPage(dirs, params.id!, parse(pickInput, body), now()) },
    }),
  },
  {
    // An <img> cannot send the token header, so the page puts the token in this URL's query instead.
    method: "GET",
    path: "/api/jobs/:id/files/:index",
    handler: async ({ dirs, params }) => ({ image: await jobImage(dirs, params.id!, params.index!) }),
  },
  {
    // Served like a result, with the token in the URL.
    method: "GET",
    path: "/api/jobs/:id/references/:index",
    handler: async ({ dirs, params }) => ({ image: await jobReference(dirs, params.id!, params.index!) }),
  },
];

/** Adding or changing a Model, or a successful "test connection", asks the Provider again about its Models (ADR 0004). */
function infoDeps(dirs: Dirs, http: HttpTransport, now: () => Date): ModelInfoDeps {
  return { dirs, http, now };
}

/** The Jobs to delete: by id, or every Job matching filters at the moment of deleting. */
const deleteJobsInput = z
  .object({
    jobIds: z.array(z.string().min(1), { message: "Choose the Jobs to delete." }).min(1, "Choose the Jobs to delete.").optional(),
    filter: jobFilterInput.optional(),
  })
  .refine((input) => (input.jobIds === undefined) !== (input.filter === undefined), "Choose the Jobs to delete, or filters, but not both.");

const protocolInput = z.object({ protocol: z.string().trim().min(1, "Choose a Protocol.") });

export function matchRoute(method: string, pathname: string): { handler: Route["handler"]; params: Record<string, string> } | undefined {
  const segments = pathname.split("/");
  for (const route of routes) {
    if (route.method !== method) continue;
    const pattern = route.path.split("/");
    if (pattern.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = pattern.every((part, index) => {
      const segment = segments[index]!;
      if (!part.startsWith(":")) return part === segment;
      if (segment === "") return false;
      try {
        params[part.slice(1)] = decodeURIComponent(segment);
      } catch {
        return false;
      }
      return true;
    });
    if (matches) return { handler: route.handler, params };
  }
  return undefined;
}

const maxBodyBytes = 64 * 1024;

export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new SettingsError(413, "The request is too large.");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new SettingsError(415, "Send JSON.");
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new SettingsError(400, "The request is not valid JSON.");
  }
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body);
  // Report what is wrong, never the values themselves: one of them may be a Credential.
  if (!parsed.success) throw new SettingsError(400, parsed.error.issues.map((issue) => issue.message).join(" "));
  return parsed.data;
}
