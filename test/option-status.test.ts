import { afterEach, describe, expect, test } from "bun:test";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { jpegOfSize, pngOfSize, readHistory, recorded, textOf } from "./helpers.ts";

/**
 * Option Status (ADR 0011) and the result check that decides it, through a Venice Model sized in pixels: `width` and
 * `height` are one group, `aspect_ratio` another shape field, and `format` the file format.
 */

const base = "https://api.venice.ai/api/v1";
const generateUrl = `POST ${base}/image/generate`;

/** Answers `/image/generate` with one image of the given size. */
const imageOfSize = (width: number, height: number): Route => () => Response.json({ id: "x", images: [pngOfSize(width, height).toString("base64")] });

function setup(images: Route = recorded("venice/generate.json")): HarnessOptions {
  return {
    config: {
      providers: [{ id: "venice", baseUrl: base }],
      models: [{ alias: "sd35", provider: "venice", modelId: "venice-sd35", protocol: "venice" }],
      defaultImageModel: "sd35",
    },
    credentials: { venice: { apiKey: "venice-test-0000secret0000" } },
    routes: { [generateUrl]: images },
    now: () => new Date(2026, 10, 4, 9, 0, 0),
  };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const call = (name: string, args: Record<string, unknown>) => harness!.client.callTool({ name, arguments: args });
const generate = (args: Record<string, unknown> = {}) => call("generate_image", { prompt: "a red fox", ...args });

function ok(result: Awaited<ReturnType<typeof call>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

const statusesOf = async () => ok(await call("list_models", { model: "sd35" })).models[0].option_statuses;
const date = new Date(2026, 10, 4, 9, 0, 0).toISOString();

/** A Provider's answer to a width and height pair the model does not take. */
const sizeRejected = "Invalid width and height 1536x2048: width and height must be one of the supported sizes";
const rejectSize: Route = () => Response.json({ error: sizeRejected }, { status: 400 });

describe("a Provider's rejection", () => {
  test("carries the Model's docs link and the Option Statuses of the options sent", async () => {
    let reject = false;
    const images: Route = (request) => (reject ? Response.json({ error: "Something went wrong with steps" }, { status: 400 }) : recorded("venice/generate.json")(request));
    harness = await startHarness(setup(images));
    ok(await generate({ provider_options: { steps: 30 } }));
    reject = true;

    const result = await generate({ provider_options: { steps: 99 } });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("Something went wrong with steps");
    expect(text).toContain("https://docs.venice.ai/");
    expect(text).toContain('- Accepted (not rejected, effect unknown): {"steps":30}');
  });

  test("naming the option it rejects is a rejected option with the docs link, even when the name says safety", async () => {
    harness = await startHarness(setup(() => Response.json({ error: "safety_tolerance must be between 0 and 6" }, { status: 400 })));
    const text = textOf(await generate({ provider_options: { safety_tolerance: 9 } }));
    expect(text).toContain("rejected an option");
    expect(text).not.toContain("content grounds");
    expect((await readHistory(harness))[0]).toMatchObject({ error: { kind: "rejected_option" } });
    expect(text).toContain("https://docs.venice.ai/");
  });

  test("of a prompt on content grounds stays a refusal, whatever options the Job sent", async () => {
    harness = await startHarness(setup(() => Response.json({ error: "prompt was flagged by the safety filter" }, { status: 400 })));
    const text = textOf(await generate({ provider_options: { steps: 30 } }));
    expect(text).toContain("content grounds");
    expect(text).not.toContain("Docs for this Model's provider_options");
  });
});

describe("the result check", () => {
  test("an image whose shape differs from the request is reported, and the options the check read are Ignored", async () => {
    harness = await startHarness(setup(imageOfSize(1024, 1024)));
    const output = ok(await generate({ provider_options: { width: 1024, height: 576 } }));
    expect(output.mismatch).toBe("asked for 1024x576, got 1024x1024");

    const statuses = await statusesOf();
    expect(statuses.ignored).toMatchObject([{ options: { width: 1024, height: 576 }, reason: "asked for 1024x576, got 1024x1024" }]);
    expect(statuses.honoured).toBeUndefined();
  });

  test("a result is checked against the asked aspect ratio, within rounding to the Model's grid", async () => {
    // 1392x752 is 16:9 within 5%.
    harness = await startHarness(setup(imageOfSize(1392, 752)));
    const output = ok(await generate({ provider_options: { aspect_ratio: "16:9", steps: 30 } }));
    expect(output.mismatch).toBeUndefined();
    expect(await statusesOf()).toMatchObject({ honoured: [{ options: { aspect_ratio: "16:9" } }], accepted: [{ options: { steps: 30 } }] });
  });
});

describe("Option Status (ADR 0011)", () => {
  test("a checked shape that matched is Honoured as one width and height group; options no check reads are Accepted", async () => {
    harness = await startHarness(setup(imageOfSize(896, 1200)));
    const job = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7 } }));

    expect(await statusesOf()).toEqual({
      honoured: [{ options: { width: 896, height: 1200 }, job_id: job.job_id, date }],
      accepted: [{ options: { seed: 7 }, job_id: job.job_id, date }],
    });
  });

  test("a rejection naming width makes the width and height group Rejected with what the Provider said, and leaves the rest alone", async () => {
    let answer = imageOfSize(896, 1200);
    harness = await startHarness(setup((request) => answer(request)));
    const good = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7 } }));
    answer = rejectSize;
    const failed = await generate({ provider_options: { width: 1536, height: 2048, seed: 8 } });
    expect(failed.isError).toBe(true);
    const [, rejected] = (await readHistory(harness)) as Array<{ id: string }>;

    const statuses = await statusesOf();
    expect(statuses.honoured).toEqual([{ options: { width: 896, height: 1200 }, job_id: good.job_id, date }]);
    expect(statuses.rejected).toEqual([{ options: { width: 1536, height: 2048 }, job_id: rejected!.id, date, reason: `HTTP 400: ${sizeRejected}` }]);
    // The rejected Job's seed is untouched: its error named no seed.
    expect(statuses.accepted).toEqual([{ options: { seed: 7 }, job_id: good.job_id, date }]);

    // The rejection's own error carries the Option Statuses, this rejection included.
    const text = textOf(failed);
    expect(text).toContain(`- Rejected: {"width":1536,"height":2048}, Job ${rejected!.id}`);
    expect(text).toContain(`- Honoured: {"width":896,"height":1200}, Job ${good.job_id}`);
  });

  test("a shape mismatch makes only the shape group Ignored; seed stays Accepted and the matching format Honoured", async () => {
    let size = [896, 1200];
    harness = await startHarness(setup((request) => imageOfSize(size[0]!, size[1]!)(request)));
    const first = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7, format: "png" } }));
    size = [1024, 1024];
    const wrong = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7, format: "png" } }));
    expect(wrong.mismatch).toBe("asked for 896x1200, got 1024x1024");

    const statuses = await statusesOf();
    expect(statuses.ignored).toEqual([{ options: { width: 896, height: 1200 }, job_id: wrong.job_id, date, reason: "asked for 896x1200, got 1024x1024" }]);
    // Both PNGs, as asked: the format check read format and found it matched.
    expect(statuses.honoured).toEqual([{ options: { format: "png" }, job_id: wrong.job_id, date }]);
    expect(statuses.accepted).toEqual([{ options: { seed: 7 }, job_id: wrong.job_id, date }]);
    expect(first.job_id).not.toBe(wrong.job_id);
  });

  test("a result of the right shape but not the size asked for is a mismatch, and the width and height group is Ignored", async () => {
    // 448x600 is 3:4 like 896x1200, but half the size asked for.
    harness = await startHarness(setup(imageOfSize(448, 600)));
    const job = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7 } }));
    expect(job.mismatch).toBe("asked for 896x1200, got 448x600");
    expect(job.unchecked).toEqual(["format"]);

    const statuses = await statusesOf();
    expect(statuses.ignored).toEqual([{ options: { width: 896, height: 1200 }, job_id: job.job_id, date, reason: "asked for 896x1200, got 448x600" }]);
    expect(statuses.honoured).toBeUndefined();
    expect(statuses.accepted).toEqual([{ options: { seed: 7 }, job_id: job.job_id, date }]);
  });

  test("a file format other than the one asked for is a mismatch, and only the format option is Ignored", async () => {
    harness = await startHarness(setup(() => Response.json({ id: "x", images: [jpegOfSize(896, 1200).toString("base64")] })));
    const job = ok(await generate({ provider_options: { width: 896, height: 1200, format: "png" } }));
    expect(job.mismatch).toBe("asked for png, got jpeg");
    expect(job).not.toHaveProperty("unchecked");

    const statuses = await statusesOf();
    expect(statuses.ignored).toEqual([{ options: { format: "png" }, job_id: job.job_id, date, reason: "asked for png, got jpeg" }]);
    expect(statuses.honoured).toEqual([{ options: { width: 896, height: 1200 }, job_id: job.job_id, date }]);
  });

  test("the format asked for, in any of its spellings, is Honoured by a file of that format", async () => {
    harness = await startHarness(setup(imageOfSize(896, 1200)));
    const job = ok(await generate({ provider_options: { format: "PNG" } }));
    expect(job.mismatch).toBeUndefined();
    expect((await statusesOf()).honoured).toEqual([{ options: { format: "PNG" }, job_id: job.job_id, date }]);
  });

  test("a format litevision cannot read from a file's header is not checked", async () => {
    harness = await startHarness(setup(imageOfSize(896, 1200)));
    const job = ok(await generate({ provider_options: { format: "avif" } }));
    expect(job.unchecked).toEqual(["shape", "size", "format"]);
    expect(job.mismatch).toBeUndefined();
    expect((await statusesOf()).accepted).toEqual([{ options: { format: "avif" }, job_id: job.job_id, date }]);
  });

  test("a later matching Job turns an Ignored or Rejected group Honoured, and a later mismatch or rejection turns it back", async () => {
    let answer = imageOfSize(1024, 1024);
    harness = await startHarness(setup((request) => answer(request)));
    const pair = { width: 896, height: 1200 };
    const ignored = ok(await generate({ provider_options: pair }));
    expect((await statusesOf()).ignored).toMatchObject([{ options: pair, job_id: ignored.job_id }]);

    answer = imageOfSize(896, 1200);
    const honoured = ok(await generate({ provider_options: pair }));
    let statuses = await statusesOf();
    expect(statuses.ignored).toBeUndefined();
    expect(statuses.honoured).toEqual([{ options: pair, job_id: honoured.job_id, date }]);

    answer = rejectSize;
    await generate({ provider_options: pair });
    statuses = await statusesOf();
    expect(statuses.honoured).toBeUndefined();
    expect(statuses.rejected).toMatchObject([{ options: pair, reason: `HTTP 400: ${sizeRejected}` }]);

    answer = imageOfSize(896, 1200);
    const again = ok(await generate({ provider_options: pair }));
    statuses = await statusesOf();
    expect(statuses.rejected).toBeUndefined();
    expect(statuses.honoured).toEqual([{ options: pair, job_id: again.job_id, date }]);
  });

  test("a bad Rating and a good Rating leave every Option Status unchanged", async () => {
    harness = await startHarness(setup(imageOfSize(896, 1200)));
    const job = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7 } }));
    const before = await statusesOf();
    ok(await call("rate_job", { job_id: job.job_id, verdict: "bad", reason: "the hair looks unnatural" }));
    expect(await statusesOf()).toEqual(before);
    ok(await call("rate_job", { job_id: job.job_id, result: 1, verdict: "good", reason: "fine after all" }));
    expect(await statusesOf()).toEqual(before);
    expect(before.honoured).toHaveLength(1);
  });

  test("list_models names each Model's options by Option Status, with dates and Job ids, and never as Known-good or suspect", async () => {
    let answer = imageOfSize(896, 1200);
    harness = await startHarness(setup((request) => answer(request)));
    const job = ok(await generate({ provider_options: { width: 896, height: 1200, seed: 7 } }));
    answer = rejectSize;
    await generate({ provider_options: { width: 1536, height: 2048 } });

    const brief = await call("list_models", {});
    expect(ok(brief).models[0].option_statuses).toEqual({ honoured: ["width+height"], rejected: ["width+height"], accepted: ["seed"] });
    const detailed = await call("list_models", { model: "sd35" });
    expect(ok(detailed).models[0].option_statuses).toEqual({
      honoured: [{ options: { width: 896, height: 1200 }, job_id: job.job_id, date }],
      rejected: [{ options: { width: 1536, height: 2048 }, job_id: expect.any(String), date, reason: `HTTP 400: ${sizeRejected}` }],
      accepted: [{ options: { seed: 7 }, job_id: job.job_id, date }],
    });
    expect(ok(detailed)).not.toHaveProperty("default_model");
    expect(ok(detailed).models[0]).toMatchObject({ alias: "sd35", docs_url: expect.stringContaining("https://") });
    expect(ok(brief).models[0]).not.toHaveProperty("docs_url");
    for (const result of [brief, detailed]) expect(textOf(result)).not.toMatch(/known.good|suspect/i);
  });

  test("an error that names no option records nothing", async () => {
    harness = await startHarness(setup(() => Response.json({ error: "The model is at capacity" }, { status: 400 })));
    expect((await generate({ provider_options: { width: 896, height: 1200 } })).isError).toBe(true);
    expect(await statusesOf()).toBeUndefined();
  });
});
