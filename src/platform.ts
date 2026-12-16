import type { ModelTarget, ProtocolAdapter } from "./protocols/protocol.ts";

/**
 * Where litevision runs, as far as it changes how a Credential reaches a Provider (ADR 0018). In Claude Code on the
 * web, the platform's network proxy adds the key the User saved for a host to every request to it, so litevision
 * sends a placeholder in its place and never holds the key.
 */
export type Platform = "local" | "claude-code-web";

export function detectPlatform(): Platform {
  return process.env.CLAUDE_CODE_REMOTE === "true" ? "claude-code-web" : "local";
}

/** What litevision sends where the platform puts the Credential, in the header the Provider reads it from. */
export const credentialPlaceholder = "litevision-placeholder";

/** The header a Provider reads its Credential from, and the word before the key, if any. */
export interface CredentialHeader {
  name: string;
  prefix?: string;
}

/** The header most Protocols send the Credential in. */
const bearerHeader: CredentialHeader = { name: "Authorization", prefix: "Bearer" };

/** What Claude Code's credential form needs to save a Provider's key: its host, and its header unless that is `Authorization: Bearer`. */
export interface CredentialForm {
  host: string;
  header?: CredentialHeader;
}

export function credentialForm(baseUrl: string, header: CredentialHeader = bearerHeader): CredentialForm {
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : baseUrl;
  const isBearer = header.name === bearerHeader.name && header.prefix === bearerHeader.prefix;
  return isBearer ? { host } : { host, header };
}

/** Where the User saves a Provider's key in Claude Code, in words, e.g. "host api.openai.com". */
function describeCredentialForm({ host, header }: CredentialForm): string {
  if (header === undefined) return `host ${host}`;
  return `host ${host}, header ${header.name} with ${header.prefix === undefined ? "no prefix" : `prefix ${header.prefix}`}`;
}

/** How the Agent sets litevision up in Claude Code on the web, where there is no settings page. */
export const setupOnTheWeb =
  "litevision runs in Claude Code on the web, with no settings page: set up Providers and Models yourself with `set_provider` and `set_model`. Never ask the User for a Credential in the conversation: ask them to save each Provider's key with Claude Code's credential form (`request_credential`), which adds it to litevision's requests.";

/**
 * Why a Job failed, as the Agent should read it. In Claude Code on the web a refused key is one the platform did not
 * add, which the User fixes in Claude Code's credential form; elsewhere the reason stands as the Provider gave it.
 */
export function refusedKeyReason(platform: Platform, adapter: ProtocolAdapter, target: ModelTarget, reason: string, said: string | undefined): string {
  if (platform !== "claude-code-web" || adapter.needsCredential === false) return reason;
  const where = describeCredentialForm(credentialForm(target.baseUrl, adapter.credentialHeader));
  return (
    `Provider "${target.providerId}" refused the request's key: Claude Code did not add a valid key for ${where}. ` +
    `Ask the User to save it with Claude Code's credential form (\`request_credential\`) for ${where}; never ask for it in the conversation.` +
    (said === undefined ? "" : ` The Provider said: ${said}`)
  );
}
