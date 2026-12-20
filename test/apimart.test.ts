import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { readHistory, readHistoryLines, recorded, sequence, svgOfSize, textOf, tinyPng } from "./helpers.ts";

const apiKey = "sk-apimart-0000secret0000";
const base = "https://api.apimart.ai/v1";
const submitUrl = `POST ${base}/images/generations`;
const taskId = "task_01KPQ7J7DWB7QZ3WCEK3YVPBRA";
const taskUrl = (id = taskId) => `GET ${base}/tasks/${id}?language=en`;
const imageUrl = "https://upload.apimart.ai/f/image/9998236911693428-e8d7441f-image_task_01KPQ7J7DWB7QZ3WCEK3YVPBRA_0.png";
const uploadUrl = `POST ${base}/uploads/images`;
const schemaUrl = (modelId: string) => `GET ${base}/models/${modelId}/schema`;

const png: Route = () => new Response(tinyPng, { headers: { "content-type": "image/png" } });

/** A task-status route that says "processing" until `release` is called, then answers with `fixture`. */
function gate(fixture = "apimart/task-completed.json") {
  let open = false;
  const route: Route = (request) => recorded(open ? fixture : "apimart/task-processing.json")(request);
  return { route, release: () => (open = true) };
}

/** One APIMart Provider with one `apimart` Model, aliased `gpt2` and set as the default. */
function apimartSetup(routes: HarnessOptions["routes"] = {}, modelId = "gpt-image-2"): HarnessOptions {
  return {
    config: {
      providers: [{ id: "apimart", baseUrl: base }],
      models: [{ alias: "gpt2", provider: "apimart", modelId, protocol: "apimart" }],
      defaultImageModel: "gpt2",
    },
    credentials: { apimart: { apiKey } },
    routes: {
      [submitUrl]: recorded("apimart/submitted.json"),
      [taskUrl()]: sequence("apimart/task-pending.json", "apimart/task-processing.json", "apimart/task-completed.json"),
      [`GET ${imageUrl}`]: png,
      ...routes,
    },
    now: () => new Date(2026, 9, 30, 14, 5, 0),
    pollIntervalMs: 1,
  };
}

interface GenerateResult {
  job_id: string;
  status: "completed" | "running";
  model: string;
  files: string[];
  shortfall?: string;
}

const submits = (harness: Harness) => harness.requests.filter((request) => `${request.method} ${request.url}` === submitUrl);
const polls = (harness: Harness, id = taskId) => harness.requests.filter((request) => `${request.method} ${request.url}` === taskUrl(id));
const generate = (harness: Harness, args: Record<string, unknown> = {}) =>
  harness.client.callTool({ name: "generate_image", arguments: { prompt: "a red fox", ...args } });
