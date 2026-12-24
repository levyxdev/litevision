import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { mp4Of, readHistory, recorded, textOf, tinyPng } from "./helpers.ts";

/** ADR 0010: video Jobs send every non-fixed field the Agent sets, and nothing is checked, defaulted or rounded. */

const base = "https://api.apimodels.app/v1";
const videosUrl = `POST ${base}/video/generations`;
const taskId = "cmxrbo3nz0bjvoc0111c0jwkx";
const resultUrl = `GET https://r2.apimodels.app/videos/${taskId}.mp4`;

const mp4 = (width: number, height: number, seconds: number): Route => () =>
  new Response(mp4Of(width, height, seconds), { headers: { "content-type": "video/mp4" } });

function setup(routes: HarnessOptions["routes"] = {}): HarnessOptions {
  return {
    config: {
      providers: [{ id: "apimodels", baseUrl: base }],
      models: [
        { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video" },
        { alias: "veo", provider: "apimodels", modelId: "veo-3.1-lite", protocol: "apimodels", modality: "video" },
      ],
      defaultVideoModel: "h3",
    },
    credentials: { apimodels: { apiKey: "sk-apimodels-0000secret0000" } },
    routes: {
      [videosUrl]: recorded("apimodels/video-submitted.json"),
      [`GET ${base}/video/generations?task_id=${taskId}`]: recorded("apimodels/video-completed.json"),
      [resultUrl]: mp4(1920, 1080, 5),
      // Frames and reference images go up as files first; each gets the same link.
      [`POST ${base}/files`]: recorded("apimodels/upload.json"),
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

const video = (args: Record<string, unknown> = {}) => harness!.client.callTool({ name: "generate_video", arguments: { prompt: "a fox runs", ...args } });

async function sentBody(): Promise<Record<string, unknown>> {
  const request = harness!.requests.find((candidate) => `${candidate.method} ${candidate.url}` === videosUrl)!;
  return (await request.json()) as Record<string, unknown>;
}

interface VideoOutput {
  unchecked?: string[];
  mismatch?: string;
}

describe("video Jobs pass every non-fixed field through (ADR 0010)", () => {
  test("with no aspect_ratio, duration or resolution, no shape, tier or length is sent", async () => {
    harness = await startHarness(setup());
    for (const model of ["h3", "veo"]) {
      const result = await video({ model });
      expect(result.isError).toBeFalsy();
      const body = await sentBody();
      for (const field of ["aspect_ratio", "resolution", "duration"]) expect(body).not.toHaveProperty(field);
      harness.requests.length = 0;
    }
  });

  test("an unreadable request is unchecked, and says so", async () => {
    harness = await startHarness(setup());
    const result = await video();
    const output = result.structuredContent as unknown as VideoOutput;
    expect(output.unchecked).toEqual(expect.arrayContaining(["shape", "size", "length"]));
    expect(output.mismatch).toBeUndefined();
    expect(Object.keys(output).filter((key) => key.startsWith("requested_"))).toEqual([]);
  });

  test("resolution, aspect_ratio and duration in provider_options reach APIMODELS unchanged", async () => {
    harness = await startHarness(setup({ [resultUrl]: mp4(1080, 1920, 12) }));
    const result = await video({ provider_options: { resolution: "1080p", aspect_ratio: "9:16", duration: 12 } });
    expect(result.isError).toBeFalsy();
    expect(await sentBody()).toMatchObject({ resolution: "1080p", aspect_ratio: "9:16", duration: 12 });
    const output = result.structuredContent as unknown as VideoOutput;
    expect(output.unchecked).toEqual(["size", "format"]);
    expect(output.mismatch).toBeUndefined();
  });

  test("a result whose length or shape differs from what the final request asked for is a mismatch", async () => {
    harness = await startHarness(setup());
    const output = (await video({ provider_options: { aspect_ratio: "9:16", duration: 12 } })).structuredContent as unknown as VideoOutput;
    expect(output.mismatch).toContain("asked for 9:16, got 1920x1080");
    expect(output.mismatch).toContain("asked for 12 s, got 5 s");
  });

  test("a first frame on a Model the old tables said cannot take one is sent; APIMODELS' rejection comes back with the Parameter Guide", async () => {
    const rejection: Route = () => Response.json({ code: 400, msg: "duration must be 6 or 10" }, { status: 400 });
    harness = await startHarness(setup({ [videosUrl]: rejection }));
    await writeFile(join(harness.cwd, "start.png"), tinyPng);
    await writeFile(join(harness.cwd, "ref.png"), tinyPng);
    const result = await video({ first_frame: "start.png", last_frame: "start.png", references: ["ref.png"], provider_options: { duration: 12 } });

    const body = await sentBody();
    expect(body).toMatchObject({ first_frame_url: expect.any(String), last_frame_url: expect.any(String), images: [expect.any(String)] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Parameter Guide for MiniMax H3 Lite");
  });

  test("a duration or tier the old tables did not list is sent as given, not rounded", async () => {
    harness = await startHarness(setup());
    await video({ provider_options: { duration: 17, resolution: "4K" } });
    expect(await sentBody()).toMatchObject({ duration: 17, resolution: "4K" });
  });

  test("a video is saved under the `name` given", async () => {
    harness = await startHarness(setup());
    const result = await video({ model: "h3", name: "狐狸" });
    expect(result.isError).toBeFalsy();
    const [file] = (result.structuredContent as { files: string[] }).files;
    expect(basename(file!)).toBe("狐狸.mp4");
  });

  test("the Job history records what litevision read from the final request", async () => {
    harness = await startHarness(setup());
    await video({ provider_options: { aspect_ratio: "16:9", duration: 5, resolution: "720p" } });
    const [job] = await readHistory(harness);
    expect(job!.parameters).toMatchObject({ requested: { shape: "16:9", seconds: 5, resolution: "720p" } });
    const again = await harness.client.callTool({ name: "get_job", arguments: { job_id: job!.id } });
    expect(again.structuredContent).not.toHaveProperty("requested_shape");
    expect((again.structuredContent as { unchecked?: string[] }).unchecked).not.toContain("length");
  });
});
