import { afterEach, describe, expect, test } from "bun:test";
import { startHarness, type Harness, type Route } from "./harness.ts";
import { recorded, textOf, type ToolResult } from "./helpers.ts";

const openai = { id: "openai", baseUrl: "https://api.openai.com/v1" };
const google = { id: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta" };
const credentials = { openai: { apiKey: "sk-test-0000secret0000" }, google: { apiKey: "AIza-test-0000secret" } };

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

interface GuideOutput {
  family: string;
  checked: string;
  sources: string[];
  parameters: Array<{ name: string; values: string; default: string; price: string }>;
}

type Listed = { parameters: string; parameter_guide?: GuideOutput | null; docs_url: string | null };

const modelsOf = (result: ToolResult) => (result.structuredContent as { models: Listed[] }).models;

async function describe1(models: unknown[], alias: string) {
  harness = await startHarness({ config: { providers: [openai, google], models }, credentials });
  const result = await harness.client.callTool({ name: "list_models", arguments: { model: alias } });
  expect(result.isError).toBeFalsy();
  return { result, model: modelsOf(result)[0]! };
}

describe("list_models: the Parameter Guide (ADR 0010)", () => {
  test("with `model`, an OpenAI gpt-image-2.5 Model shows `size` with its arbitrary-size rule, `quality`, and the entry's sources and check date", async () => {
    const { model } = await describe1(
      [{ alias: "flare", provider: "openai", modelId: "gpt-image-2.5-flare", protocol: "openai-images" }],
      "flare",
    );
    const guide = model.parameter_guide!;
    expect(guide.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(guide.sources.length).toBeGreaterThan(0);
    const size = guide.parameters.find((parameter) => parameter.name === "size")!;
    expect(size.values).toContain("multiples of 16");
    expect(size.values).toContain("3840");
    expect(size.default).toBe("auto");
    const quality = guide.parameters.find((parameter) => parameter.name === "quality")!;
    expect(quality.values).toContain("high");
    expect(quality.price).not.toBe("");
  });

  test("with `model`, GPT Image 2.6 and Nano Banana 3 show how to ask for an SVG", async () => {
    const models = [
      { alias: "flare", provider: "openai", modelId: "gpt-image-2.6-flare", protocol: "openai-images" },
      { alias: "banana", provider: "google", modelId: "gemini-nano-banana-3", protocol: "gemini" },
    ];
    const valuesOf = async (alias: string, name: string) => {
      const { model } = await describe1(models, alias);
      await harness!.close();
      return model.parameter_guide!.parameters.find((parameter) => parameter.name === name)!.values;
    };
    expect(await valuesOf("flare", "output_format")).toContain("svg");
    expect(await valuesOf("flare", "svg.model")).toContain("gpt-6-luna");
    expect(await valuesOf("banana", "generation_config.image_config.task")).toContain("svg_layering");
    expect(await valuesOf("banana", "response_format.image_size")).toContain("8K");
  });

  test("with `model`, a Gemini image Model shows `response_format.image_size` with its tiers and `response_format.aspect_ratio` with its ratios", async () => {
    const { model } = await describe1(
      [{ alias: "banana", provider: "google", modelId: "gemini-3-pro-image", protocol: "gemini" }],
      "banana",
    );
    const parameters = model.parameter_guide!.parameters;
    const imageSize = parameters.find((parameter) => parameter.name === "response_format.image_size")!;
    expect(imageSize.values).toContain("1K");
    expect(imageSize.values).toContain("4K");
    const ratio = parameters.find((parameter) => parameter.name === "response_format.aspect_ratio")!;
    expect(ratio.values).toContain("21:9");
    expect(ratio.values).toContain("16:9");
  });

  test("without `model`, each Model gets a short summary, not the full guide", async () => {
    harness = await startHarness({
      config: { providers: [openai], models: [{ alias: "flare", provider: "openai", modelId: "gpt-image-2.5-flare", protocol: "openai-images" }] },
      credentials,
    });
    const result = await harness.client.callTool({ name: "list_models", arguments: {} });
    const [model] = modelsOf(result);
    expect(model).not.toHaveProperty("parameter_guide");
    expect(model!.parameters).toContain("size");
    expect(model!.parameters).toContain("quality");
    expect(textOf(result)).not.toContain("- size:");
    expect(textOf(result)).toContain("Parameter Guide for");
  });

  test("a model id that matches no family gets no guessed entry: litevision says it has none and gives the docs link", async () => {
    const { model } = await describe1(
      [{ alias: "mystery", provider: "openai", modelId: "acme-paint-7", protocol: "openai-images" }],
      "mystery",
    );
    expect(model).not.toHaveProperty("parameter_guide");
    expect(model.parameters).toContain("no Parameter Guide");
    expect(model.parameters).toContain(model.docs_url!);
  });
});

describe("list_models: Parameter Guide entries for Venice, APIMart and Together (ADR 0010)", () => {
  const together = { id: "together-ai", baseUrl: "https://api.together.ai/v1" };
  const apimart = { id: "apimart", baseUrl: "https://api.apimart.ai/v1" };
  const venice = { id: "venice", baseUrl: "https://api.venice.ai/api/v1" };
  const keys = { "together-ai": { apiKey: "together-test-0000secret0000" }, apimart: { apiKey: "sk-apimart-0000secret" }, venice: { apiKey: "venice-0000secret" } };

  async function guideOf(model: Record<string, unknown>, routes: Record<string, () => Response> = {}) {
    harness = await startHarness({ config: { providers: [together, apimart, venice], models: [{ alias: "m", ...model }] }, credentials: keys, routes });
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "m" } });
    expect(result.isError).toBeFalsy();
    return { result, model: (result.structuredContent as { models: Array<Listed & { parameter_schema?: unknown }> }).models[0]! };
  }
  const parameter = (guide: GuideOutput, name: string) => guide.parameters.find((candidate) => candidate.name === name)!;

  test("a Together FLUX Model's guide gives width and height", async () => {
    const { model } = await guideOf({ provider: "together-ai", modelId: "black-forest-labs/FLUX.2-pro", protocol: "together" });
    const guide = model.parameter_guide!;
    expect(parameter(guide, "width").values).toContain("1920");
    expect(guide.checked).toBe("2026-11-05");
    expect(guide.sources.some((source) => source.startsWith("https://docs.together.ai/"))).toBe(true);
  });

  test("a Together Wan 2.7 video Model's guide gives resolution, ratio and seconds with their defaults", async () => {
    const { model } = await guideOf({ provider: "together-ai", modelId: "Wan-AI/wan2.7-t2v", protocol: "together", modality: "video" });
    const guide = model.parameter_guide!;
    expect(parameter(guide, "resolution")).toMatchObject({ default: "1080P" });
    expect(parameter(guide, "resolution").values).toContain("720P");
    expect(parameter(guide, "ratio")).toMatchObject({ default: "16:9" });
    expect(parameter(guide, "seconds").values).toContain("2–15");
    expect(parameter(guide, "seconds").default).toContain("5");
  });

  test("an APIMart GPT Image Model shows the built-in entry, whatever the schema endpoint answers", async () => {
    const { model } = await guideOf(
      { provider: "apimart", modelId: "gpt-image-2.5-flare", protocol: "apimart" },
      { "GET https://api.apimart.ai/v1/models/gpt-image-2.5-flare/schema": () => new Response("unavailable", { status: 503 }) },
    );
    expect(model.parameter_schema).toBeUndefined();
    expect(parameter(model.parameter_guide!, "resolution").values).toContain("4k");
    expect(parameter(model.parameter_guide!, "size").default).toBe("auto");
  });

  test("a Venice Model shows the built-in entry when its model list does not answer", async () => {
    const down = () => new Response("unavailable", { status: 503 });
    const { model } = await guideOf(
      { provider: "venice", modelId: "nano-banana-pro", protocol: "venice" },
      { "GET https://api.venice.ai/api/v1/models?type=image": down, "GET https://api.venice.ai/api/v1/models?type=inpaint": down },
    );
    expect(model.parameter_schema).toBeUndefined();
    expect(parameter(model.parameter_guide!, "resolution").values).toContain("4K");
    expect(parameter(model.parameter_guide!, "resolution").price).toContain("nano-banana-pro $0.18");
  });

  test("a Venice Model shows Venice's own description when its model list answers", async () => {
    const { model } = await guideOf(
      { provider: "venice", modelId: "venice-sd35", protocol: "venice" },
      { "GET https://api.venice.ai/api/v1/models?type=image": recorded("venice/models-image.json") as () => Response },
    );
    expect(model).not.toHaveProperty("parameter_guide");
    expect(model.parameter_schema).toBeDefined();
  });
});

