import type { z } from "zod";
import { codexProviderId } from "./codex/provider.ts";
import { ConfigError } from "./config.ts";
import type { Dirs } from "./dirs.ts";
import { modalities, type Modality } from "./protocols/protocol.ts";
import { addModel, addModelInput, listModels, setDefaultModel, updateModel, updateModelInput, type ModelView } from "./settings/models.ts";
import { addProvider, addProviderInput, listProviders, SettingsError, updateProvider, type ProviderView } from "./settings/providers.ts";

/**
 * Setting up Providers and Models outside the settings page, for the Agent's tools and the CLI (ADR 0018). Each call
 * adds subject is missing or changes subject is there, so running it again changes nothing. A Credential is never taken
 * here: the User enters it in the settings page, or the Agent platform adds it to requests.
 */

export interface ProviderSetting {
  id: string;
  /** Left out for the User's Codex, which has none (ADR 0021). */
  baseUrl?: string;
}

/** Adds a Provider, or changes the base URL of the one with that id. */
export async function setProvider(dirs: Dirs, input: ProviderSetting): Promise<ProviderView> {
  return asConfigErrors(async () => {
    const { id, baseUrl } = validated(addProviderInput, input);
    const exists = (await listProviders(dirs)).some((provider) => provider.id === id);
    return exists ? updateProvider(dirs, id, { baseUrl }) : addProvider(dirs, { id, baseUrl });
  });
}

export interface ModelSetting {
  alias: string;
  provider?: string;
  modelId?: string;
  protocol?: string;
  modality?: Modality;
  /** Model Notes and Standing Options, recorded as the User's change; only the CLI sets them here. */
  notes?: string;
  standingOptions?: Record<string, unknown>;
  /** Makes it the default Model of its Modality. */
  default?: boolean;
}

/** Adds a Model, or changes the fields given of the one with that Alias, keeping the others. */
export async function setModel(dirs: Dirs, input: ModelSetting, at: Date): Promise<ModelView> {
  return asConfigErrors(async () => {
    const { default: makeDefault, ...fields } = input;
    const exists = (await listModels(dirs)).models.some((model) => model.alias === input.alias);
    let model: ModelView;
    if (exists) {
      const { alias, ...changes } = fields;
      model = await updateModel(dirs, alias, validated(updateModelInput.omit({ alias: true }), changes), at);
    } else {
      const missing = (["provider", "modelId", "protocol"] as const).filter((key) => fields[key] === undefined);
      if (missing.length > 0) throw new ConfigError(`A new Model needs ${missing.map(fieldName).join(", ")}.`);
      model = await addModel(dirs, validated(addModelInput, fields), at);
    }
    if (makeDefault === true && !model.default) {
      await setDefaultModel(dirs, model.modality, model.alias);
      model = { ...model, default: true };
    }
    return model;
  });
}

const fieldName = (key: "provider" | "modelId" | "protocol") => ({ provider: "provider", modelId: "model_id", protocol: "protocol" })[key];

function validated<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ConfigError(result.error.issues.map((issue) => issue.message).join(" "));
  return result.data;
}

/** The settings page's refusals, as errors the Agent can relay. */
async function asConfigErrors<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof SettingsError) throw new ConfigError(error.message);
    throw error;
  }
}

/** A CLI command that sets up a Provider or a Model. */
export type ConfigureCommand = { kind: "provider"; setting: ProviderSetting } | { kind: "model"; setting: ModelSetting };

const modelFlags: Record<string, keyof ModelSetting> = {
  "--provider": "provider",
  "--model-id": "modelId",
  "--protocol": "protocol",
  "--modality": "modality",
  "--notes": "notes",
  "--standing-options": "standingOptions",
};

/** Reads `provider set <id> --base-url <url>` or `model set <alias> [flags]`; a string is subject is wrong. */
export function parseConfigure(subject: "provider" | "model", [action, name, ...flags]: string[]): ConfigureCommand | string {
  if (action !== "set") return `Unknown ${subject} command: ${action ?? "(none)"}`;
  if (name === undefined || name.startsWith("-")) return `Name the ${subject === "provider" ? "Provider" : "Model's Alias"} to set.`;
  const values: Record<string, string> = {};
  let makeDefault = false;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index]!;
    if (subject === "model" && flag === "--default") {
      makeDefault = true;
      continue;
    }
    const isKnownFlag = subject === "provider" ? flag === "--base-url" : flag in modelFlags;
    if (!isKnownFlag) return `Unknown option for ${subject} set: ${flag}`;
    const flagValue = flags[++index];
    if (flagValue === undefined) return `${flag} needs a value.`;
    values[flag] = flagValue;
  }
  if (subject === "provider") {
    const baseUrl = values["--base-url"];
    if (baseUrl === undefined && name !== codexProviderId) return "Give the Provider's --base-url.";
    return { kind: "provider", setting: { id: name, ...(baseUrl === undefined ? {} : { baseUrl }) } };
  }
  const setting: ModelSetting = { alias: name, ...(makeDefault ? { default: true } : {}) };
  for (const [flag, flagValue] of Object.entries(values)) {
    const key = modelFlags[flag]!;
    if (key === "standingOptions") {
      let options: unknown;
      try {
        options = JSON.parse(flagValue);
      } catch {
        return "--standing-options takes a JSON object.";
      }
      if (typeof options !== "object" || options === null || Array.isArray(options)) return "--standing-options takes a JSON object.";
      setting.standingOptions = options as Record<string, unknown>;
    } else if (key === "modality") {
      const modality = modalities.find((known) => known === flagValue);
      if (modality === undefined) return "--modality is image, video, music or sound.";
      setting.modality = modality;
    } else {
      (setting as unknown as Record<string, string>)[key] = flagValue;
    }
  }
  return { kind: "model", setting };
}

/** Runs a configure command for the User in a terminal or a setup script. */
export async function runConfigure(command: ConfigureCommand, deps: { dirs: Dirs; now: () => Date; print: (line: string) => void }): Promise<number> {
  try {
    if (command.kind === "provider") {
      const provider = await setProvider(deps.dirs, command.setting);
      deps.print(`Provider "${provider.id}" is set${provider.baseUrl === "" ? "" : `, at ${provider.baseUrl}`}.`);
    } else {
      const model = await setModel(deps.dirs, command.setting, deps.now());
      deps.print(`Model "${model.alias}" is set${model.default ? `, the default ${model.modality} Model` : ""}.`);
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    deps.print(error.message);
    return 1;
  }
}
