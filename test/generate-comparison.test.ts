import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { mp4Of, readHistory, recorded, textOf, tinyPng } from "./helpers.ts";

/** Comparisons (ADR 0009): several Jobs started together for one request, sharing one Modality. */

const openai = "https://api.openai.com/v1";
const apimodels = "https://api.apimodels.app/v1";
const imagesUrl = `POST ${openai}/images/generations`;
const videoTaskId = "cmxrbo3nz0bjvoc0111c0jwkx";

/** OpenAI with two image Models and APIMODELS with two video Models; `gpt` and `h3` are the defaults. */
function setup(routes: HarnessOptions["routes"] = {}): HarnessOptions {
  return {
    config: {
      providers: [
        { id: "openai", baseUrl: openai },
        { id: "apimodels", baseUrl: apimodels },
      ],
      models: [
        { alias: "gpt", provider: "openai", modelId: "gpt-image-2", protocol: "openai-images" },
        { alias: "flare", provider: "openai", modelId: "gpt-image-2.5-flare", protocol: "openai-images" },
        { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video" },
        { alias: "seedance", provider: "apimodels", modelId: "seedance-2.5", protocol: "apimodels", modality: "video" },
      ],
      defaultImageModel: "gpt",
      defaultVideoModel: "h3",
    },
    credentials: { openai: { apiKey: "sk-test-0000secret0000" }, apimodels: { apiKey: "sk-apimodels-0000secret0000" } },
    routes: {
      [imagesUrl]: recorded("openai/generations.json"),
      [`POST ${apimodels}/video/generations`]: recorded("apimodels/video-submitted.json"),
      [`GET ${apimodels}/video/generations?task_id=${videoTaskId}`]: recorded("apimodels/video-completed.json"),
      [`GET https://r2.apimodels.app/videos/${videoTaskId}.mp4`]: () => new Response(mp4Of(1920, 1080, 5), { headers: { "content-type": "video/mp4" } }),
      ...routes,
    },
    now: () => new Date(2026, 10, 5, 9, 0, 0),
    pollIntervalMs: 1,
  };
}

/** Answers image requests per upstream model id; any model not listed gets the recorded image. */
function byModel(answers: Record<string, Route>): Route {
  return async (request) => {
    const { model } = (await request.clone().json()) as { model: string };
    return (answers[model] ?? recorded("openai/generations.json"))(request);
  };
}

/** A route that answers only once `release` is called. */
function held(answer: Route) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const route: Route = async (request) => {
    await released;
    return answer(request);
  };
  return { route, release };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const compare = (args: Record<string, unknown>) => harness!.client.callTool({ name: "generate_comparison", arguments: args });

function ok(result: Awaited<ReturnType<typeof compare>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

async function imageBodies(): Promise<Array<Record<string, any>>> {
  const requests = harness!.requests.filter((request) => `${request.method} ${request.url}` === imagesUrl);
  return Promise.all(requests.map(async (request) => (await request.clone().json()) as Record<string, any>));
}

describe("generate_comparison", () => {
  test("runs each variant as a Job and returns them under one Comparison id", async () => {
    harness = await startHarness(setup());
    const output = ok(
      await compare({
        variants: [
          { prompt: "a red fox, watercolour", model: "gpt", provider_options: { size: "1024x576" } },
          { prompt: "a red fox, photograph", model: "flare", n: 2, provider_options: { size: "1344x768" } },
        ],
      }),
    );

    expect(output.comparison_id).toMatch(/\S+/);
    expect(output.modality).toBe("image");
    expect(output.jobs).toHaveLength(2);
    const [first, second] = output.jobs;
    expect(first).toMatchObject({ status: "completed", model: "gpt" });
    expect(second).toMatchObject({ status: "completed", model: "flare" });
    for (const job of [first, second]) expect(job.unchecked).toEqual(["format"]);
    expect(first.job_id).not.toBe(second.job_id);
    expect(await readFile(first.files[0])).toEqual(tinyPng);

    const bodies = await imageBodies();
    expect(bodies.map((body) => [body.model, body.prompt, body.n]).sort()).toEqual([
      ["gpt-image-2", "a red fox, watercolour", 1],
      ["gpt-image-2.5-flare", "a red fox, photograph", 2],
    ]);
  });

  test("saves each variant's files under its own `name`, and records it on the variant's Job", async () => {
    harness = await startHarness(setup());
    const folder = join(harness.dirs.output, "2026-11-05");
    const named = ok(await compare({ variants: [{ prompt: "a red fox", name: "fox" }, { prompt: "a red fox", model: "flare", name: "fox" }] }));
    expect(named.jobs.map((job: { files: string[] }) => job.files).flat().sort()).toEqual([join(folder, "fox-2.png"), join(folder, "fox.png")]);
    const history = (await readHistory(harness)) as Array<{ parameters: { name?: string } }>;
    expect(history.filter((job) => job.parameters.name === "fox")).toHaveLength(2);
  });

  test("saves unnamed variants finishing together under distinct names", async () => {
    harness = await startHarness(setup());
    const folder = join(harness.dirs.output, "2026-11-05");
    const unnamed = ok(await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare" }, { prompt: "a fox" }] }));
    expect(unnamed.jobs.map((job: { files: string[] }) => job.files).flat().sort()).toEqual(
      ["090000-2.png", "090000-3.png", "090000.png"].map((file) => join(folder, file)),
    );
  });

  test("records the Comparison on each Job's history record", async () => {
    harness = await startHarness(setup());
    const output = ok(
      await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare" }], output_path: "assets" }),
    );

    const history = await readHistory(harness);
    expect(history).toHaveLength(2);
    for (const record of history) {
      expect(record).toMatchObject({ comparison: output.comparison_id, outcome: "completed" });
      expect((record.parameters as Record<string, unknown>).outputPath).toBe(join(harness.cwd, "assets"));
    }
  });

  test("a variant without model uses the default Model of the Comparison's Modality", async () => {
    harness = await startHarness(setup());
    const images = ok(await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a grey wolf" }] }));
    expect(images.jobs.map((job: { model: string }) => job.model)).toEqual(["gpt", "gpt"]);

    const videos = ok(
      await compare({ variants: [{ prompt: "a fox runs", model: "seedance", provider_options: { duration: 5 } }, { prompt: "a fox runs" }] }),
    );
    expect(videos.modality).toBe("video");
    expect(videos.jobs.map((job: { model: string }) => job.model)).toEqual(["seedance", "h3"]);
    expect(videos.jobs[0]).toMatchObject({ status: "completed" });
    expect(videos.jobs[0].unchecked).not.toContain("length");
  });

  test("with no variant naming a Model, `modality` picks the default video Model", async () => {
    harness = await startHarness(setup());
    const output = ok(await compare({ modality: "video", variants: [{ prompt: "a fox runs" }, { prompt: "a fox leaps" }] }));
    expect(output.jobs.map((job: { model: string }) => job.model)).toEqual(["h3", "h3"]);
  });

  test("rejects mixed Modalities without starting a Job", async () => {
    harness = await startHarness(setup());
    const result = await compare({ variants: [{ prompt: "a red fox", model: "gpt" }, { prompt: "a fox runs", model: "h3" }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("one Modality");
    expect(textOf(result)).toContain("h3");
    expect(harness.requests).toHaveLength(0);
  });

  test("rejects a Model of the other Modality than `modality` says", async () => {
    harness = await startHarness(setup());
    const result = await compare({ modality: "image", variants: [{ prompt: "a fox runs", model: "h3" }, { prompt: "a red fox" }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("one Modality");
    expect(harness.requests).toHaveLength(0);
  });

  test("rejects fewer than two or more than four variants without starting a Job", async () => {
    harness = await startHarness(setup());
    const one = await compare({ variants: [{ prompt: "a red fox" }] });
    expect(one.isError).toBe(true);
    expect(textOf(one)).toContain("variants");
    const five = await compare({ variants: Array.from({ length: 5 }, (_, index) => ({ prompt: `a red fox ${index}` })) });
    expect(five.isError).toBe(true);
    expect(textOf(five)).toContain("variants");
    expect(harness.requests).toHaveLength(0);
    expect(await Bun.file(join(harness.dirs.home, "jobs.jsonl")).exists()).toBe(false);
  });

  test("rejects a variant whose provider_options set a field litevision fills, without starting any Job", async () => {
    harness = await startHarness(setup());
    const result = await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare", provider_options: { prompt: "a wolf" } }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`prompt`");
    expect(harness.requests).toHaveLength(0);
  });

  test("rejects the removed `duration` parameter, and more than one video per variant", async () => {
    harness = await startHarness(setup());
    const duration = await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a grey wolf" }], duration: 5 });
    expect(duration.isError).toBe(true);
    expect(textOf(duration)).toContain("duration");
    const n = await compare({ variants: [{ prompt: "a fox runs", model: "h3", n: 2 }, { prompt: "a fox leaps" }] });
    expect(n.isError).toBe(true);
    expect(textOf(n)).toContain("one video");
    expect(harness.requests).toHaveLength(0);
  });

  test("one failed Job does not fail the others; the result says which failed and why", async () => {
    harness = await startHarness(
      setup({
        [imagesUrl]: byModel({ "gpt-image-2.5-flare": recorded("openai/invalid-value.json", 400) }),
      }),
    );
    const result = await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare" }] });
    const output = ok(result);

    const [good, bad] = output.jobs;
    expect(good).toMatchObject({ status: "completed", model: "gpt" });
    expect(good.files).toHaveLength(1);
    expect(bad).toMatchObject({ status: "failed", model: "flare" });
    expect(bad).not.toHaveProperty("files");
    expect(bad.job_id).toMatch(/\S+/);
    expect(bad.error).toContain("Invalid value");

    const history = await readHistory(harness);
    expect(history.find((record) => record.id === bad.job_id)).toMatchObject({ outcome: "failed", comparison: output.comparison_id });
  });

  test("starts its Jobs in parallel", async () => {
    const first = held(recorded("openai/generations.json"));
    const second = held(recorded("openai/generations.json"));
    harness = await startHarness(
      setup({
        [imagesUrl]: byModel({ "gpt-image-2": first.route, "gpt-image-2.5-flare": second.route }),
      }),
    );
    const pending = compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare" }] });

    // Neither Provider has answered, yet both have been asked.
    while (harness.requests.filter((request) => `${request.method} ${request.url}` === imagesUrl).length < 2) {
      await Bun.sleep(1);
    }
    first.release();
    second.release();
    const output = ok(await pending);
    expect(output.jobs.map((job: { status: string }) => job.status)).toEqual(["completed", "completed"]);
  });

  test("a slow Job is returned as running and get_job completes it", async () => {
    const slow = held(recorded("openai/generations.json"));
    harness = await startHarness({
      ...setup({ [imagesUrl]: byModel({ "gpt-image-2.5-flare": slow.route }) }),
      waitLimitMs: 40,
    });
    const result = await compare({ variants: [{ prompt: "a red fox" }, { prompt: "a red fox", model: "flare" }] });
    const output = ok(result);

    const [fast, running] = output.jobs;
    expect(fast).toMatchObject({ status: "completed", model: "gpt" });
    expect(running).toMatchObject({ status: "running", model: "flare" });
    expect(running).not.toHaveProperty("files");

    slow.release();
    const job = await harness.client.callTool({ name: "get_job", arguments: { job_id: running.job_id } });
    expect(job.isError, textOf(job)).toBeFalsy();
    const done = job.structuredContent as Record<string, any>;
    expect(done.status).toBe("completed");
    expect(await readFile(done.files[0])).toEqual(tinyPng);
  });
});