const getJob = (harness: Harness, jobId: string) => harness.client.callTool({ name: "get_job", arguments: { job_id: jobId } });

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("apimart Protocol", () => {
  test("submits a task, polls it until it completes, and saves the image straight away", async () => {
    harness = await startHarness(apimartSetup());
    const result = await generate(harness);

    expect(result.isError).toBeFalsy();
    const output = result.structuredContent as unknown as GenerateResult;
    expect(output.status).toBe("completed");
    expect(output.files).toHaveLength(1);
    expect(output.files[0]!.startsWith(join(harness.dirs.output, "2026-10-30"))).toBe(true);
    expect(await readFile(output.files[0]!)).toEqual(tinyPng);

    const [submit] = submits(harness);
    expect(submit!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(await submit!.json()).toEqual({ model: "gpt-image-2", prompt: "a red fox", n: 1 });
    expect(polls(harness)).toHaveLength(3);
    expect(polls(harness)[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
  });

  test("of a layered SVG and its PNG preview, saves the SVG", async () => {
    harness = await startHarness(
      apimartSetup({
        [taskUrl()]: recorded("apimart/task-completed-svg.json"),
        "GET https://upload.apimart.ai/f/image/poster.svg": () => new Response(new Uint8Array(svgOfSize(1024, 1024))),
      }),
    );
    const output = (await generate(harness)).structuredContent as unknown as GenerateResult;
    expect(output.files).toHaveLength(1);
    expect(output.files[0]).toEndWith(".svg");
  });

  test("of a Nano Banana 3 layered SVG, which names no svg_url, saves the SVG and not its PNG preview, also after a restart", async () => {
    harness = await startHarness(
      apimartSetup(
        {
          [taskUrl()]: recorded("apimart/task-completed-svg-banana-3.json"),
          "GET https://getapib.org/image/boat_2.svg": () => new Response(new Uint8Array(svgOfSize(900, 1200))),
          "GET https://getapib.org/image/boat_3.png": png,
        },
        "gemini-nano-banana-3",
      ),
    );
    const output = (await generate(harness, { provider_options: { task: "svg", size: "3:4" } })).structuredContent as unknown as GenerateResult;
    expect(output.files).toHaveLength(1);
    expect(output.files[0]).toEndWith(".svg");
    expect(harness.requests.some((request) => request.url.endsWith("boat_3.png"))).toBe(false);
    expect((await readHistoryLines(harness))[1]).toMatchObject({ resume: { taskIds: [taskId], svg: true } });
  });

  test("records the task id as soon as it is submitted, then the outcome and the cost", async () => {
    harness = await startHarness(apimartSetup());
    const output = (await generate(harness)).structuredContent as unknown as GenerateResult;

    const lines = await readHistoryLines(harness);
    expect(lines.map((line) => line.outcome)).toEqual(["running", "running", "completed"]);
    expect(lines[1]).toMatchObject({ id: output.job_id, outcome: "running", resume: { taskIds: [taskId] } });
    expect(lines[2]).toMatchObject({ id: output.job_id, outcome: "completed", files: output.files, cost: 0.15 });
    expect(JSON.stringify(lines)).not.toContain(apiKey);
  });

  test("uploads each reference image through APIMart's own upload endpoint and sends the returned links, never a data URI", async () => {
    let uploaded = 0;
    harness = await startHarness(
      apimartSetup({ [uploadUrl]: () => Response.json({ url: `https://upload.apimart.ai/f/ref-${++uploaded}.png`, filename: "ref.png" }) }),
    );
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    await writeFile(join(harness.cwd, "owl.png"), tinyPng);
    const result = await generate(harness, { references: ["fox.png", "owl.png"], provider_options: { size: "16:9" } });

    expect(result.isError).toBeFalsy();
    const uploads = harness.requests.filter((request) => `${request.method} ${request.url}` === uploadUrl);
    expect(uploads).toHaveLength(2);
    expect(uploads[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    const form = await uploads[0]!.formData();
    const file = form.get("file") as File;
    expect(file.name).toBe("fox.png");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(tinyPng);

    const body = (await submits(harness)[0]!.json()) as { image_urls: string[] };
    expect(body.image_urls).toEqual(["https://upload.apimart.ai/f/ref-1.png", "https://upload.apimart.ai/f/ref-2.png"]);
    expect(JSON.stringify(body)).not.toContain("data:");
    // Every request but the download of the result goes to the Provider's base URL, and nothing else carries the images.
    const sent = harness.requests.filter((request) => request.url !== imageUrl);
    for (const request of sent) expect(request.url.startsWith(`${base}/`)).toBe(true);
  });

  test("an upload answered by a gateway (503) is sent again", async () => {
    let attempts = 0;
    harness = await startHarness(
      apimartSetup({
        [uploadUrl]: () => (++attempts === 1 ? new Response("unavailable", { status: 503 }) : Response.json({ url: "https://upload.apimart.ai/f/ref.png" })),
      }),
    );
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    const result = await generate(harness, { references: ["fox.png"] });

    expect(result.isError).toBeFalsy();
    expect(attempts).toBe(2);
    expect(((await submits(harness)[0]!.json()) as { image_urls: string[] }).image_urls).toEqual(["https://upload.apimart.ai/f/ref.png"]);
  });

  test("a failed upload fails the Job, naming APIMart, before any generation request is sent", async () => {
    harness = await startHarness(apimartSetup({ [uploadUrl]: recorded("apimart/insufficient-balance.json", 402) }));
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    const result = await generate(harness, { references: ["fox.png"] });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimart"');
    expect(textOf(result)).toContain("reference image");
    expect(submits(harness)).toHaveLength(0);
  });

  test("passes provider_options through untouched", async () => {
    harness = await startHarness(apimartSetup());
    await generate(harness, { provider_options: { resolution: "2k", official_fallback: true } });
    expect(await submits(harness)[0]!.json()).toMatchObject({ resolution: "2k", official_fallback: true });
  });

  test("rejects provider_options that set a field litevision sets itself", async () => {
    harness = await startHarness(apimartSetup());
    const result = await generate(harness, { provider_options: { image_urls: ["https://example.com/fox.png"] } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`image_urls`");
    expect(submits(harness)).toHaveLength(0);
  });

  test("submits one task per image for a Model that makes one image per task", async () => {
    let submitted = 0;
    const secondTask = "task_01KPQ7J7DWB7QZ3WCEK3YVPBRB";
    const secondImage = imageUrl.replace("_0.png", "_1.png");
    harness = await startHarness(
      apimartSetup({
        [submitUrl]: () =>
          Response.json({ code: 200, data: [{ status: "submitted", task_id: submitted++ === 0 ? taskId : secondTask }] }),
        [taskUrl(secondTask)]: async (request) => {
          const body: any = await (await recorded("apimart/task-completed.json")(request)).json();
          body.data.id = secondTask;
          body.data.result.images[0].url = [secondImage];
          return Response.json(body);
        },
        [`GET ${secondImage}`]: png,
      }),
    );
    const result = await generate(harness, { n: 2 });

    const output = result.structuredContent as unknown as GenerateResult;
    expect(output.files).toHaveLength(2);
    expect(new Set(output.files).size).toBe(2);
    const bodies = await Promise.all(submits(harness).map((request) => request.json()));
    expect(bodies).toEqual([expect.objectContaining({ n: 1 }), expect.objectContaining({ n: 1 })]);
    expect((await readHistoryLines(harness))[1]).toMatchObject({ resume: { taskIds: [taskId, secondTask] } });
  });

  test("asks for several images in one task on a Model that makes several", async () => {
    const urls = [1, 2, 3].map((index) => imageUrl.replace("_0.png", `_${index}.png`));
    harness = await startHarness(
      apimartSetup(
        {
          [taskUrl()]: async (request) => {
            const body: any = await (await recorded("apimart/task-completed.json")(request)).json();
            body.data.result.images = [{ url: urls.slice(0, 2) }, { url: urls.slice(2) }];
            return Response.json(body);
          },
          ...Object.fromEntries(urls.map((url) => [`GET ${url}`, png])),
        },
        "gpt-image-1.5",
      ),
    );
    const result = await generate(harness, { n: 3 });

    expect((result.structuredContent as unknown as GenerateResult).files).toHaveLength(3);
    expect(submits(harness)).toHaveLength(1);
    expect(await submits(harness)[0]!.json()).toMatchObject({ model: "gpt-image-1.5", n: 3 });
  });

  test("keeps the images that arrived when one of several tasks fails", async () => {
    let submitted = 0;
    const secondTask = "task_01KPQ7J7DWB7QZ3WCEK3YVPBRB";
    harness = await startHarness(
      apimartSetup({
        [submitUrl]: () =>
          Response.json({ code: 200, data: [{ status: "submitted", task_id: submitted++ === 0 ? taskId : secondTask }] }),
        [taskUrl(secondTask)]: recorded("apimart/task-failed-moderation.json"),
      }),
    );
    const result = await generate(harness, { n: 2 });

    expect(result.isError).toBeFalsy();
    const output = result.structuredContent as unknown as GenerateResult;
    expect(output.files).toHaveLength(1);
    expect(output.shortfall).toContain("Got 1 of 2 images");
    expect(output.shortfall).toContain("content moderation");
  });

  test.each([
    ["failed on content grounds", "apimart/task-failed-moderation.json", "refusal", "content moderation"],
    ["cancelled", "apimart/task-cancelled.json", "other", "cancelled"],
  ])("maps a task that %s to a typed error", async (_, fixture, kind, wording) => {
    harness = await startHarness(apimartSetup({ [taskUrl()]: sequence("apimart/task-processing.json", fixture) }));
    const result = await generate(harness);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimart"');
    expect(textOf(result)).toContain(wording);
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", files: [], error: { kind } });
  });

  test.each([
    ["auth", "apimart/invalid-api-key.json", 401],
    ["balance", "apimart/insufficient-balance.json", 402],
    ["rate_limit", "apimart/rate-limit.json", 429],
  ])("maps a submission rejected as %s to that typed error", async (kind, fixture, status) => {
    harness = await startHarness(apimartSetup({ [submitUrl]: recorded(fixture, status) }));
    const result = await generate(harness);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "apimart"');
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind } });
    expect(polls(harness)).toHaveLength(0);
  });

  test("a submission rejected for naming a provider_options key is a rejected option, with what APIMart said and the docs link", async () => {
    harness = await startHarness(apimartSetup({ [submitUrl]: recorded("apimart/invalid-parameter.json", 400) }));
    const result = await generate(harness, { provider_options: { resolution: "8k" } });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('Provider "apimart" rejected an option');
    expect(text).toContain("resolution must be one of 1k, 2k, 4k");
    expect(text).toContain("https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "rejected_option" } });
  });

  test("keeps polling through a brief outage of the task-status endpoint", async () => {
    let calls = 0;
    harness = await startHarness(
      apimartSetup({
        [taskUrl()]: (request) =>
          calls++ === 0
            ? Response.json({ error: { code: 502, message: "Bad gateway", type: "bad_gateway" } }, { status: 502 })
            : recorded("apimart/task-completed.json")(request),
      }),
    );
    const result = await generate(harness);
    expect(result.isError).toBeFalsy();
    expect(polls(harness)).toHaveLength(2);
  });

  test("a status check that could not reach APIMart is retried without submitting the task again", async () => {
    let calls = 0;
    const unreachableOnce: Route = (request) => {
      if (calls++ === 0) throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
      return recorded("apimart/task-completed.json")(request);
    };
    harness = await startHarness(apimartSetup({ [taskUrl()]: unreachableOnce }));
    const result = await generate(harness);

    expect(result.isError, textOf(result)).toBeFalsy();
    expect(submits(harness)).toHaveLength(1);
    expect(polls(harness)).toHaveLength(2);
    expect((await readHistoryLines(harness)).map((line) => line.outcome)).toEqual(["running", "running", "completed"]);
  });

  test("status checks that keep failing are retried twice, then the Job fails", async () => {
    const down: Route = () => Response.json({ error: { code: 503, message: "Service unavailable", type: "unavailable" } }, { status: 503 });
    harness = await startHarness(apimartSetup({ [taskUrl()]: down }));
    const result = await generate(harness);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Service unavailable");
    expect(submits(harness)).toHaveLength(1);
    expect(polls(harness)).toHaveLength(3);
    expect((await readHistoryLines(harness)).map((line) => line.outcome)).toEqual(["running", "running", "failed"]);
  });
});

describe("`n` on APIMart (ADR 0010)", () => {
  test("goes into the count field of a model whose docs give one, in one task", async () => {
    harness = await startHarness(apimartSetup({}, "gpt-image-2.5-flare"));
    await generate(harness, { n: 2 });
    expect(submits(harness)).toHaveLength(1);
    expect(await submits(harness)[0]!.json()).toMatchObject({ n: 2 });
  });

  test("is split into one task per image for a model that makes one at a time", async () => {
    harness = await startHarness(apimartSetup({}, "gpt-image-2"));
    await generate(harness, { n: 2 });
    expect(submits(harness)).toHaveLength(2);
    expect(await submits(harness)[0]!.json()).toMatchObject({ n: 1 });
  });
});

describe("what list_models knows about an APIMart Model", () => {
  test("the built-in Parameter Guide for a Model it covers, without asking APIMart for its generic schema", async () => {
    harness = await startHarness(apimartSetup({ [schemaUrl("gpt-image-2")]: recorded("apimart/schema-gpt-image-2.json") }));
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });

    const [model] = (result.structuredContent as { models: any[] }).models;
    expect(model.parameter_guide.family).toBe("GPT Image 2 on APIMart");
    expect(model).not.toHaveProperty("parameter_schema");
    expect(model.docs_url).toBe("https://docs.apimart.ai/en/api-reference/images/gpt-image-2/generation");
    expect(harness.requests).toHaveLength(0);
  });

  test("APIMart's own schema for a Model the Parameter Guide does not cover", async () => {
    harness = await startHarness(apimartSetup({ [schemaUrl("kling-v4-image")]: recorded("apimart/schema-kling-v4-image.json") }, "kling-v4-image"));
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });

    const [model] = (result.structuredContent as { models: any[] }).models;
    expect(model.parameter_schema.properties.resolution.enum).toContain("8K");
    expect(model).not.toHaveProperty("parameter_guide");
    const [schemaRequest] = harness.requests;
    expect(schemaRequest!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
  });

  test("a rejection get_job reports later carries APIMart's own schema for a Model with no Parameter Guide", async () => {
    harness = await startHarness(
      apimartSetup(
        { [schemaUrl("kling-v4-image")]: recorded("apimart/schema-kling-v4-image.json"), [submitUrl]: recorded("apimart/invalid-parameter.json", 400) },
        "kling-v4-image",
      ),
    );
    const failed = await generate(harness, { provider_options: { resolution: "16K" } });
    const jobId = /Job (\S+) failed/.exec(textOf(failed))![1]!;

    const again = textOf(await getJob(harness, jobId));
    expect(again).toContain("rejected an option");
    expect(again).toContain('Parameter schema from Provider "apimart"');
    expect(again).toContain("sequential_image_generation");
  });

  test("only the docs link for a Model with no Parameter Guide whose schema cannot be fetched", async () => {
    harness = await startHarness(apimartSetup({ [schemaUrl("kling-v4-image")]: recorded("apimart/invalid-api-key.json", 404) }, "kling-v4-image"));
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });

    const [model] = (result.structuredContent as { models: any[] }).models;
    expect(model).not.toHaveProperty("parameter_schema");
    expect(model).not.toHaveProperty("parameter_guide");
    expect(model.parameters).toContain("no Parameter Guide");
  });
});

