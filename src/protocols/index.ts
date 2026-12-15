import { ConfigError, requireCredential, savedCredentialOf, type Model, type Provider } from "../config.ts";
import type { Dirs } from "../dirs.ts";
import { credentialPlaceholder, type Platform } from "../platform.ts";
import { apimart } from "./apimart.ts";
import { gemini } from "./gemini.ts";
import { openaiImages } from "./openai-images.ts";
import type { ProtocolAdapter } from "./protocol.ts";
import { sdcpp } from "./sdcpp.ts";
import { together } from "./together.ts";
import { venice } from "./venice.ts";

const adapters: Record<string, ProtocolAdapter> = {
  "openai-images": openaiImages,
  gemini,
  apimart,
  venice,
  together,
  sdcpp,
};

/** The Protocols litevision supports, which a Model may use. */
export function supportedProtocols(): string[] {
  return Object.keys(adapters);
}

/** The adapter for a Protocol name, if litevision supports it. */
export function adapterForProtocol(protocol: string): ProtocolAdapter | undefined {
  return Object.hasOwn(adapters, protocol) ? adapters[protocol] : undefined;
}

export function adapterFor(model: Model): ProtocolAdapter {
  const adapter = adapterForProtocol(model.protocol);
  if (adapter === undefined) {
    throw new ConfigError(
      `Model "${model.alias}" uses Protocol "${model.protocol}", which litevision does not support. Supported Protocols: ${supportedProtocols().join(", ")}.`,
    );
  }
  return adapter;
}

/**
 * The Credential a Job on `provider` sends through `adapter`: empty for a Protocol that needs none. In Claude Code on
 * the web, a Provider with none saved gets a placeholder, which the platform replaces with the key (ADR 0018).
 */
export async function credentialFor(dirs: Dirs, provider: Provider, adapter: ProtocolAdapter, platform: Platform = "local"): Promise<string> {
  if (adapter.needsCredential === false) return "";
  if (platform === "claude-code-web") return (await savedCredentialOf(dirs, provider)) ?? credentialPlaceholder;
  return requireCredential(dirs, provider);
}

/**
 * Test seam: makes `adapter` available as Protocol `name` until the returned function is called. Lets tests drive
 * shared behaviour (Provider descriptions, partial results) before every real Protocol has it.
 */
export function registerProtocol(name: string, adapter: ProtocolAdapter): () => void {
  if (Object.hasOwn(adapters, name)) throw new Error(`Protocol "${name}" is already registered.`);
  adapters[name] = adapter;
  return () => {
    delete adapters[name];
  };
}
