import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAlive } from "../src/processes.ts";
import { installFakeCodex, type FakeCodex, type FakeCodexSettings } from "./fake-codex.ts";
import { startHarness, type Harness, type HarnessOptions } from "./harness.ts";
import { startSettingsHarness, type SettingsHarness } from "./settings-harness.ts";

let harness: Harness | undefined;
let settings: SettingsHarness | undefined;
let codex: FakeCodex | undefined;
afterEach(async () => {
  await harness?.close();
  await settings?.close();
  await codex?.remove();
  harness = settings = codex = undefined;
});

const codexModel = { alias: "codex", provider: "codex", modelId: "image_gen", protocol: "codex", modality: "image" };
const config = { providers: [{ id: "codex" }], models: [codexModel], defaultImageModel: "codex" };

async function start(fake: FakeCodexSettings = {}, options: HarnessOptions = {}): Promise<{ h: Harness; codex: FakeCodex }> {
  codex = await installFakeCodex(fake);
  harness = await startHarness({ config, pollIntervalMs: 5, ...options });
  return { h: harness, codex };
}

const generate = (h: Harness, args: Record<string, unknown> = {}) => h.client.callTool({ name: "generate_image", arguments: { prompt: "a fox", ...args } }) as Promise<any>;
const textOf = (result: any): string => result.content[0].text;
/** The image tool's arguments Codex's model was asked to pass on, per turn. */
const relayed = async (fake: FakeCodex) => (await fake.sent("turn/start")).map(({ params }) => JSON.parse(params.input[0].text));

