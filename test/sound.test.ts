import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { startHarness, type Harness, type HarnessOptions, type Route } from "./harness.ts";
import { deadPid, mp3Of, mp4Of, readEvidenceLines, readHistory, recorded, sequence, textOf, tinyPng, wavOf } from "./helpers.ts";
import { startSettingsHarness, type SettingsHarness } from "./settings-harness.ts";

const base = "https://api.apimodels.app/v1";
const soundsUrl = `POST ${base}/audio/generations`;
const taskId = "cmy72hi6u14l7qq01e3hw8w9l";
const taskUrl = `GET ${base}/audio/generations?task_id=${taskId}`;
const soundUrl = `https://r2.apimodels.app/audio/${taskId}.mp3`;
const uploadUrl = `POST ${base}/files`;
const uploaded = "https://r2.apimodels.app/uploads/user0000000000000000000000/1797497435146_pojc7yb.png";

const sound = (bytes: Buffer): Route => () => new Response(new Uint8Array(bytes));

/** An APIMODELS Provider with its sound Models, `sfx` the default, beside an image, a video and a music Model. */
function setup(routes: HarnessOptions["routes"] = {}): HarnessOptions {
  return {
    config: {
      providers: [
        { id: "apimodels", baseUrl: base },
        { id: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
      ],
      models: [
        { alias: "sfx", provider: "apimodels", modelId: "eleven-sfx-v3", protocol: "apimodels", modality: "sound" },
        { alias: "kling-sfx", provider: "apimodels", modelId: "kling-sound-effects", protocol: "apimodels", modality: "sound" },
        { alias: "kling-foley", provider: "apimodels", modelId: "kling-video-to-audio", protocol: "apimodels", modality: "sound" },
        { alias: "seed-foley", provider: "apimodels", modelId: "seed-audio-1.5-video-to-audio", protocol: "apimodels", modality: "sound" },
        { alias: "lite", provider: "apimodels", modelId: "gpt-image-2-lite", protocol: "apimodels" },
        { alias: "lyria", provider: "gemini", modelId: "lyria-4", protocol: "gemini", modality: "music" },
        { alias: "gemini-sfx", provider: "gemini", modelId: "some-sfx", protocol: "gemini", modality: "sound" },
      ],
      defaultImageModel: "lite",
      defaultMusicModel: "lyria",
      defaultSoundModel: "sfx",
    },
    credentials: { apimodels: { apiKey: "sk-apimodels-0000secret0000" }, gemini: { apiKey: "AIza-test-0000secret0000" } },
    routes: {
      [soundsUrl]: recorded("apimodels/sound-submitted.json"),
      [taskUrl]: sequence("apimodels/sound-processing.json", "apimodels/sound-completed.json"),
      [`GET ${soundUrl}`]: sound(mp3Of(5)),
      [uploadUrl]: recorded("apimodels/upload.json"),
      ...routes,
    },
    now: () => new Date(2026, 11, 28, 14, 5, 0),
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
const generate = (args: Record<string, unknown> = {}) => call("generate_sound", { prompt: "a heavy wooden door creaks open, then slams shut", ...args });

function outputOf(result: Awaited<ReturnType<typeof call>>): Record<string, any> {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

const sentTo = (url: string) => harness!.requests.filter((request) => `${request.method} ${request.url}` === url);
const submitted = async () => (await sentTo(soundsUrl)[0]!.json()) as Record<string, any>;

describe("generate_sound on APIMODELS", () => {
  test("submits a task, polls it, saves the sound and records the cost", async () => {
    harness = await startHarness(setup());
    const output = outputOf(await generate({ name: "door", provider_options: { duration_seconds: 5, loop: true } }));

    expect(await submitted()).toEqual({ model: "eleven-sfx-v3", prompt: "a heavy wooden door creaks open, then slams shut", duration_seconds: 5, loop: true });
    expect(sentTo(soundsUrl)[0]!.headers.get("authorization")).toBe("Bearer sk-apimodels-0000secret0000");
    expect(output).toMatchObject({ status: "completed", model: "sfx" });
    expect(output.files.map((file: string) => basename(file))).toEqual(["door.mp3"]);
    expect(output.observed.map((facts: any) => [facts.format, Math.round(facts.seconds)])).toEqual([["mp3", 5]]);
    expect(Buffer.from(await readFile(output.files[0])).equals(mp3Of(5))).toBe(true);
    expect(output).not.toHaveProperty("mismatch");
    expect(output).not.toHaveProperty("lyrics");
    // ElevenLabs names no format field, so only the length was checked.
    expect(output.unchecked).toEqual(["format"]);

    expect((await readHistory(harness))[0]).toMatchObject({ modality: "sound", outcome: "completed", cost: 0.015 });
    expect(outputOf(await call("get_job", { job_id: output.job_id }))).toMatchObject({ status: "completed", files: output.files });
  });

  test("a sound of another length than asked for is a mismatch, and its option is Ignored", async () => {
    harness = await startHarness(setup());
    const output = outputOf(await generate({ provider_options: { duration_seconds: 12 } }));
    expect(output.mismatch).toContain("asked for 12 s");

    const { models } = outputOf(await call("list_models", { model: "sfx" }));
    expect(JSON.stringify(models[0]).toLowerCase()).toContain("ignored");
    expect((await readEvidenceLines(harness))[0]).toMatchObject({ observed: [{ format: "mp3" }] });
  });

  test("says the length went unchecked when the request names none", async () => {
    harness = await startHarness(setup());
    expect(outputOf(await generate()).unchecked).toEqual(["format", "length"]);
  });

  test("Kling reads its length as text, which is checked like a number", async () => {
    harness = await startHarness(setup());
    const output = outputOf(await generate({ model: "kling-sfx", provider_options: { duration: "5.0" } }));
    expect(await submitted()).toEqual({ model: "kling-sound-effects", prompt: "a heavy wooden door creaks open, then slams shut", duration: "5.0" });
    expect(output).not.toHaveProperty("mismatch");
  });

  test("uploads the video a sound is for, and sends Kling its link and the prompt in its own fields", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "clip.mp4"), mp4Of(640, 360, 5));
    outputOf(await generate({ model: "kling-foley", references: ["clip.mp4"], provider_options: { bgm_prompt: "none", asmr_mode: true } }));

    expect(sentTo(uploadUrl)).toHaveLength(1);
    expect(await submitted()).toEqual({
      model: "kling-video-to-audio",
      sound_effect_prompt: "a heavy wooden door creaks open, then slams shut",
      video_url: uploaded,
      bgm_prompt: "none",
      asmr_mode: true,
    });
    expect((await readHistory(harness))[0]).toMatchObject({ parameters: { references: [join(harness.cwd, "clip.mp4")] } });
  });

  test("sends Seed Audio the video and a voice recording, each in the list it reads them from", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "clip.mp4"), mp4Of(640, 360, 5));
    await writeFile(join(harness.cwd, "voice.wav"), wavOf(4));
    outputOf(await generate({ model: "seed-foley", references: ["voice.wav", "clip.mp4"], provider_options: { format: "mp3" } }));

    expect(sentTo(uploadUrl)).toHaveLength(2);
    expect(await submitted()).toEqual({
      model: "seed-audio-1.5-video-to-audio",
      prompt: "a heavy wooden door creaks open, then slams shut",
      video_urls: [uploaded],
      audio_urls: [uploaded],
      format: "mp3",
    });
  });

  test("a Reference the Model has no field for is refused before any upload", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "clip.mp4"), mp4Of(640, 360, 5));
    await writeFile(join(harness.cwd, "voice.wav"), wavOf(4));
    await writeFile(join(harness.cwd, "scene.png"), tinyPng);

    const none = await generate({ references: ["scene.png"] });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("eleven-sfx-v3 takes no references");

    const image = await generate({ model: "seed-foley", references: ["clip.mp4", "scene.png"] });
    expect(image.isError).toBe(true);
    expect(textOf(image)).toContain("seed-audio-1.5-video-to-audio has no field for an image");
    expect(textOf(image)).toContain("It reads a video and audio files");

    const audio = await generate({ model: "kling-foley", references: ["clip.mp4", "voice.wav"] });
    expect(audio.isError).toBe(true);
    expect(textOf(audio)).toContain("kling-video-to-audio has no field for an audio file");

    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });

  test("a Model whose video field holds one link is not sent two videos", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "one.mp4"), mp4Of(640, 360, 5));
    await writeFile(join(harness.cwd, "two.mp4"), mp4Of(640, 360, 4));
    const result = await generate({ model: "kling-foley", references: ["one.mp4", "two.mp4"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`video_url` holds one link");
    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });

  test("how many videos a list takes is left to the Provider", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "one.mp4"), mp4Of(640, 360, 5));
    await writeFile(join(harness.cwd, "two.mp4"), mp4Of(640, 360, 4));
    outputOf(await generate({ model: "seed-foley", references: ["one.mp4", "two.mp4"] }));
    expect(await submitted()).toMatchObject({ video_urls: [uploaded, uploaded] });
  });

  test("a model id litevision has no entry for is sent each kind of Reference in APIMODELS' own lists", async () => {
    const options = setup();
    (options.config as { models: unknown[] }).models.push({ alias: "seed-audio", provider: "apimodels", modelId: "seed-audio-1.5", protocol: "apimodels", modality: "sound" });
    harness = await startHarness(options);
    await writeFile(join(harness.cwd, "scene.png"), tinyPng);
    outputOf(await generate({ model: "seed-audio", references: ["scene.png"] }));
    expect(await submitted()).toEqual({ model: "seed-audio-1.5", prompt: "a heavy wooden door creaks open, then slams shut", image_urls: [uploaded] });
  });

  test("a reference litevision does not recognise is refused before anything is sent", async () => {
    harness = await startHarness(setup());
    await writeFile(join(harness.cwd, "notes.txt"), "not media");
    const result = await generate({ references: ["notes.txt"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("is not a video, audio file or image litevision recognises");
    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });

  test("the model, prompt and reference fields stay litevision's", async () => {
    harness = await startHarness(setup());
    const result = await generate({ model: "kling-foley", provider_options: { video_url: "https://example.com/clip.mp4" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`video_url`");
    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });

  test("a failed task fails the Job with the Provider's message", async () => {
    harness = await startHarness(setup({ [taskUrl]: recorded("apimodels/task-failed.json") }));
    const result = await generate();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("failed to download");
  });

  test("a rejected request comes back with the sound Parameter Guide", async () => {
    harness = await startHarness(setup({ [soundsUrl]: () => Response.json({ code: 400, msg: "duration_seconds must be between 0.5 and 30" }, { status: 400 }) }));
    const result = await generate({ provider_options: { duration_seconds: 90 } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("ElevenLabs Sound Effects v3");
    expect(textOf(result)).toContain("prompt_influence");
  });

  test("get_job picks an interrupted sound Job up again without submitting it twice", async () => {
    harness = await startHarness(setup());
    const record = {
      type: "job", id: "lost", createdAt: "2026-12-28T09:00:00.000Z", model: "sfx", modality: "sound", provider: "apimodels", protocol: "apimodels", modelId: "eleven-sfx-v3",
      prompt: "a door", parameters: { n: 1, references: [], providerOptions: {} }, durationMs: 0, files: [], outcome: "running", resume: { taskId }, pid: await deadPid(),
    };
    await mkdir(harness.dirs.home, { recursive: true });
    await writeFile(join(harness.dirs.home, "jobs.jsonl"), JSON.stringify(record) + "\n");

    const output = outputOf(await call("get_job", { job_id: "lost" }));
    expect(output.status).toBe("completed");
    expect(output.files).toHaveLength(1);
    expect(harness.requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });
});

describe("sound beside the other Modalities", () => {
  test("list_models names the default sound Model and shows its Parameter Guide and docs", async () => {
    harness = await startHarness(setup());
    expect(outputOf(await call("list_models"))).toMatchObject({ default_model: "lite", default_music_model: "lyria", default_sound_model: "sfx" });
    const { models } = outputOf(await call("list_models", { model: "kling-foley" }));
    expect(models[0]).toMatchObject({ modality: "sound", docs_url: "https://apimodels.app/docs/kling-audio" });
    expect(models[0].parameter_guide.parameters.map((parameter: any) => parameter.name)).toContain("bgm_prompt");
  });

  test("a Model of another Modality is refused, naming the tool to use", async () => {
    harness = await startHarness(setup());
    const music = await generate({ model: "lyria" });
    expect(music.isError).toBe(true);
    expect(textOf(music)).toContain("generates music, not sound effects. Use `generate_music`");
    const soundModel = await call("generate_music", { prompt: "a song", model: "sfx" });
    expect(textOf(soundModel)).toContain("generates sound effects, not music. Use `generate_sound`");
  });

  test("a sound Model on a Protocol that makes none is refused", async () => {
    harness = await startHarness(setup());
    const result = await generate({ model: "gemini-sfx" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("makes no sound effects in litevision");
  });

  test("a Comparison runs sound Models together, and never beside a music Model", async () => {
    harness = await startHarness(setup());
    const variants = [{ prompt: "a door slams", model: "sfx" }, { prompt: "a door slams", model: "kling-sfx", provider_options: { duration: "5.0" } }];
    const output = outputOf(await call("generate_comparison", { variants }));
    expect(output.modality).toBe("sound");
    expect(output.jobs.map((job: any) => [job.status, job.files.length])).toEqual([["completed", 1], ["completed", 1]]);

    const mixed = await call("generate_comparison", { variants: [{ prompt: "a door", model: "sfx" }, { prompt: "a song", model: "lyria" }] });
    expect(mixed.isError).toBe(true);
    expect(textOf(mixed)).toContain("one Modality at a time");
  });

  test("set_model adds a sound Model and makes it the default", async () => {
    harness = await startHarness(setup());
    outputOf(await call("set_model", { alias: "foley", provider: "apimodels", model_id: "kling-video-to-audio", protocol: "apimodels", modality: "sound", default: true }));
    expect(outputOf(await call("list_models")).default_sound_model).toBe("foley");
  });

  test("the settings page sets the default sound Model and lists a sound Job", async () => {
    const { config, credentials } = setup();
    settings = await startSettingsHarness({ config, credentials });
    expect((await settings.send("PUT", "/api/default-sound-model", { body: { alias: "kling-sfx" } })).json()).toEqual({ defaultSoundModel: "kling-sfx" });
    expect((await settings.send("PUT", "/api/default-sound-model", { body: { alias: "lyria" } })).json().error).toContain("a music Model");

    const folder = join(settings.dirs.output, "2026-12-28");
    await mkdir(folder, { recursive: true });
    const file = join(folder, "door.mp3");
    await writeFile(file, mp3Of(5));
    await mkdir(settings.dirs.home, { recursive: true });
    const record = {
      type: "job", id: "door", createdAt: "2026-12-28T09:00:00.000Z", model: "sfx", modality: "sound", provider: "apimodels", protocol: "apimodels", modelId: "eleven-sfx-v3",
      prompt: "a door", parameters: { n: 1, references: [], providerOptions: {} }, durationMs: 1, files: [file], outcome: "completed",
    };
    await writeFile(join(settings.dirs.home, "jobs.jsonl"), JSON.stringify(record) + "\n");
    const { jobs } = (await settings.send("GET", "/api/jobs?modality=sound")).json();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "door", modality: "sound" });
    expect((await settings.send("GET", "/api/jobs?modality=music")).json().jobs).toHaveLength(0);
    expect((await settings.send("GET", "/api/models")).json()).toMatchObject({ defaultSoundModel: "kling-sfx" });
  });
});
