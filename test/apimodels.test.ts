import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { jpegOfSize, mp4Of, readHistoryLines, recorded, textOf, tinyPng } from "./helpers.ts";

const apiKey = "sk-apimodels-0000secret0000";
const base = "https://api.apimodels.app/v1";
const imagesUrl = `POST ${base}/images/generations`;
const taskId = "cmxrbkg4m0b9zoc01rzha9mj7";
const imageTaskUrl = (id = taskId) => `GET ${base}/images/generations?task_id=${id}`;
const imageUrl = `https://r2.apimodels.app/images/${taskId}.jpeg`;
const uploadUrl = `POST ${base}/files`;
const videosUrl = `POST ${base}/video/generations`;
const videoTaskId = "cmxrbo3nz0bjvoc0111c0jwkx";
const videoTaskUrl = (id = videoTaskId) => `GET ${base}/video/generations?task_id=${id}`;
const videoUrl = `https://r2.apimodels.app/videos/${videoTaskId}.mp4`;

const jpeg: Route = () => new Response(new Uint8Array(jpegOfSize(1254, 1254)), { headers: { "content-type": "image/jpeg" } });

/** Answers with each fixture in turn, then keeps answering with the last one. */
function sequence(...names: string[]): Route {
  let next = 0;
  return (request) => recorded(names[Math.min(next++, names.length - 1)]!)(request);
}

