# In Claude Code on the web, the platform adds the Credential to requests

A Claude Code on the web session runs on a temporary machine with no browser the User can reach, so the settings page of ADR 0001 cannot take a Credential there, and the only way left was the one ADR 0001 rejects: pasting the key into chat. That platform already keeps secrets outside the machine: the User saves a key in the platform's own form, for one host, and its network proxy adds the key to every request to that host. litevision therefore leaves the Credential to the platform when it runs there (`CLAUDE_CODE_REMOTE=true`). It saves none for the Provider and sends a placeholder in the Protocol's own header (`Authorization: Bearer …`, or `x-goog-api-key` for `gemini`), which the proxy replaces. The Agent sets up the Provider and its Models itself with MCP tools, then asks the User for the key through the platform's form, never in the conversation. A request refused for its key is reported as the platform not having added a valid one, so the Agent asks the User again through the form.

The Agent may set up and change Providers and Models with those tools without asking each time, in Claude Code on the web and on the User's own machine alike. On the web this risks nothing: the proxy adds a key only on the host it was saved for, so a changed base URL never receives it. The machine forgets litevision's configuration when the session ends, while the key stays with the platform, so once it is set up the Agent writes the same configuration, Model Notes and Standing Options included, into the environment's setup script as `litevision` commands, and every later session starts configured. The User approves each change to the script in the platform's prompt, and the Agent rewrites the script whenever that configuration changes, so what the User taught one session reaches the next.

## Considered Options

- **Hidden entry in a terminal** (`litevision credential set`): rejected because a User of Claude Code on the web has only the chat, with no terminal on that machine.
- **Read the key from an environment variable**: rejected because that platform keeps environment variables in plain text, shown to whoever edits the environment, and offers its secrets only through the proxy.
- **An end-to-end encrypted handoff from another device**: rejected for now, because it needs a hosted page and a key pair that dies with the MCP process, and is only needed on a platform that keeps no secrets for the User at all.
- **The User pastes the key into chat**: rejected outright, as in ADR 0001.

## Consequences

On the User's own machine a Credential is still saved in `credentials.json`, so an Agent that changes a Provider's base URL there sends that Credential to the new host. ADR 0001 already leaves a malicious Agent out of scope; this widens what a misled one can do, and is accepted so the Agent can configure litevision without the settings page. What litevision records or learns rather than what is configured still ends with a web session: the Job history and its Ratings, and the Evidence behind each Option Status.