describe("list_models: a Model the Provider describes itself (ADR 0010)", () => {
  test("shows the Provider's description where litevision has no built-in entry", async () => {
    const base = "https://api.apimart.ai/v1";
    harness = await startHarness({
      config: {
        providers: [{ id: "apimart", baseUrl: base }],
        models: [{ alias: "gpt2", provider: "apimart", modelId: "kling-v4-image", protocol: "apimart" }],
      },
      credentials: { apimart: { apiKey: "sk-apimart-0000secret0000" } },
      routes: { [`GET ${base}/models/kling-v4-image/schema`]: recorded("apimart/schema-kling-v4-image.json") },
    });
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "gpt2" } });
    const model = (result.structuredContent as { models: Array<Listed & { parameter_schema?: unknown }> }).models[0]!;
    expect(model).not.toHaveProperty("parameter_guide");
    expect(model.parameter_schema).toBeDefined();
    expect(model).not.toHaveProperty("parameters");
  });
});

describe("rejected options carry the Parameter Guide (ADR 0010)", () => {
  test("an option the Provider rejects comes back with the Model's Parameter Guide, its docs link and its Option Statuses", async () => {
    harness = await startHarness({
      config: { providers: [openai], models: [{ alias: "flare", provider: "openai", modelId: "gpt-image-2.5-flare", protocol: "openai-images" }] },
      credentials,
      routes: { "POST https://api.openai.com/v1/images/generations": recorded("openai/invalid-value.json", 400) },
    });
    const result = await harness.client.callTool({
      name: "generate_image",
      arguments: { prompt: "a red fox", model: "flare", provider_options: { quality: "ultra" } },
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("rejected an option");
    expect(text).toContain("Parameter Guide for");
    expect(text).toContain("- quality:");
    expect(text).toContain("https://platform.openai.com/docs/api-reference/images/create");
    // OpenAI names the option in a field of its own, not in its message; the rejection is recorded all the same.
    expect(text).toMatch(/- Rejected: \{"quality":"ultra"\}, Job \S+ on \d{4}-\d{2}-\d{2}: HTTP 400: Invalid value: 'ultra'/);
  });
});

describe("a rejection's error", () => {
  test("lists the Option Statuses only of the options the Job sent, and keeps the full Parameter Guide", async () => {
    let answer: Route = recorded("openai/generations.json");
    harness = await startHarness({
      config: { providers: [openai], models: [{ alias: "flare", provider: "openai", modelId: "gpt-image-2.5-flare", protocol: "openai-images" }] },
      credentials,
      routes: { "POST https://api.openai.com/v1/images/generations": (request) => answer(request) },
    });
    const generate = (provider_options: Record<string, unknown>) =>
      harness!.client.callTool({ name: "generate_image", arguments: { prompt: "a red fox", model: "flare", provider_options } });
    expect((await generate({ probe_field: "opaque" })).isError).toBeFalsy();

    answer = recorded("openai/invalid-value.json", 400);
    const text = textOf(await generate({ quality: "ultra" }));
    expect(text).toContain('{"quality":"ultra"}');
    expect(text).not.toContain("probe_field");
    expect(text).toContain("- quality:");
    expect(text).toContain("https://platform.openai.com/docs/api-reference/images/create");
  });
});

describe("list_models: the Parameter Guides of local Models", () => {
  async function localGuide(modelId: string): Promise<GuideOutput & { notes: string[] }> {
    harness = await startHarness({ config: { providers: [{ id: "local" }], models: [{ alias: "mine", provider: "local", modelId, protocol: "sdcpp" }] } });
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "mine" } });
    expect(result.isError, textOf(result)).toBeFalsy();
    return modelsOf(result)[0]!.parameter_guide as GuideOutput & { notes: string[] };
  }
  const parameter = (guide: GuideOutput, name: string) => guide.parameters.find((candidate) => candidate.name === name);

  for (const [modelId, licence, steps, references] of [
    ["flux3-klein", "FLUX Kommunity License", "16", true],
    ["z-image-turbo", "Apache License 2.0", "9", false],
    ["qwen-image-21", "Qwen Research License", "20", true],
    ["qwen-image-21-turbo", "Qwen Research License", "8", true],
    ["moss-image-sft", "Apache License 2.0", "20", true],
  ] as const) {
    test(`${modelId}: its licence, the recipe's steps, ${references ? "reference images" : "no reference images"}, and the memory each quantisation needs`, async () => {
      const guide = await localGuide(modelId);
      const notes = guide.notes.join("\n");
      expect(notes).toContain(licence);
      expect(parameter(guide, "sample_params.sample_steps")?.default).toBe(steps);
      expect(parameter(guide, "ref_images") !== undefined).toBe(references);
      expect(notes).toMatch(/Q4_K\S* \d+\.\d GB/);
      expect(notes).toContain("16 GB unified memory");
    });
  }

  test("a Qwen-Image-2.1 guide says it is for non-commercial use only, and its sizes are multiples of 32", async () => {
    const guide = await localGuide("qwen-image-21");
    expect(guide.notes.join("\n")).toContain("Non-commercial use only");
    expect(parameter(guide, "width")?.values).toContain("multiple of 32");
  });

  test("the MOSS-Image guide gives the recipe's guidance and flow shift, says to write the prompt in full, and never mentions the edit LoRA", async () => {
    const guide = await localGuide("moss-image-sft");
    expect(parameter(guide, "sample_params.guidance.txt_cfg")?.default).toBe("3");
    expect(parameter(guide, "sample_params.flow_shift")?.default).toBe("5");
    const notes = guide.notes.join("\n");
    expect(notes).toContain("in full");
    expect(notes).toContain("Qwen-Image-2.1");
    expect(JSON.stringify(guide)).not.toMatch(/lora/i);
  });

  test("a local Model's guide advises a smaller draft without timings from one machine", async () => {
    const notes = (await localGuide("flux3-klein")).notes.join("\n");
    expect(notes).not.toMatch(/M4|Speed| s per step|minutes/);
    expect(notes).toContain("512");
  });
});

