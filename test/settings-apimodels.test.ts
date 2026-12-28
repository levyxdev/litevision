import { afterEach, describe, expect, test } from "bun:test";
import { fixture } from "./recorded-http.ts";
import { startSettingsHarness, type SettingsHarness, type SettingsHarnessOptions } from "./settings-harness.ts";

const apiKey = "sk-apimodels-0000secret0000";
const balanceUrl = "GET https://api.apimodels.app/v1/balance";
const modelsUrl = "GET https://api.apimodels.app/v1/models";
const saved = {
  config: { providers: [{ id: "apimodels", baseUrl: "https://api.apimodels.app/v1" }], models: [] },
  credentials: { apimodels: { apiKey } },
};

let harness: SettingsHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(options: SettingsHarnessOptions): Promise<SettingsHarness> {
  harness = await startSettingsHarness(options);
  return harness;
}

describe("an APIMODELS Provider in the settings page", () => {
  test("test connection checks the Credential with the balance, since the model list needs none", async () => {
    const h = await start({ ...saved, routes: { [balanceUrl]: fixture("apimodels/balance.json") } });
    const response = await h.send("POST", "/api/providers/apimodels/test-connection", { body: { protocol: "apimodels" } });

    expect(response.json()).toEqual({ result: "success", message: expect.stringContaining('Provider "apimodels"') });
    expect(response.json().message).toContain("0.2 USD");
    expect(h.requests[0]!.url).toBe("https://api.apimodels.app/v1/balance");
    expect(h.requests[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
  });

  test("test connection reports a rejected Credential without revealing it", async () => {
    const h = await start({
      ...saved,
      routes: { [balanceUrl]: () => Response.json({ code: 401, msg: "Invalid or missing API key" }, { status: 401 }) },
    });
    const response = await h.send("POST", "/api/providers/apimodels/test-connection", { body: { protocol: "apimodels" } });

    expect(response.json().result).toBe("failure");
    expect(response.json().message).toContain("Invalid or missing API key");
    expect(response.text).not.toContain(apiKey);
  });

  test("lists the image, video and sound models, each with its Modality, and leaves out chat and speech", async () => {
    const h = await start({ ...saved, routes: { [modelsUrl]: fixture("apimodels/models.json") } });
    const response = await h.send("POST", "/api/providers/apimodels/model-ids", { body: { protocol: "apimodels" } });

    expect(response.json()).toMatchObject({
      result: "success",
      modelIds: ["ai-lipsync", "doubao-seedream-5-5", "eleven-sfx-v3", "gpt-image-2-lite", "grok-imagine-video-1.5-lite", "kling-video-to-audio", "minimax-h3-lite", "muse-image", "nano-banana-3"],
      // APIMODELS marks both sound models `audio`, as it does `eleven-dialogue`, which is speech and stays out.
      modalities: { "gpt-image-2-lite": "image", "minimax-h3-lite": "video", "ai-lipsync": "video", "eleven-sfx-v3": "sound", "kling-video-to-audio": "sound" },
    });
  });

  test("a video Model is added with its Modality and can be the default video Model, but not the default image Model", async () => {
    const h = await start(saved);
    const h3 = { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video" };
    expect((await h.send("POST", "/api/models", { body: h3 })).status).toBe(201);
    expect((await h.send("PUT", "/api/default-image-model", { body: { alias: "h3" } })).status).toBe(400);
    expect((await h.send("PUT", "/api/default-video-model", { body: { alias: "h3" } })).json()).toEqual({ defaultVideoModel: "h3" });
    expect((await h.send("GET", "/api/models")).json()).toMatchObject({
      models: [{ ...h3, default: true }],
      defaultImageModel: null,
      defaultVideoModel: "h3",
    });
  });
});
