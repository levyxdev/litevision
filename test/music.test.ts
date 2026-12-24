import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { deadPid, mp3Of, mp4Of, readEvidenceLines, readHistory, recorded, sequence, textOf, tinyPng, wavOf } from "./helpers.ts";
import { startSettingsHarness, type SettingsHarness } from "./settings-harness.ts";

const geminiBase = "https://generativelanguage.googleapis.com/v1beta";
const interactionsUrl = `POST ${geminiBase}/interactions`;
const apimartBase = "https://api.apimart.ai/v1";
const musicUrl = `POST ${apimartBase}/music/generations`;
const musicTaskId = "task_01MUSIC00000000000000000000";
const musicTaskUrl = `GET ${apimartBase}/music/tasks/${musicTaskId}?language=en`;

const sound = (bytes: Buffer): Route => () => new Response(new Uint8Array(bytes));

/** Gemini and APIMart Providers with music Models, `lyria` the default, beside one image and one video Model. */
function setup(routes: HarnessOptions["routes"] = {}): HarnessOptions {
  return {
    config: {
      providers: [
        { id: "gemini", baseUrl: geminiBase },
        { id: "apimart", baseUrl: apimartBase },
        { id: "openai", baseUrl: "https://api.openai.com/v1" },
      ],
      models: [
        { alias: "lyria", provider: "gemini", modelId: "lyria-4", protocol: "gemini", modality: "music" },
        { alias: "lyria-clip", provider: "gemini", modelId: "lyria-3-clip-preview", protocol: "gemini", modality: "music" },
        { alias: "flow", provider: "apimart", modelId: "flowmusic", protocol: "apimart", modality: "music" },
        { alias: "songs", provider: "apimart", modelId: "ai-music", protocol: "apimart", modality: "music" },
        { alias: "nano-banana", provider: "gemini", modelId: "gemini-3.1-flash-image", protocol: "gemini" },
        { alias: "openai-music", provider: "openai", modelId: "some-music", protocol: "openai-images", modality: "music" },
      ],
      defaultImageModel: "nano-banana",
      defaultMusicModel: "lyria",
    },
    credentials: { gemini: { apiKey: "AIza-test-0000secret0000" }, apimart: { apiKey: "sk-apimart-0000secret0000" }, openai: { apiKey: "sk-0000secret0000" } },
    routes: {
      [interactionsUrl]: recorded("gemini/music.json"),
      [musicUrl]: recorded("apimart/music-submitted.json"),
      [musicTaskUrl]: sequence("apimart/music-task-unknown.json", "apimart/music-task-completed.json"),
      "GET https://upload.apimart.ai/f/music/one.mp3": sound(mp3Of(61)),
      "GET https://upload.apimart.ai/f/music/two.mp3": sound(mp3Of(58)),
      ...routes,
    },
    now: () => new Date(2026, 9, 30, 14, 5, 0),
    pollIntervalMs: 1,
  };
}