describe("asynchronous Jobs", () => {
  const slow = (task: ReturnType<typeof gate>, routes: HarnessOptions["routes"] = {}): HarnessOptions => ({
    ...apimartSetup({ [taskUrl()]: task.route, ...routes }),
    waitLimitMs: 40,
  });

  test("past the wait limit, generate_image returns the Job id and get_job later returns the files", async () => {
    const task = gate();
    harness = await startHarness(slow(task));
    const result = await generate(harness);

    expect(result.isError).toBeFalsy();
    const output = result.structuredContent as unknown as GenerateResult;
    expect(output).toMatchObject({ status: "running", model: "gpt2" });
    expect(output).not.toHaveProperty("files");
    expect((await readHistory(harness))[0]).toMatchObject({ id: output.job_id, outcome: "running" });

    task.release();
    const job = await getJob(harness, output.job_id);
    expect(job.isError).toBeFalsy();
    const done = job.structuredContent as unknown as GenerateResult;
    expect(done).toMatchObject({ job_id: output.job_id, status: "completed", model: "gpt2" });
    expect(done.files).toHaveLength(1);
    expect(await readFile(done.files[0]!)).toEqual(tinyPng);

    // A completed Job is answered from the Job history.
    const again = await getJob(harness, output.job_id);
    expect(again.structuredContent).toMatchObject({ status: "completed", files: done.files });
  });

  test("get_job says a Job is still running when it is", async () => {
    harness = await startHarness(slow(gate()));
    const { job_id } = (await generate(harness)).structuredContent as unknown as GenerateResult;

    const job = await getJob(harness, job_id);
    expect(job.isError).toBeFalsy();
    expect(job.structuredContent).toEqual({ job_id, status: "running", model: "gpt2" });
  });

  test("get_job resumes polling from the Job history after the MCP server restarts", async () => {
    const task = gate();
    harness = await startHarness(slow(task));
    const { job_id } = (await generate(harness)).structuredContent as unknown as GenerateResult;

    await harness.restart();
    task.release();
    const job = await getJob(harness, job_id);

    expect(job.isError).toBeFalsy();
    const done = job.structuredContent as unknown as GenerateResult;
    expect(done.status).toBe("completed");
    expect(await readFile(done.files[0]!)).toEqual(tinyPng);
    expect(submits(harness)).toHaveLength(1);
    const lines = await readHistoryLines(harness);
    expect(lines.filter((line) => line.outcome === "completed")).toEqual([
      expect.objectContaining({ id: job_id, files: done.files, cost: 0.15, prompt: "a red fox" }),
    ]);
  });

  test("get_job still says why a Job has fewer images than asked for after the MCP server restarts", async () => {
    const task = gate();
    let submitted = 0;
    harness = await startHarness(
      slow(task, {
        [submitUrl]: (request) =>
          submitted++ === 0 ? recorded("apimart/submitted.json")(request) : recorded("apimart/insufficient-balance.json", 402)(request),
      }),
    );
    const { job_id } = (await generate(harness, { n: 2 })).structuredContent as unknown as GenerateResult;

    await harness.restart();
    task.release();
    const done = (await getJob(harness, job_id)).structuredContent as unknown as GenerateResult;

    expect(done.files).toHaveLength(1);
    expect(done.shortfall).toContain("1 of 2");
    expect(done.shortfall).toContain("Insufficient account balance");
  });

  test("get_job reports a Job that failed after the wait limit", async () => {
    const task = gate("apimart/task-failed-moderation.json");
    harness = await startHarness(slow(task));
    const { job_id } = (await generate(harness)).structuredContent as unknown as GenerateResult;

    task.release();
    const job = await getJob(harness, job_id);
    expect(job.isError).toBe(true);
    expect(textOf(job)).toContain(`Job ${job_id} failed`);
    expect(textOf(job)).toContain("content moderation");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "refusal" } });
  });

  test("get_job says when it knows no Job with that id", async () => {
    harness = await startHarness(apimartSetup());
    const job = await getJob(harness, "no-such-job");
    expect(job.isError).toBe(true);
    expect(textOf(job)).toContain('no Job "no-such-job"');
  });
});

