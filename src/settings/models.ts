import { z } from "zod";
import { defaultKey, modelNotesMaxLength, modelSchema, type NotesHistory, type StandingOptionsHistory } from "../config.ts";
import { isPlainObject, readConfigObject, updateConfig, type ConfigObject } from "../config-store.ts";
import type { Dirs } from "../dirs.ts";
import { byStatus, optionStatusReader, type OptionStatus, type OptionStatusName } from "../option-status.ts";
import { notesTooLong, replaceNotes, undoNotes } from "../model-notes.ts";
import { supportedProtocols } from "../protocols/index.ts";
import { replaceStandingOptions, standingOptionsProblem, undoStandingOptions } from "../standing-options.ts";
import { aModel, modalities, type Modality } from "../protocols/protocol.ts";
import { codexPairingProblem } from "../codex/provider.ts";
import { addedOnlyByInstall, isLocalModel } from "../local/provider.ts";
import { SettingsError, shortName } from "./providers.ts";

/** A Model as the page sees it. */
export interface ModelView {
  alias: string;
  provider: string;
  modelId: string;
  protocol: string;
  modality: Modality;
  notes: string;
  /** Who changed the Model Notes last and when, and the previous version to undo to. Absent until they first change. */
  notesHistory?: NotesHistory;
  /** Standing Options (ADR 0010); absent when none are set. */
  standingOptions?: Record<string, unknown>;
  /** Who changed the Standing Options last and when, and the previous version to undo to. Absent until they first change. */
  standingOptionsHistory?: StandingOptionsHistory;
  /** True for the default Model of its Modality. */
  default: boolean;
  /** True for a local Model, whose Provider, model id and Protocol only `local install` sets. */
  local?: true;
}

const alias = shortName("An Alias");

const notes = z.string().trim().max(modelNotesMaxLength, notesTooLong);

export const addModelInput = z.object({
  alias,
  provider: z.string().min(1, "Choose a Provider."),
  modelId: z.string().trim().min(1, "Enter a model id.").max(200, "A model id is at most 200 characters."),
  protocol: z
    .string()
    .refine((value) => supportedProtocols().includes(value), { error: () => `Choose a supported Protocol: ${supportedProtocols().join(", ")}.` }),
  modality: z.enum(modalities, { error: () => "Choose whether the Model makes images, videos, music or sound effects." }).default("image"),
  notes: notes.optional(),
  /** Checked against the Model's Protocol once it is known; `null` or `{}` clears them. */
  standingOptions: z.unknown().optional(),
});

export const updateModelInput = addModelInput.omit({ modality: true }).partial().extend({ modality: addModelInput.shape.modality.unwrap().optional() });

/** As stored: `modality` may be missing from Models saved before videos existed. */
type StoredModel = Omit<z.infer<typeof modelSchema>, "modality"> & { modality?: Modality } & Record<string, unknown>;

const storedModels = z.array(modelSchema);

/** Each Modality's default Model, by its Alias; null where there is none. */
type DefaultModels = Record<(typeof defaultKey)[Modality], string | null>;

export async function listModels(
  dirs: Dirs,
): Promise<{ models: ModelView[] } & DefaultModels> {
  const config = await readConfigObject(dirs);
  const saved = (value: unknown) => (typeof value === "string" ? value : null);
  const defaults: DefaultModels = {
    defaultImageModel: saved(config.defaultImageModel),
    defaultVideoModel: saved(config.defaultVideoModel),
    defaultMusicModel: saved(config.defaultMusicModel),
    defaultSoundModel: saved(config.defaultSoundModel),
  };
  return { models: modelsOf(config).map((model) => view(model, defaults)), ...defaults };
}

/**
 * Each Model's Option Statuses (ADR 0011), by Alias, grouped by status. Read-only: they are facts litevision learns
 * from the evidence of ended Jobs (ADR 0015), and a value the User always wants belongs in Standing Options.
 */
export async function listOptionStatuses(dirs: Dirs): Promise<{ models: Record<string, Record<OptionStatusName, OptionStatus[]>> }> {
  const models = modelsOf(await readConfigObject(dirs));
  const statusesOf = await optionStatusReader(dirs);
  return {
    models: Object.fromEntries(models.map((model) => [model.alias, byStatus(statusesOf({ ...model, modality: modalityOf(model) }))])),
  };
}