let harness: Harness | undefined;
let settings: SettingsHarness | undefined;
afterEach(async () => {
  await harness?.close();
  await settings?.close();
  harness = undefined;
  settings = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => harness!.client.callTool({ name, arguments: args });
const generate = (args: Record<string, unknown> = {}) => call("generate_music", { prompt: "an upbeat song about coffee", ...args });

function outputOf(result: Awaited<ReturnType<typeof call>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

const bodyOf = async (request: Request | undefined) => (await request!.json()) as Record<string, any>;

describe("generate_music on Gemini", () => {
  test("saves the track with its lyrics, and passes the Model's own fields through", async () => {
    harness = await startHarness(setup());
    const output = outputOf(await generate({ name: "coffee.wav", provider_options: { response_format: { mime_type: "audio/wav" }, previous_interaction_id: "v1_earlier" } }));

    expect(await bodyOf(harness.requests[0])).toEqual({
      model: "lyria-4",
      input: [{ type: "text", text: "an upbeat song about coffee" }],
      response_format: { type: "audio", mime_type: "audio/wav" },
      previous_interaction_id: "v1_earlier",
    });
    expect(output).toMatchObject({ status: "completed", model: "lyria", provider_result_id: "v1_music0000000000" });
    expect(output).not.toHaveProperty("unchecked");
    expect(output.lyrics).toContain("## Verse");
    expect(output.files.map((file: string) => basename(file))).toEqual(["coffee.wav"]);
    expect(output.observed).toEqual([{ format: "wav", seconds: 0.01 }]);
    expect((await readFile(output.files[0])).subarray(0, 4).toString()).toBe("RIFF");
    expect(output).not.toHaveProperty("mismatch");

    const [job] = await readHistory(harness);
    expect(job).toMatchObject({ modality: "music", outcome: "completed", lyrics: output.lyrics, providerResultId: "v1_music0000000000" });
    expect(outputOf(await call("get_job", { job_id: output.job_id }))).toMatchObject({ lyrics: output.lyrics, provider_result_id: "v1_music0000000000", files: output.files });
  });

  test("checks the file format, and says so when nothing asked for one", async () => {
    harness = await startHarness(setup());
    expect(outputOf(await generate({ provider_options: { response_format: { mime_type: "audio/mp3" } } })).mismatch).toContain("mp3");
    expect(outputOf(await generate()).unchecked).toEqual(["format"]);

    const { models } = outputOf(await call("list_models", { model: "lyria" }));
    expect(JSON.stringify(models[0]).toLowerCase()).toContain("ignored");
    expect((await readEvidenceLines(harness))[0]).toMatchObject({ observed: [{ format: "wav" }] });
  });

  test("sends a sound and an image as what they are, in order", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "beat.wav"), wavOf(4));
    await writeFile(join(harness.cwd, "cover.png"), tinyPng);
    outputOf(await generate({ references: ["beat.wav", "cover.png"] }));

    const { input } = await bodyOf(harness.requests[0]);
    expect(input.map((part: any) => [part.type, part.mime_type])).toEqual([
      ["text", undefined],
      ["audio", "audio/wav"],
      ["image", "image/png"],
    ]);
    expect(input[1].data).toBe(wavOf(4).toString("base64"));
  });

  test("a reference that is neither a sound nor an image, such as a video, is refused before anything is sent", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "clip.mp4"), mp4Of(640, 360, 3));
    const result = await generate({ references: ["clip.mp4"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("is not a sound or image litevision recognises");
    expect(harness.requests).toHaveLength(0);
  });

  test("a prompt blocked for recitation fails as a refusal", async () => {
    harness = await startHarness(setup({ [interactionsUrl]: recorded("gemini/music-recitation.json", 400) }));
    const result = await generate();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("recitation");
    expect((await readHistory(harness))[0]).toMatchObject({ outcome: "failed", error: { kind: "refusal" } });
  });

  test("a rejected option comes back with the music Parameter Guide", async () => {
    harness = await startHarness(setup({ [interactionsUrl]: recorded("gemini/music-invalid-mime-type.json", 400) }));
    const result = await generate({ provider_options: { response_format: { mime_type: "audio/ogg" } } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("audio/ogg_opus");
    expect(textOf(result)).toContain("Lyria 4");
  });

  test("an answer without a track says what the Model wrote instead", async () => {
    harness = await startHarness(setup({ [interactionsUrl]: recorded("gemini/interaction-text-only.json") }));
    const result = await generate();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("with no music");
  });

  test("the response type, model and prompt stay litevision's", async () => {
    harness = await startHarness(setup());
    const result = await generate({ provider_options: { response_format: { type: "image" } } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("response_format.type");
    expect(harness.requests).toHaveLength(0);
  });
});

describe("generate_music on APIMart", () => {
  test("polls the music task and saves every track it made", async () => {
    harness = await startHarness(setup());
    const output = outputOf(await generate({ model: "songs", name: "coffee", provider_options: { version: "v6.1", instrumental: false } }));

    expect(await bodyOf(harness.requests[0])).toEqual({ model: "ai-music", prompt: "an upbeat song about coffee", version: "v6.1", instrumental: false });
    expect(output.files.map((file: string) => basename(file))).toEqual(["coffee-1.mp3", "coffee-2.mp3"]);
    expect(output.lyrics).toBe("[Verse]\nMorning light");
    expect(output.observed.map((facts: any) => [facts.format, Math.round(facts.seconds)])).toEqual([["mp3", 61], ["mp3", 58]]);
    expect(output).not.toHaveProperty("shortfall");
    expect((await readHistory(harness))[0]).toMatchObject({ cost: 0.12, modality: "music" });
  });

  test("Flow Music reads the prompt from sound_prompt", async () => {
    harness = await startHarness(setup());
    outputOf(await generate({ model: "flow", provider_options: { version: "lyria-4", length: 60 } }));
    expect(await bodyOf(harness.requests[0])).toEqual({ model: "flowmusic", sound_prompt: "an upbeat song about coffee", version: "lyria-4", length: 60 });
  });

  test("a track that cannot be downloaded leaves the others and a shortfall", async () => {
    harness = await startHarness(setup({ "GET https://upload.apimart.ai/f/music/two.mp3": () => new Response("gone", { status: 404 }) }));
    const output = outputOf(await generate({ model: "songs" }));
    expect(output.files).toHaveLength(1);
    expect(output.shortfall).toContain("Got 1 of 2 tracks");
  });

  test("a failed task fails the Job with the Provider's message", async () => {
    harness = await startHarness(setup({ [musicTaskUrl]: recorded("apimart/music-task-failed.json") }));
    const result = await generate({ model: "songs" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Music generation failed");
  });

  test("references are refused before anything is sent", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "beat.wav"), wavOf(4));
    const result = await generate({ model: "songs", references: ["beat.wav"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("takes no references");
    expect(harness.requests).toHaveLength(0);
  });

  test("get_job picks an interrupted music Job up again without submitting it twice", async () => {
    harness = await startHarness(setup());
    const record = {
      type: "job", id: "lost", createdAt: "2026-10-30T09:00:00.000Z", model: "songs", modality: "music", provider: "apimart", protocol: "apimart", modelId: "ai-music",
      prompt: "a song", parameters: { n: 1, references: [], providerOptions: {} }, durationMs: 0, files: [], outcome: "running", resume: { musicTaskId }, pid: await deadPid(),
    };
    await mkdir(harness.dirs.home, { recursive: true });
    await writeFile(join(harness.dirs.home, "jobs.jsonl"), JSON.stringify(record) + "\n");

    const output = outputOf(await call("get_job", { job_id: "lost" }));
    expect(output.status).toBe("completed");
    expect(output.files).toHaveLength(2);
    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });
});

describe("music beside the other Modalities", () => {
  test("list_models names the default music Model and shows its Parameter Guide and docs", async () => {
    harness = await startHarness(setup());
    expect(outputOf(await call("list_models"))).toMatchObject({ default_model: "nano-banana", default_music_model: "lyria" });
    const { models } = outputOf(await call("list_models", { model: "lyria" }));
    expect(models[0]).toMatchObject({ modality: "music", docs_url: "https://ai.google.dev/gemini-api/docs/music-generation" });
    expect(models[0].parameter_guide.parameters.map((parameter: any) => parameter.name)).toContain("previous_interaction_id");
    expect(harness.requests).toHaveLength(0);
  });

  test("a Model of another Modality is refused, naming the tool to use", async () => {
    harness = await startHarness(setup());
    const image = await generate({ model: "nano-banana" });
    expect(image.isError).toBe(true);
    expect(textOf(image)).toContain("generates images, not music. Use `generate_image`");
    const music = await call("generate_image", { prompt: "a fox", model: "lyria" });
    expect(textOf(music)).toContain("generates music, not images. Use `generate_music`");
  });

  test("a music Model on a Protocol that makes none is refused", async () => {
    harness = await startHarness(setup());
    const result = await generate({ model: "openai-music" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('makes no music in litevision');
  });

  test("a Comparison runs music Models together, and never beside an image Model", async () => {
    harness = await startHarness(setup());
    const { jobs } = outputOf(await call("generate_comparison", { variants: [{ prompt: "a song", model: "lyria" }, { prompt: "a song", model: "songs" }] }));
    expect(jobs.map((job: any) => [job.status, job.files.length])).toEqual([["completed", 1], ["completed", 2]]);

    const mixed = await call("generate_comparison", { variants: [{ prompt: "a song", model: "lyria" }, { prompt: "a song", model: "nano-banana" }] });
    expect(mixed.isError).toBe(true);
    expect(textOf(mixed)).toContain("one Modality at a time");
  });

  test("a saved track given to a later Job makes the first its Source Job", async () => {
    harness = await startHarness(setup());
    const first = outputOf(await generate());
    outputOf(await generate({ references: first.files }));
    expect(JSON.stringify((await readHistory(harness))[1])).toContain(first.job_id);
  });

  test("set_model adds a music Model and makes it the default", async () => {
    harness = await startHarness(setup());
    outputOf(await call("set_model", { alias: "lyria-new", provider: "gemini", model_id: "lyria-3.5", protocol: "gemini", modality: "music", default: true }));
    expect(outputOf(await call("list_models")).default_music_model).toBe("lyria-new");
  });

  test("the settings page sets the default music Model, and plays and lists a music Job", async () => {
    const { config, credentials } = setup();
    settings = await startSettingsHarness({ config, credentials });
    expect((await settings.send("PUT", "/api/default-music-model", { body: { alias: "songs" } })).json()).toEqual({ defaultMusicModel: "songs" });
    expect((await settings.send("PUT", "/api/default-music-model", { body: { alias: "nano-banana" } })).json().error).toContain("an image Model");

    const folder = join(settings.dirs.output, "2026-10-30");
    await mkdir(folder, { recursive: true });
    const file = join(folder, "song.wav");
    await writeFile(file, wavOf(4));
    await mkdir(settings.dirs.home, { recursive: true });
    const record = {
      type: "job", id: "song", createdAt: "2026-10-30T09:00:00.000Z", model: "lyria", modality: "music", provider: "gemini", protocol: "gemini", modelId: "lyria-4",
      prompt: "a song", parameters: { n: 1, references: [], providerOptions: {} }, durationMs: 1, files: [file], outcome: "completed", lyrics: "la la",
    };
    await writeFile(join(settings.dirs.home, "jobs.jsonl"), JSON.stringify(record) + "\n");
    const { jobs } = (await settings.send("GET", "/api/jobs?modality=music")).json();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "song", modality: "music", lyrics: "la la" });
    expect((await settings.send("GET", "/api/jobs?modality=image")).json().jobs).toHaveLength(0);
    const played = await settings.send("GET", `/api/jobs/song/files/0?token=${settings.token}`);
    expect(played.status).toBe(200);
    expect(played.headers).toMatchObject({ "content-type": "audio/wav", "content-length": "4044", "accept-ranges": "bytes" });

    // A player moves about in a track by asking for part of it.
    const range = (value: string) => settings!.send("GET", `/api/jobs/song/files/0?token=${settings!.token}`, { headers: { range: value } });
    const part = await range("bytes=4000-");
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 4000-4043/4044");
    expect(part.bytes).toHaveLength(44);
    expect((await range("bytes=9000-")).status).toBe(416);
  });
});