/** One APIMODELS Provider, configured as the preset makes it; `lite` is the default image Model. */
function apimodelsSetup(routes: HarnessOptions["routes"] = {}): HarnessOptions {
  return {
    config: {
      providers: [{ id: "apimodels", baseUrl: base }],
      models: [
        { alias: "lite", provider: "apimodels", modelId: "gpt-image-2-lite", protocol: "apimodels" },
        { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video" },
        { alias: "kling", provider: "apimodels", modelId: "kling-v3", protocol: "apimodels", modality: "video" },
        { alias: "grok", provider: "apimodels", modelId: "grok-imagine-video-1.5", protocol: "apimodels", modality: "video" },
        { alias: "hailuo", provider: "apimodels", modelId: "hailuo-h3", protocol: "apimodels", modality: "video" },
      ],
      defaultImageModel: "lite",
      defaultVideoModel: "h3",
    },
    credentials: { apimodels: { apiKey } },
    routes: {
      [imagesUrl]: recorded("apimodels/submitted.json"),
      [imageTaskUrl()]: sequence("apimodels/task-processing.json", "apimodels/task-completed.json"),
      [`GET ${imageUrl}`]: jpeg,
      [videosUrl]: recorded("apimodels/video-submitted.json"),
      [videoTaskUrl()]: sequence("apimodels/video-processing.json", "apimodels/video-completed.json"),
      [`GET ${videoUrl}`]: () => new Response(new Uint8Array(mp4Of(864, 480, 2)), { headers: { "content-type": "video/mp4" } }),
      ...routes,
    },
    now: () => new Date(2026, 11, 17, 10, 0, 0),
    pollIntervalMs: 1,
  };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const call = (name: string, args: Record<string, unknown>) => harness!.client.callTool({ name, arguments: args });
const video = (args: Record<string, unknown> = {}) => call("generate_video", { prompt: "the red square turns blue", ...args });
const generate = (args: Record<string, unknown> = {}) => call("generate_image", { prompt: "a small red apple", ...args });
const sentTo = (url: string) => harness!.requests.filter((request) => `${request.method} ${request.url}` === url);

function ok(result: Awaited<ReturnType<typeof call>>): Record<string, any> {
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

describe("generate_image with the apimodels Protocol", () => {
  test("submits an asynchronous task, polls it until it completes, saves the image and records the cost", async () => {
    harness = await startHarness(apimodelsSetup());
    const output = ok(await generate());

    expect(output.status).toBe("completed");
    expect(output.files).toHaveLength(1);
    expect(Buffer.from(await readFile(output.files[0]))).toEqual(Buffer.from(jpegOfSize(1254, 1254)));

    const [submit] = sentTo(imagesUrl);
    expect(submit!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(await submit!.json()).toEqual({ model: "gpt-image-2-lite", prompt: "a small red apple", async: true });
    expect(sentTo(imageTaskUrl())).toHaveLength(2);

    const lines = await readHistoryLines(harness);
    expect(lines[1]).toMatchObject({ outcome: "running", resume: { taskIds: [taskId] } });
    expect(lines.at(-1)).toMatchObject({ outcome: "completed", cost: 0.01 });
    expect(JSON.stringify(lines)).not.toContain("user0000000000000000000000");
  });

  test("uploads each reference image through APIMODELS' own /files and sends the returned links as image_urls", async () => {
    let uploaded = 0;
    harness = await startHarness(
      apimodelsSetup({
        [uploadUrl]: () => Response.json({ code: 200, msg: "success", data: { publicUrl: `https://r2.apimodels.app/uploads/u/ref-${++uploaded}.png` } }),
      }),
    );
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    await writeFile(join(harness.cwd, "owl.png"), tinyPng);
    ok(await generate({ references: ["fox.png", "owl.png"] }));

    const uploads = sentTo(uploadUrl);
    expect(uploads).toHaveLength(2);
    expect(uploads[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    const file = (await uploads[0]!.formData()).get("file") as File;
    expect(file.name).toBe("fox.png");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(tinyPng);

    const body = (await sentTo(imagesUrl)[0]!.json()) as Record<string, unknown>;
    expect(body.image_urls).toEqual(["https://r2.apimodels.app/uploads/u/ref-1.png", "https://r2.apimodels.app/uploads/u/ref-2.png"]);
    expect(JSON.stringify(body)).not.toContain("data:");
  });

  test("n images are n tasks submitted at least the merge window apart, and a task id APIMODELS merged anyway is submitted again", async () => {
    // APIMODELS answers an identical request within 5 seconds with the task it already has; tests scale its 6 s gap to 60 ms.
    const answers = [taskId, taskId, "task-b", "task-c"];
    const sentAt: number[] = [];
    const otherTask = (id: string): Route => async (request) => {
      const body: any = await (await recorded("apimodels/task-completed.json")(request)).json();
      body.data.taskId = id;
      body.data.resultUrls = [`https://r2.apimodels.app/images/${id}.jpeg`];
      return Response.json(body);
    };
    harness = await startHarness({
      ...apimodelsSetup({
        [imagesUrl]: () => {
          sentAt.push(performance.now());
          return Response.json({ code: 200, msg: "success", data: { taskId: answers[sentAt.length - 1], state: "pending" } });
        },
        [imageTaskUrl("task-b")]: otherTask("task-b"),
        [imageTaskUrl("task-c")]: otherTask("task-c"),
        "GET https://r2.apimodels.app/images/task-b.jpeg": jpeg,
        "GET https://r2.apimodels.app/images/task-c.jpeg": jpeg,
      }),
      waitScale: 0.01,
    });
    const output = ok(await generate({ n: 3 }));

    expect(output.files).toHaveLength(3);
    expect(output.shortfall).toBeUndefined();
    expect(sentAt).toHaveLength(4);
    for (let index = 1; index < sentAt.length; index++) expect(sentAt[index]! - sentAt[index - 1]!).toBeGreaterThanOrEqual(55);
    const bodies = await Promise.all(sentTo(imagesUrl).map((request) => request.json()));
    for (const body of bodies) expect(body).toEqual({ model: "gpt-image-2-lite", prompt: "a small red apple", async: true });
    expect((await readHistoryLines(harness))[1]).toMatchObject({ resume: { taskIds: [taskId, "task-b", "task-c"] } });
  });

  test.each([
    ["CONTENT_MODERATION", "refusal"],
    ["INSUFFICIENT_BALANCE", "balance"],
    ["INVALID_INPUT", "rejected_option"],
    ["UPSTREAM_FAILED", "other"],
    ["UPSTREAM_BUSY", "other"],
  ])("a task that failed with %s is a %s error with APIMODELS' message, and is not submitted again", async (failCode, kind) => {
    const failed: Route = async (request) => {
      const body: any = await (await recorded("apimodels/task-failed.json")(request)).json();
      body.data.failCode = failCode;
      return Response.json(body);
    };
    harness = await startHarness(apimodelsSetup({ [imageTaskUrl()]: failed }));
    const result = await generate();

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimodels"');
    expect(textOf(result)).toContain("failed to download 1 image(s)");
    expect(sentTo(imagesUrl)).toHaveLength(1);
    expect((await readHistoryLines(harness)).at(-1)).toMatchObject({ outcome: "failed", error: { kind } });
  });

  test.each([
    ["balance", "apimodels/insufficient-credits.json", 402, "Insufficient credits"],
    ["unsupported", "apimodels/retired-model.json", 410, "switch to gpt-image-2 or gpt-image-2.6-flare"],
  ])("a submission refused as %s is that typed error, with what APIMODELS said, and nothing is polled", async (kind, fixture, status, wording) => {
    harness = await startHarness(apimodelsSetup({ [imagesUrl]: recorded(fixture, status) }));
    const result = await generate();

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimodels"');
    expect(textOf(result)).toContain(wording);
    expect(sentTo(imageTaskUrl())).toHaveLength(0);
    expect((await readHistoryLines(harness)).at(-1)).toMatchObject({ outcome: "failed", error: { kind } });
  });

  test("get_job picks an image Job up from its task ids after the MCP server restarts, without submitting it again", async () => {
    let open = false;
    const gate: Route = (request) => recorded(open ? "apimodels/task-completed.json" : "apimodels/task-processing.json")(request);
    harness = await startHarness({ ...apimodelsSetup({ [imageTaskUrl()]: gate }), waitLimitMs: 40 });
    const started = ok(await generate());
    expect(started.status).toBe("running");

    await harness.restart();
    open = true;
    const done = ok(await call("get_job", { job_id: started.job_id }));
    expect(done.status).toBe("completed");
    expect(done.files).toHaveLength(1);
    expect(sentTo(imagesUrl)).toHaveLength(1);
  });

  test("an image Job resumed after a restart still says why it has fewer images than asked for", async () => {
    let submitted = 0;
    let open = false;
    const gate: Route = (request) => recorded(open ? "apimodels/task-completed.json" : "apimodels/task-processing.json")(request);
    harness = await startHarness({
      ...apimodelsSetup({
        [imagesUrl]: (request) => (submitted++ === 0 ? recorded("apimodels/submitted.json")(request) : recorded("apimodels/insufficient-credits.json", 402)(request)),
        [imageTaskUrl()]: gate,
      }),
      waitLimitMs: 40,
    });
    const started = ok(await generate({ n: 2 }));
    expect(started.status).toBe("running");

    await harness.restart();
    open = true;
    const done = ok(await call("get_job", { job_id: started.job_id }));
    expect(done.files).toHaveLength(1);
    expect(done.shortfall).toContain("1 of 2");
    expect(done.shortfall).toContain("Insufficient credits");
  });

  test("provider_options may not set async, which keeps every request a task", async () => {
    harness = await startHarness(apimodelsSetup());
    const result = await generate({ provider_options: { async: false, size: "1024x1024" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`async`");
    expect(sentTo(imagesUrl)).toHaveLength(0);
  });

  test("a failed upload fails the Job, naming APIMODELS, before any generation request is sent", async () => {
    harness = await startHarness(apimodelsSetup({ [uploadUrl]: recorded("apimodels/insufficient-credits.json", 402) }));
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    const result = await generate({ references: ["fox.png"] });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimodels"');
    expect(textOf(result)).toContain("reference image fox.png");
    expect(sentTo(imagesUrl)).toHaveLength(0);
  });
});

describe("generate_video with the apimodels Protocol", () => {
  /** Answers each upload with the next numbered link. */
  const uploads = (): Route => {
    let uploaded = 0;
    return () => Response.json({ code: 200, msg: "success", data: { publicUrl: `https://r2.apimodels.app/uploads/u/${++uploaded}.png` } });
  };

  test("uploads the first and last frames, sends their links, polls the video task and saves the MP4 with its cost", async () => {
    harness = await startHarness(apimodelsSetup({ [uploadUrl]: uploads() }));
    await writeFile(join(harness.cwd, "red.png"), tinyPng);
    await writeFile(join(harness.cwd, "blue.png"), tinyPng);
    const output = ok(await video({ first_frame: "red.png", last_frame: "blue.png", provider_options: { duration: 2, resolution: "480p" } }));

    expect(output.files[0]).toEndWith(".mp4");
    expect(sentTo(uploadUrl)).toHaveLength(2);
    expect(await sentTo(videosUrl)[0]!.json()).toEqual({
      model: "minimax-h3-lite",
      prompt: "the red square turns blue",
      first_frame_url: "https://r2.apimodels.app/uploads/u/1.png",
      last_frame_url: "https://r2.apimodels.app/uploads/u/2.png",
      duration: 2,
      resolution: "480p",
      async: true,
    });
    expect(sentTo(videoTaskUrl())).toHaveLength(2);
    const lines = await readHistoryLines(harness);
    expect(lines[1]).toMatchObject({ modality: "video", outcome: "running", resume: { taskId: videoTaskId } });
    expect(lines.at(-1)).toMatchObject({ outcome: "completed", cost: 0.02 });
  });

  test.each([
    ["kling", "kling-v3", "reference_image_urls"],
    ["h3", "minimax-h3-lite", "images"],
    ["hailuo", "hailuo-h3", "images"],
    ["grok", "grok-imagine-video-1.5", "images"],
  ])("sends a video's reference images as links, in the field its Parameter Guide names: %s (%s) in %s", async (model, modelId, field) => {
    harness = await startHarness(apimodelsSetup({ [uploadUrl]: uploads() }));
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    await writeFile(join(harness.cwd, "owl.png"), tinyPng);
    ok(await video({ model, references: ["fox.png", "owl.png"] }));

    expect(await sentTo(videosUrl)[0]!.json()).toEqual({
      model: modelId,
      prompt: "the red square turns blue",
      [field]: ["https://r2.apimodels.app/uploads/u/1.png", "https://r2.apimodels.app/uploads/u/2.png"],
      async: true,
    });
  });

  test("get_job picks a video Job up from its task id after the MCP server restarts", async () => {
    let open = false;
    const gate: Route = (request) => recorded(open ? "apimodels/video-completed.json" : "apimodels/video-processing.json")(request);
    harness = await startHarness({ ...apimodelsSetup({ [videoTaskUrl()]: gate }), waitLimitMs: 40 });
    const started = ok(await video());
    expect(started.status).toBe("running");

    await harness.restart();
    open = true;
    const done = ok(await call("get_job", { job_id: started.job_id }));
    expect(done.status).toBe("completed");
    expect(done.files[0]).toEndWith(".mp4");
    expect(sentTo(videosUrl)).toHaveLength(1);
  });

  test("too many references for the model is a 400 at submission, with what APIMODELS said", async () => {
    harness = await startHarness(apimodelsSetup({ [videosUrl]: recorded("apimodels/video-too-many-references.json", 400) }));
    const result = await video();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("multi-image reference-to-video is not supported");
    expect(sentTo(videoTaskUrl())).toHaveLength(0);
  });
});

describe("the docs link list_models and a rejection give for an APIMODELS Model", () => {
  const modelsUrl = `GET ${base}/models`;
  const docsOf = async (alias: string) => {
    const result = await call("list_models", { model: alias });
    return ok(result).models[0].docs_url as string;
  };
  const withModel = (model: Record<string, unknown>, routes: HarnessOptions["routes"] = {}): HarnessOptions => {
    const setup = apimodelsSetup({ [modelsUrl]: recorded("apimodels/models.json"), ...routes });
    const config = setup.config as { models: unknown[] };
    return { ...setup, config: { ...config, models: [...config.models, model] } };
  };

  test("a Model with no Parameter Guide gets its own docs page from APIMODELS' live model list, image or video", async () => {
    harness = await startHarness(withModel({ alias: "muse", provider: "apimodels", modelId: "muse-image", protocol: "apimodels" }));
    expect(await docsOf("muse")).toBe("https://apimodels.app/docs/muse-image");
    await harness.close();
    harness = await startHarness(withModel({ alias: "lipsync", provider: "apimodels", modelId: "ai-lipsync", protocol: "apimodels", modality: "video" }));
    expect(await docsOf("lipsync")).toBe("https://apimodels.app/docs/ai-lip-sync");
  });

  test("a video Job APIMODELS rejects names the Model's own docs page", async () => {
    harness = await startHarness(withModel({ alias: "unused", provider: "apimodels", modelId: "muse-image", protocol: "apimodels" }, { [videosUrl]: recorded("apimodels/video-too-many-references.json", 400) }));
    const result = await video();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("https://apimodels.app/docs/minimax-h3-lite");
  });

  test("a Model with a Parameter Guide keeps its guide's page, and an unreachable list falls back to the docs index", async () => {
    harness = await startHarness(withModel({ alias: "gpt2", provider: "apimodels", modelId: "gpt-image-2", protocol: "apimodels" }));
    expect(await docsOf("gpt2")).toBe("https://apimodels.app/docs/gpt-image-2");
    await harness.close();
    harness = await startHarness(apimodelsSetup({ [modelsUrl]: () => new Response("down", { status: 503 }) }));
    expect(await docsOf("kling")).toBe("https://apimodels.app/docs");
  });
});