async function getModel(dirs: Dirs, wanted: string): Promise<ModelView> {
  const model = (await listModels(dirs)).models.find((candidate) => candidate.alias === wanted);
  if (model === undefined) throw notFound(wanted);
  return model;
}

/** Model Notes written with a new Model are the User's, with no previous version to undo to. */
export async function addModel(dirs: Dirs, input: z.infer<typeof addModelInput>, at: Date): Promise<ModelView> {
  await updateConfig(dirs, (config) => {
    const models = modelsOf(config);
    requireFreeAlias(models, input.alias);
    if (isLocalModel(input)) throw new SettingsError(400, addedOnlyByInstall);
    requireProvider(config, input.provider, input.protocol);
    const stored: StoredModel = {
      alias: input.alias,
      provider: input.provider,
      modelId: input.modelId,
      protocol: input.protocol,
      modality: input.modality,
    };
    if (input.notes) {
      stored.notes = input.notes;
      stored.notesHistory = { changedBy: "User", changedAt: at.toISOString() };
    }
    if (input.standingOptions !== undefined) {
      setStandingOptions(stored, input.standingOptions, at);
      // Like Model Notes, the first Standing Options have no previous version to undo to.
      if (stored.standingOptionsHistory) delete stored.standingOptionsHistory.previous;
    }
    config.models = [...models, stored];
  });
  return getModel(dirs, input.alias);
}

/**
 * Changes any of a Model's fields. Renaming a default Model keeps it the default; changing its Modality does not.
 * Changed Model Notes and Standing Options are recorded as the User's, keeping the previous version.
 */
export async function updateModel(dirs: Dirs, wanted: string, input: z.infer<typeof updateModelInput>, at: Date): Promise<ModelView> {
  await updateConfig(dirs, (config) => {
    const models = modelsOf(config);
    const model = models.find((candidate) => candidate.alias === wanted);
    if (model === undefined) throw notFound(wanted);
    const target = { provider: input.provider ?? model.provider, modelId: input.modelId ?? model.modelId, protocol: input.protocol ?? model.protocol };
    const retargeted = target.provider !== model.provider || target.modelId !== model.modelId || target.protocol !== model.protocol;
    if (retargeted && (isLocalModel(model) || isLocalModel(target))) throw new SettingsError(400, addedOnlyByInstall);
    if (input.alias !== undefined && input.alias !== wanted) {
      requireFreeAlias(models, input.alias);
      model.alias = input.alias;
      for (const key of Object.values(defaultKey)) if (config[key] === wanted) config[key] = input.alias;
    }
    if (input.modality !== undefined && input.modality !== modalityOf(model)) {
      if (config[defaultKey[modalityOf(model)]] === model.alias) delete config[defaultKey[modalityOf(model)]];
      model.modality = input.modality;
    }
    if (retargeted) requireProvider(config, target.provider, target.protocol);
    if (input.provider !== undefined) model.provider = input.provider;
    if (input.modelId !== undefined) model.modelId = input.modelId;
    if (input.protocol !== undefined) model.protocol = input.protocol;
    if (input.notes !== undefined) replaceNotes(model, input.notes, "User", at);
    if (input.standingOptions !== undefined) setStandingOptions(model, input.standingOptions, at);
  });
  return getModel(dirs, input.alias ?? wanted);
}

/** Swaps a Model's Notes with their previous version, as a change by the User; a second undo redoes. */
export async function undoModelNotes(dirs: Dirs, wanted: string, at: Date): Promise<ModelView> {
  await updateConfig(dirs, (config) => {
    const model = modelsOf(config).find((candidate) => candidate.alias === wanted);
    if (model === undefined) throw notFound(wanted);
    if (!undoNotes(model, at)) throw new SettingsError(409, `The Model Notes of "${wanted}" have no previous version to undo to.`);
  });
  return getModel(dirs, wanted);
}

/** Swaps a Model's Standing Options with their previous version, as a change by the User; a second undo redoes. */
export async function undoModelStandingOptions(dirs: Dirs, wanted: string, at: Date): Promise<ModelView> {
  await updateConfig(dirs, (config) => {
    const model = modelsOf(config).find((candidate) => candidate.alias === wanted);
    if (model === undefined) throw notFound(wanted);
    const previous = model.standingOptionsHistory?.previous;
    if (previous === undefined) throw new SettingsError(409, `The Standing Options of "${wanted}" have no previous version to undo to.`);
    // The Protocol may have changed since, so the previous version is checked again.
    const problem = standingOptionsProblem(previous, model.protocol, modalityOf(model));
    if (problem !== undefined) throw new SettingsError(409, `Cannot undo: ${problem}`);
    undoStandingOptions(model, at);
  });
  return getModel(dirs, wanted);
}