describe("list_models: Parameter Guide entries for APIMODELS (ADR 0010)", () => {
  const apimodels = { id: "apimodels", baseUrl: "https://api.apimodels.app/v1" };

  async function guideOf(model: Record<string, unknown>) {
    harness = await startHarness({ config: { providers: [apimodels], models: [{ alias: "m", provider: "apimodels", protocol: "apimodels", ...model }] }, credentials: { apimodels: { apiKey: "sk-apimodels-0000secret" } } });
    const result = await harness.client.callTool({ name: "list_models", arguments: { model: "m" } });
    expect(result.isError).toBeFalsy();
    return (result.structuredContent as { models: Listed[] }).models[0]!;
  }
  const parameter = (guide: GuideOutput, name: string) => guide.parameters.find((candidate) => candidate.name === name)!;

  test("a GPT Image 2 Model's guide gives aspect_ratio and resolution with their prices, and its docs page is the Model's own", async () => {
    const model = await guideOf({ modelId: "gpt-image-2" });
    const guide = model.parameter_guide!;
    expect(guide.family).toBe("GPT Image 2 on APIMODELS");
    expect(parameter(guide, "aspect_ratio").values).toContain("21:9");
    expect(parameter(guide, "resolution").price).toContain("$0.05");
    expect(guide.checked).toBe("2026-12-17");
    expect(model.docs_url).toBe("https://apimodels.app/docs/gpt-image-2");
  });

  test("a Nano Banana 3 Model's guide gives num_images, which litevision leaves at one task per image", async () => {
    const guide = (await guideOf({ modelId: "nano-banana-3" })).parameter_guide!;
    expect(parameter(guide, "resolution").values).toContain("8K");
    expect(parameter(guide, "num_images").values).toContain("one task per image");
  });

  test("a Seedream 5.5 Model's guide gives its 1.5K tier", async () => {
    const guide = (await guideOf({ modelId: "doubao-seedream-5-5" })).parameter_guide!;
    expect(parameter(guide, "resolution").values).toContain("1.5K");
  });

  test("a Kling 4.5 video Model's guide gives duration and resolution with their per-second prices, and says it takes no references", async () => {
    const model = await guideOf({ modelId: "kling-4.5", modality: "video" });
    const guide = model.parameter_guide!;
    expect(parameter(guide, "duration").values).toContain("3–45");
    expect(parameter(guide, "resolution").price).toContain("per second");
    expect(JSON.stringify(guide)).toContain("no reference images");
    expect(model.docs_url).toBe("https://apimodels.app/docs/kling-4-5");
  });

  test("a Veo 3.1 Lite Model's guide says every clip is 8 seconds", async () => {
    const guide = (await guideOf({ modelId: "veo-3.1-lite", modality: "video" })).parameter_guide!;
    expect(JSON.stringify(guide)).toContain("8 seconds");
  });

  test("a MiniMax H3 Lite Model's guide gives its 1–15 second range and up to 9 reference images in `images`", async () => {
    const model = await guideOf({ modelId: "minimax-h3-lite", modality: "video" });
    const guide = model.parameter_guide!;
    expect(guide.family).toBe("MiniMax H3 Lite on APIMODELS");
    expect(parameter(guide, "duration").values).toContain("1–15");
    expect(parameter(guide, "images").values).toContain("up to 9");
    expect(model.docs_url).toBe("https://apimodels.app/docs/minimax-h3-lite");
  });

  test("a MiniMax H3 Model's guide gives its native 2K tier", async () => {
    const guide = (await guideOf({ modelId: "hailuo-h3", modality: "video" })).parameter_guide!;
    expect(guide.family).toBe("MiniMax H3 on APIMODELS");
    expect(parameter(guide, "resolution").values).toContain("2k");
  });

  test("a Grok Imagine Video 1.5 Lite Model's guide says it takes at most one image, as its start frame", async () => {
    const model = await guideOf({ modelId: "grok-imagine-video-1.5-lite", modality: "video" });
    const guide = model.parameter_guide!;
    expect(guide.family).toBe("Grok Imagine Video 1.5 Lite on APIMODELS");
    expect(parameter(guide, "images").values).toContain("at most 1");
    expect(model.docs_url).toBe("https://apimodels.app/docs/grok-imagine-video");
  });

  test("a model with no guide links to the image docs index, or for video to the docs home, which has no video index", async () => {
    expect((await guideOf({ modelId: "muse-image" })).docs_url).toBe("https://apimodels.app/docs/image");
    await harness?.close();
    expect((await guideOf({ modelId: "ltx-2.3", modality: "video" })).docs_url).toBe("https://apimodels.app/docs");
  });
});
