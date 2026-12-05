import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { readHistory, recorded, textOf, tinyPng } from "./helpers.ts";
import { inTurn } from "./recorded-http.ts";

const root = "http://127.0.0.1:1234";
const imgGenUrl = `POST ${root}/sdcpp/v1/img_gen`;
const jobUrl = `GET ${root}/sdcpp/v1/jobs/job_01HTXYZABC`;
const cancelUrl = `POST ${root}/sdcpp/v1/jobs/job_01HTXYZABC/cancel`;

/** The local Provider, with no Credential or address, its Runtime answering from recorded responses, and a Model (FLUX 3 Klein) ready on it. */
function localSetup(routes: HarnessOptions["routes"] = {}, modelId = "flux3-klein"): HarnessOptions {
  return {
    runtimeAt: root,
    config: {
      providers: [{ id: "local" }],
      models: [{ alias: "flux3", provider: "local", modelId, protocol: "sdcpp" }],
      defaultImageModel: "flux3",
    },
    routes: {
      [imgGenUrl]: recorded("sdcpp/submitted.json", 202),
      [jobUrl]: recorded("sdcpp/job-completed.json"),
      ...routes,
    },
    pollIntervalMs: 1,
  };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const generate = (args: Record<string, unknown> = {}) =>
  harness!.client.callTool({ name: "generate_image", arguments: { prompt: "a red fox", ...args } });

function ok(result: Awaited<ReturnType<typeof generate>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

async function bodyOf(url: string): Promise<Record<string, any>> {
  const request = harness!.requests.find((candidate) => `${candidate.method} ${candidate.url}` === url);
  expect(request, `no request to ${url}`).toBeDefined();
  return (await request!.clone().json()) as Record<string, any>;
}

describe("generate_image with the sdcpp Protocol", () => {
  test("names the Model's recipe in the Job, which the Runtime loads when it starts, with no Credential, and saves the images", async () => {
    harness = await startHarness(localSetup());
    const output = ok(await generate({ n: 2 }));

    expect(harness.requests.map((request) => `${request.method} ${request.url}`)).toEqual([imgGenUrl, jobUrl]);
    expect(await bodyOf(imgGenUrl)).toEqual({ prompt: "a red fox", batch_count: 2, model: { recipe: "flux3-klein" } });
    expect(harness.requests.some((request) => request.headers.has("authorization"))).toBe(false);
    expect(output.files).toHaveLength(2);
    expect(new Uint8Array(await readFile(output.files[0]))).toEqual(new Uint8Array(tinyPng));
  });

  test("edits: sends each reference as a data URL in ref_images, and provider_options untranslated", async () => {
    harness = await startHarness(localSetup());
    const reference = join(harness.cwd, "fox.png");
    await writeFile(reference, tinyPng);
    ok(await generate({ references: [reference, reference], provider_options: { width: 768, sample_params: { sample_steps: 8 } } }));

    const png = `data:image/png;base64,${tinyPng.toString("base64")}`;
    expect(await bodyOf(imgGenUrl)).toEqual({
      prompt: "a red fox",
      batch_count: 1,
      model: { recipe: "flux3-klein" },
      ref_images: [png, png],
      width: 768,
      sample_params: { sample_steps: 8 },
    });
  });
});

describe("MOSS-Image's edit LoRA", () => {
  test("a Job with a Reference gets the edit LoRA, and one without does not", async () => {
    harness = await startHarness(localSetup({}, "moss-image-sft"));
    ok(await generate());
    expect(await bodyOf(imgGenUrl)).toEqual({ prompt: "a red fox", batch_count: 1, model: { recipe: "moss-image-sft" } });

    harness.requests.length = 0;
    const reference = join(harness.cwd, "fox.png");
    await writeFile(reference, tinyPng);
    ok(await generate({ references: [reference] }));
    expect((await bodyOf(imgGenUrl)).lora).toEqual([{ path: "armV5-moss-edit-lora.safetensors", multiplier: 1 }]);
  });
});

describe("loading a Model's recipe", () => {
  test("a recipe that fails to load fails the Job with what the Runtime said", async () => {
    harness = await startHarness(localSetup({ [jobUrl]: recorded("sdcpp/job-failed-load.json") }));
    const result = await generate();

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("failed to load diffusion model");
  });

  test("a recipe the Runtime does not know is reported as it said, not as a rejected option", async () => {
    harness = await startHarness(localSetup({ [imgGenUrl]: recorded("sdcpp/unknown-recipe.json", 400) }));
    const result = await generate({ provider_options: { width: 768 } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown recipe");
    expect(textOf(result)).not.toContain("rejected an option");
  });

  test("provider_options may not choose another recipe: litevision names the Model's own", async () => {
    harness = await startHarness(localSetup());
    const result = await generate({ provider_options: { model: { recipe: "z-image-turbo" } } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("provider_options, and the Model's Standing Options they are merged over, may not set `model`");
    expect(harness.requests).toHaveLength(0);
  });
});

describe("cancel_job on an sdcpp Job", () => {
  test("cancels the Job on the Runtime, which reports it cancelled", async () => {
    let cancelled = false;
    harness = await startHarness(
      localSetup({
        [jobUrl]: (request) => recorded(cancelled ? "sdcpp/job-cancelled.json" : "sdcpp/job-generating.json")(request),
        [cancelUrl]: (request) => {
          cancelled = true;
          return recorded("sdcpp/job-generating.json")(request);
        },
      }),
    );
    const { job_id } = ok(await generate({ wait: false }));
    while (!harness.requests.some((request) => `${request.method} ${request.url}` === jobUrl)) await Bun.sleep(5);

    ok(await harness.client.callTool({ name: "cancel_job", arguments: { job_id } }));
    const result = await harness.client.callTool({ name: "get_job", arguments: { job_id } });
    expect(textOf(result)).toContain("was cancelled");
    expect(cancelled).toBe(true);
  });
});

describe("sdcpp failures", () => {
  test("an option the Runtime names in a 400 is a rejected option", async () => {
    harness = await startHarness(localSetup({ [imgGenUrl]: recorded("sdcpp/invalid-parameter.json", 400) }));
    const result = await generate({ provider_options: { width: 99999 } });

    expect(textOf(result)).toContain("rejected an option");
    expect(textOf(result)).toContain("generation width and height must be between 1 and 8192");
    expect((await readHistory(harness))[0]).toMatchObject({ error: { kind: "rejected_option" } });
  });

  test("a 400 that names no option is reported as it came, not as a rejected option", async () => {
    harness = await startHarness(localSetup({ [imgGenUrl]: recorded("sdcpp/invalid-generation-parameters.json", 400) }));
    const result = await generate({ provider_options: { sample_params: { sample_steps: "many" } } });

    expect(textOf(result)).toContain("invalid generation parameters");
    expect(textOf(result)).not.toContain("rejected an option");
  });

  test("provider_options may set the image count field, as for any other Protocol", async () => {
    harness = await startHarness(localSetup());
    ok(await generate({ provider_options: { batch_count: 2 } }));
    expect(await bodyOf(imgGenUrl)).toMatchObject({ batch_count: 2 });
  });

  test("a failed Job reports what the Runtime said", async () => {
    harness = await startHarness(localSetup({ [jobUrl]: recorded("sdcpp/job-failed.json") }));
    const result = await generate();

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("generate_image returned empty results");
  });

  test("polls a queued Job until it completes", async () => {
    harness = await startHarness(
      localSetup({ [jobUrl]: inTurn(recorded("sdcpp/job-queued.json"), recorded("sdcpp/job-generating.json"), recorded("sdcpp/job-completed.json")) }),
    );
    expect(ok(await generate()).files).toHaveLength(2);
  });
});

describe("Credentials with a local Provider", () => {
  test("a cloud Provider without a Credential still fails as before, beside a local one that needs none", async () => {
    const setup = localSetup();
    const config = setup.config as { providers: unknown[]; models: unknown[] };
    config.providers.push({ id: "openai", baseUrl: "https://api.openai.com/v1" });
    config.models.push({ alias: "gpt", provider: "openai", modelId: "gpt-image-2", protocol: "openai-images" });
    harness = await startHarness(setup);

    ok(await generate());
    const result = await generate({ model: "gpt" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Provider "openai" has no Credential saved.');
  });
});

describe("an sdcpp Job across a restart", () => {
  test("get_job picks the Job up from the Runtime after the MCP server restarts", async () => {
    let done = false;
    const job: Route = (request) => (done ? recorded("sdcpp/job-completed.json") : recorded("sdcpp/job-queued.json"))(request);
    // A short wait limit gives up on the Job once it is queued on the Runtime.
    harness = await startHarness({ ...localSetup({ [jobUrl]: job }), waitLimitMs: 20 });
    const { job_id } = ok(await generate());

    await harness.restart();
    done = true;
    const result = ok(await harness.client.callTool({ name: "get_job", arguments: { job_id } }));

    expect(result).toMatchObject({ status: "completed" });
    expect(result.files).toHaveLength(2);
    expect(harness.requests.filter((request) => `${request.method} ${request.url}` === imgGenUrl)).toHaveLength(1);
  });

  test("get_job says why when the Runtime no longer has the finished task", async () => {
    let forgotten = false;
    const job: Route = (request) => (forgotten ? recorded("sdcpp/job-not-found.json", 404) : recorded("sdcpp/job-queued.json"))(request);
    harness = await startHarness({ ...localSetup({ [jobUrl]: job }), waitLimitMs: 20 });
    const { job_id } = ok(await generate());

    await harness.restart();
    forgotten = true;
    const result = await harness.client.callTool({ name: "get_job", arguments: { job_id } });

    expect(textOf(result)).toContain("job_01HTXYZABC");
    expect(textOf(result)).toContain("10 minutes");
  });
});