/** Removes a Model; if it was a default Model, no default is left for its Modality. */
export async function removeModel(dirs: Dirs, wanted: string): Promise<void> {
  await updateConfig(dirs, (config) => {
    const models = modelsOf(config);
    if (!models.some((model) => model.alias === wanted)) throw notFound(wanted);
    config.models = models.filter((model) => model.alias !== wanted);
    for (const key of Object.values(defaultKey)) if (config[key] === wanted) delete config[key];
  });
}

export const setDefaultInput = z.object({ alias: z.string().nullable() });

/** Makes a Model the default Model of its Modality, or, with `null`, leaves that Modality no default. */
export async function setDefaultModel(dirs: Dirs, modality: Modality, wanted: string | null): Promise<{ alias: string | null }> {
  const key = defaultKey[modality];
  await updateConfig(dirs, (config) => {
    if (wanted === null) {
      delete config[key];
      return;
    }
    const model = modelsOf(config).find((candidate) => candidate.alias === wanted);
    if (model === undefined) throw notFound(wanted);
    if (modalityOf(model) !== modality) {
      throw new SettingsError(400, `"${wanted}" is ${aModel[modalityOf(model)]}, so it cannot be the default ${modality} Model.`);
    }
    config[key] = wanted;
  });
  return { alias: wanted };
}

/** Replaces a Model's Standing Options as the User's change, or with `null` or `{}` removes them; rejects what could never apply. */
function setStandingOptions(model: StoredModel, value: unknown, at: Date): void {
  const next = value === null ? {} : value;
  const problem = standingOptionsProblem(next, model.protocol, modalityOf(model));
  if (problem !== undefined) throw new SettingsError(400, problem);
  replaceStandingOptions(model, next as Record<string, unknown>, "User", at);
}

function requireFreeAlias(models: StoredModel[], wanted: string): void {
  if (models.some((model) => model.alias === wanted)) {
    throw new SettingsError(409, `A Model with the Alias "${wanted}" already exists. Choose another Alias.`);
  }
}

/** Refuses a Provider that does not exist, or that a Model with this Protocol cannot run on. */
function requireProvider(config: ConfigObject, id: string, protocol: string): void {
  const providers = Array.isArray(config.providers) ? config.providers : [];
  const provider = providers.filter(isPlainObject).find((candidate) => candidate.id === id);
  if (provider === undefined) throw new SettingsError(400, `There is no Provider named "${id}". Add it under Providers first.`);
  const problem = codexPairingProblem(provider, protocol);
  if (problem !== undefined) throw new SettingsError(400, problem);
}

/** The stored Model objects themselves, so edits keep any fields litevision does not know. */
function modelsOf(config: ConfigObject): StoredModel[] {
  if (config.models === undefined) return [];
  const parsed = storedModels.safeParse(config.models);
  if (!parsed.success) throw new SettingsError(409, `The Models in config.json are invalid: ${z.prettifyError(parsed.error)}`);
  return config.models as StoredModel[];
}

/** Models saved before videos existed have no `modality` and are image Models. */
function modalityOf(model: StoredModel): Modality {
  return model.modality ?? "image";
}

function view(model: StoredModel, defaults: DefaultModels): ModelView {
  const modality = modalityOf(model);
  return {
    alias: model.alias,
    provider: model.provider,
    modelId: model.modelId,
    protocol: model.protocol,
    modality,
    notes: model.notes ?? "",
    ...(model.notesHistory && { notesHistory: model.notesHistory }),
    ...(model.standingOptions && { standingOptions: model.standingOptions }),
    ...(model.standingOptionsHistory && { standingOptionsHistory: model.standingOptionsHistory }),
    default: model.alias === defaults[defaultKey[modality]],
    ...(isLocalModel(model) && { local: true as const }),
  };
}

function notFound(wanted: string): SettingsError {
  return new SettingsError(404, `There is no Model with the Alias "${wanted}".`);
}
