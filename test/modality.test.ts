import { afterEach, describe, expect, test } from "bun:test";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { mp4Of, readHistory, recorded, textOf } from "./helpers.ts";

/** A Model's Modality picks its tool; video Jobs are checked and collected like image Jobs (ADR 0005). */

const openai = "https://api.openai.com/v1";
const apimodels = "https://api.apimodels.app/v1";
const taskId = "cmxrbo3nz0bjvoc0111c0jwkx";
const taskUrl = `GET ${apimodels}/video/generations?task_id=${taskId}`;
const fileUrl = `GET https://r2.apimodels.app/videos/${taskId}.mp4`;

const mp4 = (width = 1920, height = 1080, seconds = 5): Route => () =>
  new Response(mp4Of(width, height, seconds), { headers: { "content-type": "video/mp4" } });

const providers = [
  { id: "openai", baseUrl: openai },
  { id: "apimodels", baseUrl: apimodels },
];
const gpt = { alias: "gpt", provider: "openai", modelId: "gpt-image-2", protocol: "openai-images" };
const h3 = { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video" };

/** OpenAI's `gpt` as the default image Model and APIMODELS' `h3` as the default video Model. */
function setup(routes: HarnessOptions["routes"] = {}, config: Record<string, unknown> = { models: [gpt, h3], defaultImageModel: "gpt", defaultVideoModel: "h3" }): HarnessOptions {
  return {
    config: { providers, ...config },
    credentials: { openai: { apiKey: "sk-test-0000secret0000" }, apimodels: { apiKey: "sk-apimodels-0000secret0000" } },
    routes: {
      [`POST ${openai}/images/generations`]: recorded("openai/generations.json"),
      [`POST ${apimodels}/video/generations`]: recorded("apimodels/video-submitted.json"),
      [taskUrl]: recorded("apimodels/video-completed.json"),
      [fileUrl]: mp4(),
      ...routes,
    },
    now: () => new Date(2026, 10, 4, 9, 0, 0),
    pollIntervalMs: 1,
  };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const call = (name: string, args: Record<string, unknown>) => harness!.client.callTool({ name, arguments: args });
const generate = (args: Record<string, unknown> = {}) => call("generate_image", { prompt: "a red fox", ...args });
const video = (args: Record<string, unknown> = {}) => call("generate_video", { prompt: "a fox runs through snow", ...args });

function ok(result: Awaited<ReturnType<typeof call>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

describe("Modality", () => {
  test("generate_image refuses a video Model and generate_video an image Model, each naming the other tool", async () => {
    harness = await startHarness(setup());
    const image = await generate({ model: "h3" });
    expect(image.isError).toBe(true);
    expect(textOf(image)).toContain("generate_video");
    const clip = await video({ model: "gpt" });
    expect(clip.isError).toBe(true);
    expect(textOf(clip)).toContain("generate_image");
    expect(harness.requests).toHaveLength(0);
  });

  test("list_models gives each Model's Modality, Parameter Guide summary and both defaults", async () => {
    harness = await startHarness(setup());
    const listed = ok(await call("list_models", {}));
    expect(listed.default_model).toBe("gpt");
    expect(listed.default_video_model).toBe("h3");
    const clip = listed.models.find((model: { alias: string }) => model.alias === "h3");
    expect(clip).toMatchObject({ modality: "video" });
    expect(clip.parameters).toContain("duration, resolution, aspect_ratio");
    expect(clip).not.toHaveProperty("video_capabilities");
  });

  test("a default video Model that makes images sends the User to the settings page", async () => {
    harness = await startHarness(setup({}, { models: [gpt, h3], defaultVideoModel: "gpt" }));
    const text = textOf(await video());
    expect(text).toContain("open_settings");
    expect(text).toContain("h3");
  });

  test("with no video Model configured, generate_video sends the User to the settings page", async () => {
    harness = await startHarness(setup({}, { models: [gpt] }));
    const result = await video();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("no video Model configured");
    expect(textOf(result)).toContain("open_settings");

    const named = await video({ model: "nope" });
    expect(textOf(named)).toContain("no video Model configured");
    expect(textOf(named)).not.toContain("gpt");
  });
});

describe("a video Job", () => {
  test("with wait: false returns running at once, and get_job collects it", async () => {
    let done = false;
    const status: Route = (request) => recorded(done ? "apimodels/video-completed.json" : "apimodels/video-processing.json")(request);
    harness = await startHarness({ ...setup({ [taskUrl]: status }), waitLimitMs: 60_000 });
    const started = ok(await video({ wait: false }));
    expect(started).toMatchObject({ status: "running" });
    expect(started).not.toHaveProperty("files");

    done = true;
    const finished = ok(await call("get_job", { job_id: started.job_id }));
    expect(finished).toMatchObject({ status: "completed", observed: [{ width: 1920, height: 1080, seconds: 5 }] });
    expect(finished.files[0]).toEndWith(".mp4");
  });

  test("shorter than requested is reported as a mismatch, and only its length option is Ignored", async () => {
    harness = await startHarness(setup({ [fileUrl]: mp4(1920, 1080, 2) }));
    const output = ok(await video({ provider_options: { duration: 5, aspect_ratio: "16:9" } }));
    expect(output.mismatch).toBe("asked for 5 s, got 2 s");
    const statuses = ok(await call("list_models", { model: "h3" })).models[0].option_statuses;
    expect(statuses.ignored).toMatchObject([{ options: { duration: 5 }, reason: "asked for 5 s, got 2 s" }]);
    expect(statuses.honoured).toMatchObject([{ options: { aspect_ratio: "16:9" } }]);
  });

  test("that fails says why, with the docs link, in generate_video and again in get_job", async () => {
    harness = await startHarness(setup({ [taskUrl]: recorded("apimodels/task-failed.json") }));
    const result = await video();
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("failed to download 1 image(s)");
    expect(text).toContain("https://apimodels.app/docs/");
    expect((await readHistory(harness))[0]).toMatchObject({ modality: "video", outcome: "failed", error: { kind: "other" } });

    // A video often outlasts generate_video's wait, so its failure may first reach the Agent through get_job.
    const jobId = /Job (\S+) failed/.exec(text)![1];
    const again = textOf(await call("get_job", { job_id: jobId }));
    expect(again).toContain("failed to download 1 image(s)");
    expect(again).toContain("https://apimodels.app/docs/");
    expect(again).toContain("Option Statuses of the options sent: none recorded yet.");
  });
});
