import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { startHarness, type Harness, type HarnessOptions } from "./harness.ts";
import { readHistory, recorded, svgOfSize, textOf } from "./helpers.ts";

const generationsUrl = "POST https://api.openai.com/v1/images/generations";
const editsUrl = "POST https://api.openai.com/v1/images/edits";
const interactionsUrl = "POST https://generativelanguage.googleapis.com/v1beta/interactions";

interface GenerateResult {
  files: string[];
  mismatch?: string;
  unchecked?: string[];
}

function setup(routes: HarnessOptions["routes"]): HarnessOptions {
  return {
    config: {
      providers: [
        { id: "openai", baseUrl: "https://api.openai.com/v1" },
        { id: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
      ],
      models: [
        { alias: "flare", provider: "openai", modelId: "gpt-image-2.6-flare", protocol: "openai-images" },
        { alias: "banana", provider: "gemini", modelId: "gemini-nano-banana-3", protocol: "gemini" },
      ],
    },
    credentials: { openai: { apiKey: "sk-test" }, gemini: { apiKey: "AIza-test" } },
    routes,
  };
}

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const generate = (args: Record<string, unknown>) => harness!.client.callTool({ name: "generate_image", arguments: { prompt: "a red circle", name: "circle", ...args } });

function outputOf(result: Awaited<ReturnType<typeof generate>>): GenerateResult {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as unknown as GenerateResult;
}

const asSvg = { output_format: "svg", size: "1024x1024", svg: { model: "gpt-6-luna" } };
const layered = { generation_config: { image_config: { task: "svg_layering" } }, response_format: { aspect_ratio: "1:1", image_size: "1K" } };

describe("an SVG result", () => {
  test("from OpenAI is saved as .svg and matches the size and format asked for", async () => {
    harness = await startHarness(setup({ [generationsUrl]: recorded("openai/generations-svg.json") }));
    const output = outputOf(await generate({ model: "flare", provider_options: asSvg }));

    expect(output.files.map((file) => basename(file))).toEqual(["circle.svg"]);
    expect(await readFile(output.files[0]!, "utf8")).toStartWith("<svg ");
    expect(output).not.toHaveProperty("mismatch");
    expect(output.unchecked ?? []).toEqual([]);
    expect(await harness.requests[0]!.json()).toMatchObject(asSvg);
  });

  test("is a mismatch when the Provider sends another format", async () => {
    harness = await startHarness(setup({ [generationsUrl]: recorded("openai/generations.json") }));
    const output = outputOf(await generate({ model: "flare", provider_options: { output_format: "svg" } }));
    expect(output.mismatch).toContain("asked for svg, got png");
  });

  test("from Gemini is the result, not the flattened PNG that comes after it", async () => {
    harness = await startHarness(setup({ [interactionsUrl]: recorded("gemini/interaction-svg.json") }));
    const output = outputOf(await generate({ model: "banana", provider_options: layered }));

    expect(output.files.map((file) => basename(file))).toEqual(["circle.svg"]);
    expect(await readFile(output.files[0]!, "utf8")).toContain("<svg ");
    expect(output).not.toHaveProperty("mismatch");
    expect(output.unchecked ?? []).not.toContain("size");
  });

  test("more than one at a time is OpenAI's to refuse, and its answer reaches the Agent", async () => {
    harness = await startHarness(setup({ [generationsUrl]: recorded("openai/svg-takes-one.json", 400) }));
    const result = await generate({ model: "flare", n: 2, provider_options: asSvg });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Use n=1");
    expect(harness.requests).toHaveLength(1);
  });

  test("the Agent's file name loses an .svg of its own", async () => {
    harness = await startHarness(setup({ [generationsUrl]: recorded("openai/generations-svg.json") }));
    const output = outputOf(await generate({ model: "flare", name: "logo.svg", provider_options: asSvg }));
    expect(basename(output.files[0]!)).toBe("logo.svg");
  });

  test("can be asked for from a reference: OpenAI's multipart body takes the author model as svg[model]", async () => {
    harness = await startHarness(setup({ [editsUrl]: recorded("openai/generations-svg.json") }));
    await writeFile(join(harness.cwd, "fox.svg"), svgOfSize(64, 64));
    outputOf(await generate({ model: "flare", references: ["fox.svg"], provider_options: { ...asSvg, svg: { model: "gpt-6-luna", reasoning: { effort: "low" } } } }));

    const form = await harness.requests[0]!.formData();
    expect(form.get("svg[model]")).toBe("gpt-6-luna");
    expect(form.get("svg[reasoning][effort]")).toBe("low");
    expect(form.has("svg")).toBe(false);
    expect(form.get("output_format")).toBe("svg");
  });
});

describe("references in every image format litevision recognises", () => {
  const isoFile = (brand: string) => Buffer.from([0, 0, 0, 24, ...Buffer.from(`ftyp${brand}`), 0, 0, 0, 0]);

  test("AVIF, HEIC and SVG reach the Provider with their media type", async () => {
    harness = await startHarness(setup({ [interactionsUrl]: recorded("gemini/interaction.json") }));
    await writeFile(join(harness.cwd, "phone.heic"), isoFile("heic"));
    await writeFile(join(harness.cwd, "web.avif"), isoFile("avif"));
    await writeFile(join(harness.cwd, "logo.svg"), svgOfSize(64, 64));
    outputOf(await generate({ model: "banana", references: ["phone.heic", "web.avif", "logo.svg"] }));

    const { input } = (await harness.requests[0]!.json()) as { input: Array<{ type: string; mime_type?: string; data?: string }> };
    expect(input.slice(1).map((block) => block.mime_type)).toEqual(["image/heic", "image/avif", "image/svg+xml"]);
    expect(Buffer.from(input[3]!.data!, "base64").toString()).toBe(svgOfSize(64, 64).toString());
  });

  test("a Provider that does not take the format says so, with the formats it does take", async () => {
    harness = await startHarness(setup({ [editsUrl]: recorded("openai/unsupported-reference.json", 400) }));
    await writeFile(join(harness.cwd, "logo.svg"), svgOfSize(64, 64));
    const result = await generate({ model: "flare", references: ["logo.svg"] });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Supported file formats are 'image/jpeg', 'image/png', and 'image/webp'");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed" });
  });

  test("a video is still not a reference image", async () => {
    harness = await startHarness(setup({}));
    await writeFile(join(harness.cwd, "clip.mp4"), isoFile("isom"));
    const result = await generate({ model: "banana", references: ["clip.mp4"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Reference image "clip.mp4" is not an image litevision recognises');
    expect(harness.requests).toHaveLength(0);
  });
});
