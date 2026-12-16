import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startHarness, type Harness } from "./harness.ts";
import { recorded, textOf } from "./helpers.ts";

/** The Agent sets up Providers and Models itself (ADR 0018); the Credential never passes through it. */

const generationsUrl = "POST https://api.openai.com/v1/images/generations";
const apiKey = "sk-test-0000secret0000";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const call = (name: string, args: Record<string, unknown>) => harness!.client.callTool({ name, arguments: args });

async function storedConfig(h: Harness): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(h.dirs.home, "config.json"), "utf8"));
}

describe("set_provider and set_model", () => {
  test("take the Agent from nothing configured to a working generate_image, with the Credential the User saved", async () => {
    harness = await startHarness({ credentials: { openai: { apiKey } }, routes: { [generationsUrl]: recorded("openai/generations.json") } });

    const provider = await call("set_provider", { id: "openai", base_url: "https://api.openai.com/v1" });
    expect(provider.isError).toBeFalsy();
    const model = await call("set_model", { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images", default: true });
    expect(model.isError).toBeFalsy();

    const generated = await call("generate_image", { prompt: "a fox" });
    expect(generated.isError).toBeFalsy();
    expect(harness.requests[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(JSON.stringify([provider, model])).not.toContain(apiKey);
  });

  test("change only the fields given, keep Model Notes and Standing Options, and change nothing when run again", async () => {
    harness = await startHarness({
      config: {
        providers: [{ id: "openai", baseUrl: "https://api.openai.com/v1" }],
        models: [{ alias: "gpt-image", provider: "openai", modelId: "gpt-image-1", protocol: "openai-images", notes: "cheap", standingOptions: { quality: "low" } }],
      },
    });

    await call("set_provider", { id: "openai", base_url: "https://images.example.com/v1" });
    const changed = await call("set_model", { alias: "gpt-image", model_id: "gpt-image-2" });
    expect(changed.structuredContent).toEqual({ model: "gpt-image", provider: "openai", model_id: "gpt-image-2", protocol: "openai-images", modality: "image", default: false });
    const once = await storedConfig(harness);

    await call("set_provider", { id: "openai", base_url: "https://images.example.com/v1" });
    await call("set_model", { alias: "gpt-image", model_id: "gpt-image-2" });
    expect(await storedConfig(harness)).toEqual(once);
    expect(once).toEqual({
      providers: [{ id: "openai", baseUrl: "https://images.example.com/v1" }],
      models: [{ alias: "gpt-image", provider: "openai", modelId: "gpt-image-2", protocol: "openai-images", notes: "cheap", standingOptions: { quality: "low" } }],
    });
  });

  test("refuse a new Model without what it needs, and a Provider that does not exist", async () => {
    harness = await startHarness();

    const incomplete = await call("set_model", { alias: "gpt-image", provider: "openai" });
    expect(incomplete.isError).toBe(true);
    expect(textOf(incomplete)).toContain("model_id, protocol");

    const unknown = await call("set_model", { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images" });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('"openai"');
  });
});

describe("in Claude Code on the web", () => {
  const gemini = "https://generativelanguage.googleapis.com/v1beta";

  test("sends a placeholder for the platform to replace, in the header of each Model's Protocol, even over a Credential saved in litevision", async () => {
    harness = await startHarness({
      claudeCodeWeb: true,
      credentials: { openai: { apiKey } },
      routes: { [generationsUrl]: recorded("openai/generations.json"), [`POST ${gemini}/interactions`]: recorded("gemini/interaction.json") },
    });
    await call("set_provider", { id: "openai", base_url: "https://api.openai.com/v1" });
    await call("set_provider", { id: "gemini", base_url: gemini });
    await call("set_model", { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images", default: true });
    await call("set_model", { alias: "nano-banana", provider: "gemini", model_id: "gemini-3.1-flash-image", protocol: "gemini" });

    expect((await call("generate_image", { prompt: "a fox" })).isError).toBeFalsy();
    expect((await call("generate_image", { prompt: "a fox", model: "nano-banana" })).isError).toBeFalsy();

    const [openai, google] = harness.requests.filter((request) => request.method === "POST");
    expect(openai!.headers.get("authorization")).toBe("Bearer litevision-placeholder");
    expect(google!.headers.get("x-goog-api-key")).toBe("litevision-placeholder");
    expect(JSON.parse(await readFile(join(harness.dirs.home, "credentials.json"), "utf8"))).toEqual({ openai: { apiKey } });
  });

  test("with nothing configured, points the Agent at the configuration tools, never at the settings page or the conversation", async () => {
    harness = await startHarness({ claudeCodeWeb: true });
    for (const result of [await call("list_models", {}), await call("generate_image", { prompt: "a fox" })]) {
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("configured yet");
      expect(textOf(result)).toContain("`set_provider`");
      expect(textOf(result)).not.toContain("open_settings");
      expect(textOf(result)).not.toContain("browser");
    }
  });

  test("reports a refused key as one the platform did not add, with what its credential form needs, never as one to paste", async () => {
    const refused = () => Response.json({ error: { message: "Incorrect API key provided.", type: "invalid_request_error", code: "invalid_api_key" } }, { status: 401 });
    const geminiRefused = () => Response.json({ error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" } }, { status: 400 });
    harness = await startHarness({
      claudeCodeWeb: true,
      config: {
        providers: [{ id: "openai", baseUrl: "https://api.openai.com/v1" }, { id: "gemini", baseUrl: gemini }],
        models: [
          { alias: "gpt-image", provider: "openai", modelId: "gpt-image-1", protocol: "openai-images" },
          { alias: "nano-banana", provider: "gemini", modelId: "gemini-3.1-flash-image", protocol: "gemini" },
        ],
      },
      routes: { [generationsUrl]: refused, [`POST ${gemini}/interactions`]: geminiRefused },
    });

    const openai = await call("generate_image", { prompt: "a fox", model: "gpt-image" });
    expect(openai.isError).toBe(true);
    expect(textOf(openai)).toContain("Claude Code did not add a valid key");
    expect(textOf(openai)).toContain("host api.openai.com");
    expect(textOf(openai)).not.toContain("header");
    expect(textOf(openai)).not.toContain("open_settings");
    expect(textOf(openai)).toContain("Incorrect API key provided.");

    const google = await call("generate_image", { prompt: "a fox", model: "nano-banana" });
    expect(textOf(google)).toContain("host generativelanguage.googleapis.com, header x-goog-api-key with no prefix");
  });

  test("set_model tells the Agent what Claude Code's credential form needs when it adds a Provider's first Model, and only then", async () => {
    harness = await startHarness({ claudeCodeWeb: true });
    await call("set_provider", { id: "openai", base_url: "https://api.openai.com/v1" });
    await call("set_provider", { id: "gemini", base_url: gemini });

    const openai = await call("set_model", { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images" });
    expect((openai.structuredContent as Record<string, unknown>).credential_form).toEqual({ host: "api.openai.com" });
    const google = await call("set_model", { alias: "nano-banana", provider: "gemini", model_id: "gemini-3.1-flash-image", protocol: "gemini" });
    expect((google.structuredContent as Record<string, unknown>).credential_form).toEqual({ host: "generativelanguage.googleapis.com", header_name: "x-goog-api-key" });

    for (const later of [
      await call("set_model", { alias: "gpt-image-hd", provider: "openai", model_id: "gpt-image-2", protocol: "openai-images" }),
      await call("set_model", { alias: "gpt-image", model_id: "gpt-image-1.5" }),
    ]) {
      expect(later.isError).toBeFalsy();
      expect(later.structuredContent).not.toHaveProperty("credential_form");
    }
  });

  test("open_settings opens no browser, and points the Agent at the configuration tools and the platform's credential form", async () => {
    harness = await startHarness({ claudeCodeWeb: true });
    const result = await call("open_settings", {});
    expect(harness.openedUrls).toEqual([]);
    expect(textOf(result)).toContain("set_provider");
    expect(textOf(result)).toContain("request_credential");
    expect(harness.client.getInstructions()).toContain("Claude Code on the web");
    expect(harness.client.getInstructions()).toContain("request_credential");
  });

  test("every change returns a setup script that sets the same configuration up on a fresh machine, through the CLI", async () => {
    const longNotes = "写实，便宜，但中文字写不好；'引号' 也要保留。".repeat(12).slice(0, 300);
    harness = await startHarness({ claudeCodeWeb: true });
    await call("set_provider", { id: "openai", base_url: "https://api.openai.com/v1" });
    await call("set_provider", { id: "together", base_url: "https://api.together.ai" });
    await call("set_model", { alias: "gpt-image", provider: "openai", model_id: "gpt-image-1", protocol: "openai-images", default: true });
    await call("set_model", { alias: "wan", provider: "together", model_id: "Wan-AI/wan2.7-t2v", protocol: "together", modality: "video", default: true });
    await call("update_model_notes", { model: "gpt-image", notes: longNotes });
    const last = await call("update_standing_options", { model: "wan", standing_options: { negative_prompt: "blur, " + "x".repeat(250), generate_audio: true } });

    const script = (last.structuredContent as { setup_script: string }).setup_script;
    for (const line of script.split("\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(200);

    const fresh = await startHarness();
    try {
      await runSetupScript(script, fresh.dirs.home);
      const withoutHistory = (config: Record<string, unknown>) => ({
        ...config,
        models: (config.models as Array<Record<string, unknown>>).map(({ notesHistory, standingOptionsHistory, ...model }) => model),
      });
      expect(withoutHistory(await storedConfig(fresh))).toEqual(withoutHistory(await storedConfig(harness)));
      // Run again, as in the next session's setup: nothing changes.
      const once = await storedConfig(fresh);
      await runSetupScript(script, fresh.dirs.home);
      expect(await storedConfig(fresh)).toEqual(once);
    } finally {
      await fresh.close();
    }
  });

  test("on the User's own machine, the configuration tools return no setup script", async () => {
    harness = await startHarness();
    const result = await call("set_provider", { id: "openai", base_url: "https://api.openai.com/v1" });
    expect(result.structuredContent).not.toHaveProperty("setup_script");
  });
});

/** Runs a setup script as Claude Code would, in bash, with `npx -y litevision@latest` standing for this checkout's CLI. */
async function runSetupScript(script: string, home: string): Promise<void> {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const shim = `npx() { shift 2; bun ${JSON.stringify(cli)} "$@"; }\nset -e\n`;
  const child = Bun.spawn(["bash", "-c", shim + script], { env: { ...process.env, LITEVISION_HOME: home, CLAUDE_CODE_REMOTE: "" }, stderr: "pipe", stdout: "pipe" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`The setup script failed: ${await new Response(child.stderr).text()}${await new Response(child.stdout).text()}`);
}