describe("Midjourney on APIMart (#84)", () => {
  const mjSubmitUrl = `POST ${base}/midjourney/generations`;
  const mjTaskId = "task_01MAA3J3Z2TGHK66AVS0CJ8XA6";
  const gridImages = [0, 1, 2, 3].map(
    (index) => `https://getapib.org/image/${["9998202216820476-cfbb1970-e984-4e78-bb33-9b20a7d888b4", "9998202216819298-b00642e5-7dcc-4c68-ab5b-78e03ef9b950", "9998202216821619-bfcce24a-0b38-4a65-8e60-7326998a3918", "9998202216819097-35755c21-eea0-4ddc-9005-d9fc9996f0f5"][index]}-image_${mjTaskId}_${index}.png`,
  );
  const mjSubmits = (harness: Harness) => harness.requests.filter((request) => `${request.method} ${request.url}` === mjSubmitUrl);

  /** One APIMart Provider with the `midjourney` Model, answered with the live captures of a v8.2 Imagine. */
  const midjourneySetup = (routes: HarnessOptions["routes"] = {}): HarnessOptions =>
    apimartSetup(
      {
        [mjSubmitUrl]: recorded("apimart/midjourney-submitted.json"),
        [taskUrl(mjTaskId)]: sequence("apimart/midjourney-task-processing.json", "apimart/midjourney-task-completed.json"),
        ...Object.fromEntries(gridImages.map((url) => [`GET ${url}`, png])),
        ...routes,
      },
      "midjourney",
    );

  test("an Imagine goes to its own route and brings back the four images of the grid as four results", async () => {
    harness = await startHarness(midjourneySetup());
    const result = await generate(harness, { provider_options: { version: "8.2", speed: "fast", size: "1:1" } });

    expect(result.isError, textOf(result)).toBeFalsy();
    const output = result.structuredContent as unknown as GenerateResult;
    expect(output.files).toHaveLength(4);
    expect(output.shortfall).toBeUndefined();
    expect(submits(harness)).toHaveLength(0);
    expect(mjSubmits(harness)).toHaveLength(1);
    expect(mjSubmits(harness)[0]!.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(await mjSubmits(harness)[0]!.json()).toEqual({ prompt: "a red fox", version: "8.2", speed: "fast", size: "1:1" });
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "completed", cost: 0.05504 });
  });

  test.each([
    [1, 1],
    [4, 1],
    [5, 2],
  ])("`n` of %i submits as many Imagines as it takes to make that many images: %i", async (n, imagines) => {
    harness = await startHarness(midjourneySetup());
    const output = (await generate(harness, { n })).structuredContent as unknown as GenerateResult;

    expect(mjSubmits(harness)).toHaveLength(imagines);
    expect(await mjSubmits(harness)[0]!.json()).toEqual({ prompt: "a red fox" });
    expect(output.files).toHaveLength(imagines * 4);
    expect(output.shortfall).toBeUndefined();
  });

  test("a reference image is uploaded through APIMart and sent as a link in `image_urls`", async () => {
    harness = await startHarness(midjourneySetup({ [uploadUrl]: () => Response.json({ url: "https://upload.apimart.ai/f/ref.png" }) }));
    await writeFile(join(harness.cwd, "fox.png"), tinyPng);
    const result = await generate(harness, { references: ["fox.png"] });

    expect(result.isError, textOf(result)).toBeFalsy();
    expect(await mjSubmits(harness)[0]!.json()).toEqual({ prompt: "a red fox", image_urls: ["https://upload.apimart.ai/f/ref.png"] });
  });

  test("a task that fails on an invalid parameter is a rejected option, and the option it names is Rejected", async () => {
    harness = await startHarness(
      midjourneySetup({ [taskUrl(mjTaskId)]: recorded("apimart/midjourney-task-failed-niji8-quality.json") }),
    );
    const result = await generate(harness, { provider_options: { niji: true, version: "8", quality: "2" } });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('Provider "apimart" rejected an option');
    expect(text).toContain("--q / --quality is not supported by niji 8");
    expect(text).toContain("https://docs.apimart.ai/en/api-reference/images/midjourney/imagine");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "rejected_option" } });

    const listed = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });
    const [model] = (listed.structuredContent as { models: any[] }).models;
    expect(model.option_statuses.rejected).toEqual([expect.objectContaining({ options: { quality: "2" } })]);
  });

  test("a refunded task is not mistaken for a lack of balance: a banned prompt is still a refusal", async () => {
    harness = await startHarness(
      midjourneySetup({
        [taskUrl(mjTaskId)]: async (request) => {
          const body: any = await (await recorded("apimart/midjourney-task-failed-niji8-quality.json")(request)).json();
          body.data.error = { code: "task_failed", type: "task_failed", message: "Banned prompt detected. Any deducted quota has been refunded automatically." };
          return Response.json(body);
        },
      }),
    );
    const result = await generate(harness);

    expect(result.isError).toBe(true);
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "refusal" } });
  });

  test("an interrupted Imagine is picked up after a restart without being submitted again", async () => {
    let done = false;
    const task: Route = (request) =>
      recorded(done ? "apimart/midjourney-task-completed.json" : "apimart/midjourney-task-processing.json")(request);
    harness = await startHarness({ ...midjourneySetup({ [taskUrl(mjTaskId)]: task }), waitLimitMs: 40 });
    const { job_id, status } = (await generate(harness)).structuredContent as unknown as GenerateResult;
    expect(status).toBe("running");

    await harness.restart();
    done = true;
    const job = await getJob(harness, job_id);

    expect(job.isError, textOf(job)).toBeFalsy();
    expect((job.structuredContent as unknown as GenerateResult).files).toHaveLength(4);
    expect(mjSubmits(harness)).toHaveLength(1);
  });

  test("list_models gives the Midjourney Parameter Guide, with the Imagine docs and the Niji 8 and v8.2 limits", async () => {
    harness = await startHarness(midjourneySetup({ [schemaUrl("midjourney")]: recorded("apimart/invalid-api-key.json", 404) }));
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });

    const [model] = (result.structuredContent as { models: any[] }).models;
    expect(model.docs_url).toBe("https://docs.apimart.ai/en/api-reference/images/midjourney/imagine");
    const guide = model.parameter_guide;
    expect(guide.family).toBe("Midjourney on APIMart");
    expect(guide.parameters.map((parameter: { name: string }) => parameter.name)).toEqual(
      expect.arrayContaining(["size", "version", "niji", "speed", "stylize", "chaos", "weird", "raw", "hd", "draft", "sref", "sw", "seed", "negative_prompt", "quality", "image_urls"]),
    );
    expect(guide.parameters.find((parameter: { name: string }) => parameter.name === "n").values).toContain("4 images per Imagine");
    const text = JSON.stringify(guide);
    expect(text).toContain("Niji 8");
    expect(text).toContain("raw: true");
  });

  test("a submission refused for a combination of fields is a rejected option", async () => {
    harness = await startHarness(midjourneySetup({ [mjSubmitUrl]: recorded("apimart/midjourney-hd-draft.json", 400) }));
    const result = await generate(harness, { provider_options: { hd: true, draft: true } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("hd and draft cannot be used together");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "rejected_option" } });
  });
});
