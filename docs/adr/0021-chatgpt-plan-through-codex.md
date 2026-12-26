# The User's ChatGPT plan is reached through their own Codex

A paid ChatGPT plan includes image generation, but the plan has no API key, so a User who pays for one could not use it in litevision. Its images can be had in three ways: by replaying the website's requests with the User's cookies, through "Sign in with ChatGPT", or through Codex, whose built-in image tool counts toward the plan's Codex limits. litevision uses Codex. It runs the Codex the User installed as `codex app-server`, the interface Codex gives other programs, as the Provider `codex` and the Protocol `codex`.

- **Codex holds the login.** litevision reads no token and no cookie, and does not open `~/.codex/auth.json`. Codex sends its own requests, as when the User works in it. The Provider therefore has no Credential and, as litevision calls no address, no base URL.
- **The image tool can be called only by one of Codex's language models**, so each image is one turn. litevision picks Codex's small model at low effort, replaces Codex's instructions with "pass this JSON object on as it is", and turns off the shell, plugins, hooks and the User's MCP servers, in a read-only sandbox. Codex can then do nothing but make images, and a turn costs about 5,000 input tokens instead of 10,000. The turn is interrupted once its image is there.
- **The prompt still goes out verbatim.** A language model stands between litevision and the image model, so this can no longer be guaranteed, only checked: Codex reports the prompt its tool got, and a changed one is reported to the Agent as a `mismatch`.
- **`provider_options` are the image tool's own arguments**, passed on untranslated (ADR 0010). There is one: `transparent_background`. The tool has no size or quality, and refuses fields it does not know by name, which the Agent sees as a rejected option.
- **The model id is `image_gen`**, the tool's own name. Codex decides which image model is behind it, GPT Image 2 today, and may change it without notice; naming that model would make the Job history wrong when it does.
- **A turn belongs to the Codex that runs it**, and that one to one Job. litevision starts a Codex per Job, one turn per image, and stops it when the Job ends or is cancelled. A Job lost with its litevision is not resumed.
- **Codex's own copy of each image is removed**, so deleting a Job still leaves nothing behind.

A Provider named `codex` that has a base URL is a relay the User named so before, and stays one.

## Considered Options

- **The website's private API, with the User's cookies** (chatgpt2api and others; Gemini-API does the same for Gemini): rejected. OpenAI's terms forbid extracting output automatically and bypassing limits, one such project's own README warns of permanent bans, and a cookie opens the User's whole account. litevision would put at risk an account the User pays for.
- **"Sign in with ChatGPT"**, which lets open-source apps use the plan: rejected for now, because it excludes image generation. Worth another look if that changes, as it needs no Codex.
- **`codex exec`**: rejected because its output does not include the image or the prompt the tool got, so Codex would need a shell to copy the file, and a changed prompt would go unseen.
- **One Codex shared by every Job, or its background daemon**: rejected because it starts in about two seconds, next to an image's fifteen to forty, and a shared one needs the locking of ADR 0014.
- **The same for a Google AI plan, through the Antigravity CLI**: rejected. In Google's developer forum the answer to this very design was that consumer plans do not permit a third-party agent to delegate work to it.

## Consequences

The User must keep Codex up to date: OpenAI refuses old versions, and litevision then asks for the update by its command. Only fields of the stable interface are used, but the image tool's name and arguments are Codex's own and may change. Images come at about 1.5 megapixels, so for 2K, 4K or a set quality the User still needs a Provider with an API key. Images share the limits of the User's own work in Codex, so many of them can use up what that work needs.