describe("generate_image with the codex Protocol", () => {
  test("generates through the User's Codex, with no Credential, base URL or request of its own", async () => {
    const { h, codex } = await start();
    const result = await generate(h, { prompt: '一只橘猫，窗上写着“慢慢来”\nwith "quotes"' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.files).toHaveLength(1);
    expect((await readFile(result.structuredContent.files[0])).subarray(1, 4).toString()).toBe("PNG");
    expect(await relayed(codex)).toEqual([{ prompt: '一只橘猫，窗上写着“慢慢来”\nwith "quotes"' }]);
    expect(h.requests).toHaveLength(0);
  });

  test("gives Codex nothing to work with but the image tool, and leaves no session behind", async () => {
    const { h, codex } = await start({ mcpServers: ["litevision", "my.server"] });
    await generate(h);
    const [thread] = await codex.sent("thread/start");
    expect(thread!.params).toMatchObject({ ephemeral: true, sandbox: "read-only", approvalPolicy: "never", modelProvider: "openai" });
    expect(thread!.params.config.mcp_servers).toEqual({ litevision: { enabled: false }, "my.server": { enabled: false } });
    expect(thread!.params.config.features).toMatchObject({ shell_tool: false, plugins: false, hooks: false });
  });

  test("relays through Codex's small model at low effort, or its default where it has none", async () => {
    const { h, codex } = await start();
    await generate(h);
    await codex.set({ models: [{ id: "gpt-7-nova" }, { id: "gpt-7-astra", isDefault: true, efforts: ["high"] }] });
    await generate(h);
    expect((await codex.sent("thread/start")).map(({ params }) => params.model)).toEqual(["gpt-6-luna", "gpt-7-astra"]);
    expect((await codex.sent("turn/start")).map(({ params }) => params.effort)).toEqual(["low", undefined]);
  });

  test("sends References by path, and provider_options as they are", async () => {
    const { h, codex } = await start();
    const source = (await generate(h)).structuredContent.files[0];
    const result = await generate(h, { references: [source], provider_options: { transparent_background: true } });
    expect(result.isError).toBeFalsy();
    expect((await relayed(codex))[1]).toEqual({ prompt: "a fox", transparent_background: true, referenced_image_paths: [source] });
  });

  test("refuses provider_options that set what litevision fills", async () => {
    const { h, codex } = await start();
    const result = await generate(h, { provider_options: { referenced_image_paths: ["/etc/hosts"] } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`referenced_image_paths`");
    expect(await codex.sent("initialize")).toHaveLength(0);
  });

  test("makes `n` images as that many turns of one Codex, and says why when some are missing", async () => {
    const { h, codex } = await start({ turns: [{}, { says: "The request was blocked by the safety system." }, {}] });
    const { structuredContent } = await generate(h, { n: 3 });
    expect(structuredContent.files).toHaveLength(2);
    expect(structuredContent.shortfall).toContain("blocked by the safety system");
    expect(await codex.sent("initialize")).toHaveLength(1);
  });

  test("ends each turn once its image is there, stops Codex, and removes Codex's own copy", async () => {
    const { h, codex } = await start();
    await generate(h);
    const [interrupt] = await codex.sent("turn/interrupt");
    expect(interrupt!.params).toEqual({ threadId: expect.any(String), turnId: "turn-1" });
    await Bun.sleep(100);
    expect(isAlive(interrupt!.pid)).toBe(false);
    expect(await readdir(codex.images)).toEqual([]);
  });

  test("says so when Codex's model changed the prompt", async () => {
    const { h } = await start({ turns: [{ revisedPrompt: "a red fox in snow" }] });
    const { structuredContent } = await generate(h);
    expect(structuredContent.mismatch).toContain("a red fox in snow");
  });
});

describe("a codex Job that fails", () => {
  const failure = async (fake: FakeCodexSettings, args: Record<string, unknown> = {}) => {
    const { h } = await start(fake);
    const result = await generate(h, args);
    expect(result.isError).toBe(true);
    return textOf(result);
  };

  test("asks the User to sign in to Codex, never for a Credential", async () => {
    const text = await failure({ account: null });
    expect(text).toContain("codex login");
    expect(text).not.toContain("open_settings");
  });

  test("says when the plan's limit resets", async () => {
    const text = await failure({ turns: [{ usageLimit: 1798310988 }] });
    expect(text).toContain("limit");
    expect(text).toContain("2026-12-26T18:49:48.000Z");
  });

  test("reads the limit from a failed turn too", async () => {
    const text = await failure({ turns: [{ error: { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" } }] });
    expect(text).toContain("You've hit your usage limit.");
    expect(text).toContain("another Model");
  });

  test("asks for an update when Codex is too old for its models", async () => {
    const text = await failure({
      version: "0.137.0",
      turns: [{ error: { message: '{"type":"error","status":400,"error":{"message":"The \'gpt-5.6-luna\' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."}}' } }],
    });
    expect(text).toContain("0.137.0");
    expect(text).toContain("npm install -g @openai/codex@latest");
  });

  test("names the option Codex's tool does not take, and records it as Rejected", async () => {
    const said = "Script error: unknown field `size`, expected one of `prompt`, `gif`, `transparent_background` at line 1 column 40";
    const text = await failure({ turns: [{ says: said }] }, { provider_options: { size: "1024x1024", transparent_background: false } });
    expect(text).toContain("unknown field `size`");
    const { structuredContent } = (await harness!.client.callTool({ name: "list_models", arguments: { model: "codex" } })) as any;
    expect(structuredContent.models[0].option_statuses.rejected.map((status: any) => status.options)).toEqual([{ size: "1024x1024" }]);
  });

  test("passes on a refusal in Codex's words", async () => {
    const text = await failure({ turns: [{ says: "This image violates our content policy." }] });
    expect(text).toContain("content grounds");
    expect(text).toContain("violates our content policy");
  });

  test("says how to install Codex when it is not there", async () => {
    const { h, codex } = await start();
    process.env.LITEVISION_CODEX = join(codex.images, "missing");
    const text = textOf(await generate(h));
    expect(text).toContain("npm install -g @openai/codex");
    expect(text).toContain("codex login");
  });
});

test("cancel_job stops Codex", async () => {
  const { h, codex } = await start({ turns: [{ hangs: true }] });
  const { structuredContent } = await generate(h, { wait: false });
  while ((await codex.sent("turn/start")).length === 0) await Bun.sleep(10);
  const cancelled = (await h.client.callTool({ name: "cancel_job", arguments: { job_id: structuredContent.job_id } })) as any;
  expect(cancelled.structuredContent).toMatchObject({ status: "cancelled", message: "The Job was cancelled." });
  const { pid } = (await codex.sent("turn/start"))[0]!;
  for (let tries = 0; isAlive(pid) && tries < 50; tries++) await Bun.sleep(20);
  expect(isAlive(pid)).toBe(false);
});

describe("setting up the codex Provider", () => {
  test("set_provider and set_model take it without a base URL", async () => {
    const { h } = await start({}, { config: {} });
    const provider = (await h.client.callTool({ name: "set_provider", arguments: { id: "codex" } })) as any;
    expect(provider.structuredContent).toEqual({ provider: "codex" });
    const model = (await h.client.callTool({ name: "set_model", arguments: { alias: "gpt", provider: "codex", model_id: "image_gen", protocol: "codex", default: true } })) as any;
    expect(model.isError).toBeFalsy();
    expect((await generate(h)).isError).toBeFalsy();
  });

  test("any other Provider still needs a base URL", async () => {
    const { h } = await start({}, { config: {} });
    const result = (await h.client.callTool({ name: "set_provider", arguments: { id: "relay" } })) as any;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("base URL");
  });

  test("only the codex Protocol works on it, and that Protocol only there", async () => {
    const { h } = await start({}, { config: { providers: [{ id: "codex" }, { id: "openai", baseUrl: "https://api.openai.com/v1" }] } });
    for (const [provider, protocol] of [["codex", "openai-images"], ["openai", "codex"]]) {
      const result = (await h.client.callTool({ name: "set_model", arguments: { alias: "m", provider, model_id: "image_gen", protocol } })) as any;
      expect(result.isError, `${protocol} on ${provider}`).toBe(true);
      expect(textOf(result)).toContain("Protocol `codex`");
    }
  });

  test("a codex Provider takes no base URL later, which would strand its Models", async () => {
    const { h } = await start();
    const result = (await h.client.callTool({ name: "set_provider", arguments: { id: "codex", base_url: "https://relay.example/v1" } })) as any;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("another name");
  });

  test("a relay the User already named codex keeps working as one", async () => {
    const relay = "https://codex-relay.example/v1";
    const { h } = await start({}, { config: { providers: [{ id: "codex", baseUrl: relay }] } });
    const result = (await h.client.callTool({ name: "set_model", arguments: { alias: "m", provider: "codex", model_id: "gpt-image-2", protocol: "openai-images" } })) as any;
    expect(result.isError).toBeFalsy();
  });

  test("list_models gives its Parameter Guide", async () => {
    const { h } = await start();
    const text = textOf(await h.client.callTool({ name: "list_models", arguments: { model: "codex" } }));
    expect(text).toContain("transparent_background");
    expect(text).toContain("aspect ratio");
  });
});

describe("the codex Provider on the settings page", () => {
  const open = async (fake: FakeCodexSettings = {}) => {
    codex = await installFakeCodex(fake);
    settings = await startSettingsHarness({ config });
    return settings;
  };
  const testConnection = async (page: SettingsHarness) => (await page.send("POST", "/api/providers/codex/test-connection", { body: { protocol: "codex" } })).json();

  test("is added without a base URL or API key, and listed as such", async () => {
    settings = await startSettingsHarness({ config: {} });
    const added = await settings.send("POST", "/api/providers", { body: { id: "codex" } });
    expect(added.status).toBe(201);
    expect(added.json()).toEqual({ provider: { id: "codex", baseUrl: "", credential: null, codex: true } });
    expect((await settings.readConfig()).providers).toEqual([{ id: "codex" }]);
    expect((await settings.send("POST", "/api/providers", { body: { id: "relay" } })).status).toBe(400);
  });

  test("its connection test says which plan Codex is signed in to and how much is used, never who", async () => {
    const outcome = await testConnection(await open());
    expect(outcome.result).toBe("success");
    expect(outcome.message).toContain("ChatGPT Plus plan");
    expect(outcome.message).toContain("12% of the 5-hour limit");
    expect(outcome.message).toContain("3% of the 7-day limit");
    expect(outcome.message).not.toContain("user@example.com");
  });

  test("its connection test warns that an API key is billed per image", async () => {
    const outcome = await testConnection(await open({ account: { type: "apiKey" } }));
    expect(outcome).toMatchObject({ result: "success", message: expect.stringContaining("billed") });
  });

  test("its connection test says how to sign in", async () => {
    expect(await testConnection(await open({ account: null }))).toMatchObject({ result: "failure", message: expect.stringContaining("codex login") });
  });

  test("offers its one model id", async () => {
    const page = await open();
    expect((await page.send("POST", "/api/providers/codex/model-ids", { body: { protocol: "codex" } })).json()).toEqual({ result: "success", modelIds: ["image_gen"], modalities: { image_gen: "image" } });
  });
});
