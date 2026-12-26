/**
 * What makes a Provider the User's Codex (ADR 0021): the Provider named `codex` that has no base URL. litevision
 * reaches it by running the Codex installed on the User's machine, which is signed in itself, so it has no Credential
 * either. A Provider named `codex` that has a base URL is a relay the User named so, and works like any other.
 */

export const codexProviderId = "codex";

/** The Protocol its Models speak: Codex's app-server, which no other Provider has. */
export const codexProtocol = "codex";

/** Codex's own name for its image tool, the one model id it offers. Codex decides which image model is behind it. */
export const codexModelId = "image_gen";

export const isCodexProvider = (provider: { id?: unknown; baseUrl?: unknown }) => provider.id === codexProviderId && provider.baseUrl === undefined;

/** Why a Model cannot pair this Provider and Protocol; undefined when it can. */
export function codexPairingProblem(provider: { id?: unknown; baseUrl?: unknown }, protocol: string): string | undefined {
  if (isCodexProvider(provider) === (protocol === codexProtocol)) return undefined;
  return `Protocol \`${codexProtocol}\` and the Provider "${codexProviderId}" without a base URL, which is the User's own Codex, go only with each other.`;
}
