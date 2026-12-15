/**
 * Where litevision runs, as far as it changes how a Credential reaches a Provider (ADR 0018). In Claude Code on the
 * web, the platform's network proxy adds the key the User saved for a host to every request to it, so litevision
 * sends a placeholder in its place and never holds the key.
 */
export type Platform = "local" | "claude-code-web";

export function detectPlatform(env: NodeJS.ProcessEnv = process.env): Platform {
  return env.CLAUDE_CODE_REMOTE === "true" ? "claude-code-web" : "local";
}

/** What litevision sends where the platform puts the Credential, in the header the Provider reads it from. */
export const credentialPlaceholder = "litevision-placeholder";

/** The header a Provider reads its Credential from, and the word before the key, if any. */
export interface CredentialHeader {
  name: string;
  prefix?: string;
}

/** The header most Protocols send the Credential in. */
export const bearerHeader: CredentialHeader = { name: "Authorization", prefix: "Bearer" };

/** What Claude Code's credential form needs to save a Provider's key: its host, and its header unless that is `Authorization: Bearer`. */
export interface CredentialForm {
  host: string;
  header_name?: string;
  prefix?: string;
}

export function credentialForm(baseUrl: string, header: CredentialHeader = bearerHeader): CredentialForm {
  const host = new URL(baseUrl).hostname;
  if (header.name === bearerHeader.name && header.prefix === bearerHeader.prefix) return { host };
  return { host, header_name: header.name, ...(header.prefix === undefined ? {} : { prefix: header.prefix }) };
}

/** Where the User saves a Provider's key in Claude Code, in words, e.g. "host api.openai.com". */
export function describeCredentialForm(form: CredentialForm): string {
  const header = form.header_name === undefined ? "" : `, header ${form.header_name} with ${form.prefix === undefined ? "no prefix" : `prefix ${form.prefix}`}`;
  return `host ${form.host}${header}`;
}

/** Why a Job failed when its Provider refused the key Claude Code was to add, and how the Agent gets it saved. */
export function refusedOnPlatformMessage(providerId: string, form: CredentialForm, said: string | undefined): string {
  const where = describeCredentialForm(form);
  return (
    `Provider "${providerId}" refused the request's key: Claude Code did not add a valid key for ${where}. ` +
    `Ask the User to save it with Claude Code's credential form (\`request_credential\`) for ${where}; never ask for it in the conversation.` +
    (said === undefined ? "" : ` The Provider said: ${said}`)
  );
}
