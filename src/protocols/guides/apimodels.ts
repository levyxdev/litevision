import { guideFor, type GuideParameter, type ParameterGuide } from "../parameter-guide.ts";

/**
 * Written from APIMODELS' per-model docs pages and the prices in its public model list, checked 2026-12-17. Every
 * model reads its own subset of the request fields, so each family names its own (ADR 0010).
 */

const checked = "2026-12-17";
const page = (slug: string) => `https://apimodels.app/docs/${slug}`;
const models = "https://api.apimodels.app/v1/models";

const imageReferences = (count: string): GuideParameter => ({
  name: "image_urls",
  values: `${count}; litevision uploads \`references\` through APIMODELS' /files and fills this with the links.`,
  default: "none",
  price: "no effect.",
});

/** Why litevision does not send a count, whatever the docs say: see `submitTasks` in the apimodels Protocol. */
const oneTaskPerImage = (name: string, range: string): GuideParameter => ({
  name,
  values: `${range} in the docs; litevision sends one task per image instead, as \`n\` was not honoured in a live check.`,
  default: "1",
  price: "each image is billed.",
});

const outputFormat = (values: string): GuideParameter => ({
  name: "output_format",
  values,
  default: "jpeg for an opaque image, png for one with transparency",
  price: "no effect.",
});

const gptImage2: ParameterGuide = {
  family: "GPT Image 2 on APIMODELS",
  parameters: [
    {
      name: "aspect_ratio",
      values: "auto, 1:1, 2:3, 3:2, 4:5, 5:4, 4:3, 3:4, 16:9, 9:16, 21:9; 5:4 and 4:5 at 1K only. auto follows the reference when editing, else 1:1.",
      default: "auto",
      price: "no effect.",
    },
    { name: "resolution", values: "1K, 2K, 4K (gpt-image-2-lite: 1K only, about 1.5 MP).", default: "1K", price: "gpt-image-2: $0.025 / $0.03 / $0.05 per image; gpt-image-2-lite: $0.01." },
    outputFormat("png, jpeg, webp."),
    imageReferences("up to 16 images of at most 10 MB"),
    oneTaskPerImage("n", "1–10 on gpt-image-2-lite"),
  ],
  sources: [page("gpt-image-2"), page("gpt-image-2-lite"), models],
  checked,
  notes: ["quality is ignored on gpt-image-2-lite.", "A WIDTHxHEIGHT size would make the call synchronous; litevision always asks for a task."],
  shapeFields: ["aspect_ratio"],
  formatField: "output_format",
};

const gptQuality: GuideParameter = {
  name: "quality",
  values: "low, medium, high, xhigh, max, auto; auto or omitted is the model's default (flare medium, sunburst high).",
  default: "flare: medium; sunburst: high",
  price: "1K $0.01 / $0.02 / $0.03 / $0.05 / $0.08 from low to max; 2K $0.02–$0.15; 4K flare $0.02–$0.30, sunburst $0.02–$0.47.",
};

const gptImage25: ParameterGuide = {
  family: "GPT Image 2.5 on APIMODELS",
  parameters: [
    { name: "aspect_ratio", values: "a ratio up to 3:1, with resolution.", default: "the delivered image decides", price: "no effect." },
    { name: "resolution", values: "1K, 2K, 4K.", default: "1K", price: "with quality; billed by the delivered pixels (up to 1.7 MP is 1K, up to 4.6 MP 2K)." },
    gptQuality,
    { name: "background", values: "auto, opaque, transparent (a real alpha PNG).", default: "auto", price: "no effect." },
    outputFormat("png, jpeg, webp."),
    imageReferences("up to 16"),
    oneTaskPerImage("n", "any count, billed × n,"),
  ],
  sources: [page("gpt-image-2-5"), models],
  checked,
  notes: ["gpt-image-2.5 is an alias of gpt-image-2.5-flare.", "No mask: a request with one is refused."],
  shapeFields: ["aspect_ratio"],
  formatField: "output_format",
};

const gptImage26: ParameterGuide = {
  ...gptImage25,
  family: "GPT Image 2.6 on APIMODELS",
  parameters: [
    ...gptImage25.parameters.filter((parameter) => parameter.name !== "output_format" && parameter.name !== "n"),
    {
      name: "output_format",
      values: "png, jpeg, webp, gif, svg; svg is text-to-image only, one image.",
      default: "jpeg for an opaque image",
      price: "svg a flat $0.0315; gif, masks and transparent backgrounds billed per token.",
    },
    { name: "reasoning_effort", values: "low, medium, high.", default: "high", price: "not documented." },
    { name: "frame_count", values: "gif only: 2–16.", default: "9", price: "billed per token." },
    { name: "mask_url", values: "edit only: white is changed, black kept.", default: "none", price: "billed per token." },
    oneTaskPerImage("num_images", "1–10 (svg: 1)"),
  ],
  sources: [page("gpt-image-2-6"), models],
  notes: ["gpt-image-2.6 is an alias of gpt-image-2.6-flare.", "Also takes image_size, output_compression, frame_duration_ms and markup_image_url."],
};

const nanoBanana3: ParameterGuide = {
  family: "Nano Banana 3 on APIMODELS",
  parameters: [
    { name: "aspect_ratio", values: "auto, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 4:5, 5:4, 21:9, 4:1, 1:4, 8:1, 1:8.", default: "auto", price: "no effect." },
    { name: "resolution", values: "0.5K, 1K, 2K, 4K, 8K (8K at 16:9 is 10880x6120).", default: "1K", price: "$0.02 at 0.5K and 1K, $0.03 at 2K, $0.06 at 4K, $0.10 at 8K per image." },
    outputFormat("png, jpeg, webp, svg (an editable layered SVG)."),
    { name: "background", values: "auto, transparent (needs output_format png), opaque.", default: "auto", price: "no effect." },
    imageReferences("up to 14"),
    oneTaskPerImage("num_images", "1–4"),
  ],
  sources: [page("nano-banana-3"), models],
  checked,
  notes: ["gemini-nano-banana-3 and nanobanana-3 are aliases.", "Also does layer decomposition and mask inpainting; see the docs page."],
  shapeFields: ["aspect_ratio"],
  formatField: "output_format",
};

const geminiImage: ParameterGuide = {
  family: "Gemini image models on APIMODELS",
  parameters: [
    { name: "aspect_ratio", values: "auto, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3.", default: "auto", price: "no effect." },
    {
      name: "resolution",
      values: "1k, 2k, 4k; gemini-3.1-flash-lite-image takes 1k only.",
      default: "1k",
      price: "per model, from $0.02 (gemini-2.5-flash-image, flat) to $0.08 (gemini-3.1-flash-image-preview at 4k); see the model list.",
    },
    outputFormat("png, jpeg, webp; converted when needed, which adds no detail or transparency."),
    imageReferences("several"),
  ],
  sources: [page("gemini-image"), models],
  checked,
  notes: ["The docs name no count field."],
  shapeFields: ["aspect_ratio"],
  formatField: "output_format",
};

const seedreamRatios = "1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3, 5:4, 4:5, 21:9";

const seedream50: ParameterGuide = {
  family: "Seedream 5.0 on APIMODELS",
  parameters: [
    { name: "aspect_ratio", values: `${seedreamRatios}; without one, 5.0 Lite follows the first reference, else square.`, default: "1:1", price: "no effect." },
    {
      name: "size",
      values: "the tier: 1K or 2K (5.0 Lite also 4K); a 1K request returns a 2K image at the 1K price.",
      default: "2K",
      price: "Pro $0.03 / $0.06; Flash $0.03; Lite $0.025 / $0.03 / $0.04 per image.",
    },
    outputFormat("jpeg, png."),
    imageReferences("several, as links or data URIs"),
  ],
  sources: [page("doubao-seedream"), page("seedream-5-0-pro"), models],
  checked,
  notes: ["doubao-seedream-5-0-pro takes resolution (1K, 2K) for the tier on its own page; the shared page says size."],
  shapeFields: ["aspect_ratio"],
  formatField: "output_format",
};

const seedream55: ParameterGuide = {
  family: "Seedream 5.5 on APIMODELS",
  parameters: [
    { name: "aspect_ratio", values: `auto, ${seedreamRatios}, 9:21, 1:2, 2:1, 1:3, 3:1.`, default: "auto", price: "no effect." },
    { name: "resolution", values: "1K, 1.5K, 2K.", default: "2K", price: "$0.03 at 1K and 1.5K, $0.05 at 2K per image, plus $0.01 per reference image." },
    { name: "size", values: "exact WIDTHxHEIGHT, 921,600–4,624,220 pixels; overrides resolution and aspect_ratio.", default: "none", price: "by its tier." },
    { name: "background", values: "auto, transparent (PNG only), opaque.", default: "auto", price: "no effect." },
    outputFormat("jpeg, png."),
    imageReferences("1–10"),
  ],
  sources: [page("seedream-5-5"), models],
  checked,
  notes: ["seedream-5-5 and seedream-5.5 are aliases.", "layer_decomposition splits one reference into up to 100 layers; see the docs page."],
  shapeFields: ["size", "aspect_ratio"],
  formatField: "output_format",
};

const imageEntries = [
  { matches: /^gpt-image-2(-lite)?$/, guide: gptImage2 },
  { matches: /^gpt-image-2\.5(-flare|-sunburst)?$/, guide: gptImage25 },
  { matches: /^gpt-image-2\.6(-flare|-sunburst)?$/, guide: gptImage26 },
  { matches: /^(gemini-)?nano-?banana-3$/, guide: nanoBanana3 },
  { matches: /^gemini-[\d.]+-(flash|pro|flash-lite)-image/, guide: geminiImage },
  { matches: /^(doubao-seedream-5-5|seedream-5[.-]5)$/, guide: seedream55 },
  { matches: /^doubao-seedream-5-0/, guide: seedream50 },
];

const frames = (note: string): GuideParameter => ({
  name: "first_frame_url",
  values: `litevision fills it, and last_frame_url, from \`first_frame\` and \`last_frame\`. ${note}`,
  default: "none",
  price: "no effect.",
});

const videoReferences = (count: string, name = "reference_image_urls"): GuideParameter => ({
  name,
  values: `${count}; litevision fills it from \`references\`.`,
  default: "none",
  price: "not documented.",
});

const kling40: ParameterGuide = {
  family: "Kling 4.0 on APIMODELS",
  parameters: [
    { name: "duration", values: "3–30 whole seconds.", default: "5", price: "billed per second of video." },
    { name: "resolution", values: "720p, 1080p.", default: "720p", price: "kling-4.0: $0.157 per second at 720p, $0.235 at 1080p; kling-4.0-flash: $0.094 at 720p." },
    { name: "aspect_ratio", values: "auto, 16:9, 9:16, 1:1, 21:9.", default: "follows the references, else 16:9", price: "no effect." },
    frames("Keyframe clips follow the first frame's shape."),
    videoReferences("up to 10, cited in the prompt as @image_1 onward"),
  ],
  sources: [page("kling-4-0"), models],
  checked,
  notes: ["kling-4-0 and kling-v4 are aliases."],
  shapeFields: ["aspect_ratio"],
  durationField: "duration",
};

const kling45: ParameterGuide = {
  family: "Kling 4.5 on APIMODELS",
  parameters: [
    { name: "duration", values: "3–45 whole seconds, or auto.", default: "5", price: "billed per second of video; auto reserves 45 s and settles on what is delivered." },
    { name: "resolution", values: "480p (sample), 1080p (final).", default: "1080p", price: "$0.065 per second at 480p, $0.25 at 1080p (regular rates)." },
    { name: "aspect_ratio", values: "16:9, 9:16, 1:1, 4:3, 3:4, 21:9, adaptive; text-to-video only.", default: "16:9", price: "no effect." },
    frames("A last frame needs a first frame; image-to-video takes the first frame's ratio."),
  ],
  sources: [page("kling-4-5"), models],
  checked,
  notes: ["Takes no reference images and no source video: only frames.", "Do not send the legacy mode (std/pro)."],
  shapeFields: ["aspect_ratio"],
  durationField: "duration",
};

const seedance25: ParameterGuide = {
  family: "Seedance 2.5 on APIMODELS",
  parameters: [
    { name: "duration", values: "4–30 seconds, or -1 for the model to choose.", default: "not documented", price: "billed per second of video." },
    { name: "resolution", values: "480p, 720p, 1080p (HEVC).", default: "720p", price: "$0.120 / $0.270 / $0.669 per second; seedance-2.5-flash $0.091 / $0.195 at 480p / 720p." },
    { name: "aspect_ratio", values: "21:9, 16:9, 4:3, 1:1, 3:4, 9:16, adaptive; with frames, adaptive only.", default: "adaptive", price: "no effect." },
    { name: "generate_audio", values: "true, false.", default: "true", price: "not documented." },
    frames("A last frame needs a first frame."),
    videoReferences("up to 30, cited in the prompt in order"),
  ],
  sources: [page("seedance-2-5"), models],
  checked,
  notes: ["seedance-2-5 and doubao-seedance-2-5-260628 are aliases.", "Also edits and extends videos, which litevision does not send."],
  shapeFields: ["aspect_ratio"],
  durationField: "duration",
};

const veo31Lite: ParameterGuide = {
  family: "Veo 3.1 Lite on APIMODELS",
  parameters: [
    { name: "resolution", values: "720p, 1080p.", default: "720p", price: "$0.12 per clip at 720p ($0.08 from a first frame), $0.16 at 1080p." },
    { name: "aspect_ratio", values: "16:9, 9:16.", default: "16:9", price: "no effect." },
    frames(""),
    videoReferences("1–3, not with frames"),
  ],
  sources: [page("google-veo"), models],
  checked,
  notes: ["Every clip is 8 seconds, with audio; there is no duration field."],
  shapeFields: ["aspect_ratio"],
};

const minimaxH3Lite: ParameterGuide = {
  family: "MiniMax H3 Lite on APIMODELS",
  parameters: [
    { name: "duration", values: "any whole number of seconds, 1–15.", default: "5", price: "billed per second of video." },
    { name: "resolution", values: "480p, 768p.", default: "768p", price: "$0.01 per second at 480p, $0.02 at 768p." },
    { name: "aspect_ratio", values: "16:9, 9:16 (also accepted as ratio).", default: "16:9", price: "no effect." },
    frames("Both or neither, and not with references; a first frame alone counts as one reference image."),
    videoReferences("up to 9, free", "images"),
    { name: "audio_list", values: "up to 3 sound links that drive voice and lip movement; needs at least one reference image.", default: "none", price: "free." },
  ],
  sources: [page("minimax-h3-lite"), models],
  checked,
  notes: ["Takes no source video: a request with video_list gets a 400."],
  shapeFields: ["aspect_ratio", "ratio"],
  durationField: "duration",
  referencesField: "images",
};

const minimaxH3: ParameterGuide = {
  family: "MiniMax H3 on APIMODELS",
  parameters: [
    { name: "duration", values: "any whole number of seconds, 5–15; required.", default: "none: the Provider refuses a request without it", price: "billed per second of video." },
    { name: "resolution", values: "768p, 2k.", default: "2k", price: "$0.097 per second at 768p, $0.145 at 2k." },
    {
      name: "aspect_ratio",
      values: "21:9, 16:9, 4:3, 1:1, 3:4, 9:16, adaptive (also accepted as ratio); a prompt alone needs a ratio other than adaptive.",
      default: "adaptive, which follows the reference image",
      price: "no effect.",
    },
    videoReferences("up to 9; the first 5 free, then $0.054 each", "images"),
    { name: "audio_list", values: "up to 3 sound links.", default: "none", price: "free." },
  ],
  sources: [page("minimax-h3"), models],
  checked,
  notes: ["hailuo-h3 is an alias.", "Its docs list no first_frame_url or last_frame_url: send the start image as a reference instead.", "Also takes source videos (video_list), which litevision does not send."],
  shapeFields: ["aspect_ratio", "ratio"],
  durationField: "duration",
  referencesField: "images",
};

const grokImagineVideo = (lite: boolean): ParameterGuide => ({
  family: `Grok Imagine Video 1.5${lite ? " Lite" : ""} on APIMODELS`,
  parameters: [
    { name: "duration", values: "any whole number of seconds, 1–15.", default: "10", price: "billed per second of video." },
    {
      name: "resolution",
      values: lite ? "480p, 720p, 1080p (upscaled from 720p)." : "480p, 720p, 1080p (from a prompt or a single image only).",
      default: "720p",
      price: lite ? "$0.01 per second at 480p, $0.015 at 720p, $0.10 at 1080p." : "$0.03 per second at 480p, $0.04 at 720p, $0.08 at 1080p.",
    },
    {
      name: "aspect_ratio",
      values: lite ? "16:9, 9:16, 1:1, 3:2, 2:3, 4:3, 3:4, 21:9, 5:2." : "16:9, 9:16, 1:1, 3:2, 2:3.",
      default: "16:9; with a single image left out, the image's own",
      price: "no effect.",
    },
    videoReferences(lite ? "at most 1, which the clip starts from" : "up to 7, or exactly 1 at 1080p, which the clip then starts from", "images"),
  ],
  sources: [page("grok-imagine-video"), models],
  checked,
  notes: ["Its docs list no first_frame_url or last_frame_url: send the start image as a reference instead.", "Makes its own sound track; takes no source video."],
  shapeFields: ["aspect_ratio"],
  durationField: "duration",
  referencesField: "images",
});

const videoEntries = [
  { matches: /^kling-(4\.0|4-0|v4)(-flash)?$/, guide: kling40 },
  { matches: /^kling-(4\.5|4-5|v4\.5|v4-5)(-preview)?$/, guide: kling45 },
  { matches: /^(seedance-2[.-]5(-flash|-official)?|doubao-seedance-2-5)/, guide: seedance25 },
  { matches: /^veo-3\.1-lite$/, guide: veo31Lite },
  { matches: /^minimax-h3-lite$/, guide: minimaxH3Lite },
  { matches: /^(minimax|hailuo)-h3$/, guide: minimaxH3 },
  { matches: /^grok-imagine-video-1\.5$/, guide: grokImagineVideo(false) },
  { matches: /^grok-imagine-video-1\.5-lite$/, guide: grokImagineVideo(true) },
];

/** The sound entries were written from the audio docs pages and one live task on each model, checked 2026-12-28. */
const soundChecked = "2026-12-28";

const soundVideo = (field: string, limits: string): GuideParameter => ({
  name: field,
  values: `${limits}; litevision uploads the video in \`references\` through APIMODELS' /files and fills this with its link.`,
  default: "none",
  price: "see the other fields.",
});

const elevenSfx: ParameterGuide = {
  family: "ElevenLabs Sound Effects v3 on APIMODELS",
  parameters: [
    { name: "duration_seconds", values: "0.5–30.", default: "5 seconds are made and billed", price: "$0.003 per requested second." },
    { name: "loop", values: "true makes a seamless loop.", default: "false", price: "no effect." },
    { name: "prompt_influence", values: "0–1; higher follows the prompt more closely.", default: "0.3", price: "no effect." },
  ],
  sources: [page("audio"), models],
  checked: soundChecked,
  notes: [
    "The prompt may be at most 450 characters; a longer one is rejected and nothing is charged.",
    "Several sounds in a row in one prompt work; an exact count such as \"knock four times\" is not always followed.",
    "The result is an MP3 at 44.1 kHz in stereo; the docs name no format field.",
    "Takes no references.",
  ],
  shapeFields: [],
  durationField: "duration_seconds",
};

const klingSoundEffects: ParameterGuide = {
  family: "Kling Sound Effects on APIMODELS",
  parameters: [
    { name: "duration", values: 'required, as text with one decimal: "3.0" to "10.0".', default: "none: a request without it is rejected", price: "no effect: $0.044 per call." },
  ],
  sources: [page("kling-audio"), models],
  checked: soundChecked,
  notes: ["Takes no references.", "The result is an MP3 at 44.1 kHz in mono."],
  shapeFields: [],
  durationField: "duration",
};

const klingVideoToAudio: ParameterGuide = {
  family: "Kling Video to Audio on APIMODELS",
  parameters: [
    soundVideo("video_url", "one MP4 or MOV of 3–20 seconds, at most 100 MB"),
    { name: "video_id", values: "the id of a Kling video made in the last 30 days, instead of a video in `references`.", default: "none", price: "no effect." },
    { name: "bgm_prompt", values: "text: the background music to add under the sound effects.", default: "none", price: "no effect." },
    { name: "asmr_mode", values: "true brings out detail sounds.", default: "false", price: "no effect." },
  ],
  sources: [page("kling-audio"), models],
  checked: soundChecked,
  notes: [
    "litevision sends the prompt as `sound_effect_prompt`, the field this model reads it from.",
    "Reads one video from `references` and nothing else.",
    "The sound is as long as the video: an MP3 at 44.1 kHz in stereo. $0.044 per call.",
  ],
  shapeFields: [],
};

const seedVideoToAudio: ParameterGuide = {
  family: "Seed Audio 1.5 Video to Audio on APIMODELS",
  parameters: [
    soundVideo("video_urls", "exactly one MP4 or MOV of 4–360 seconds, 12–60 fps, about 640×640 to 1920×1080"),
    { name: "audio_urls", values: "up to 6 voice recordings of 2–30 seconds, WAV or MP3, from the audio files in `references`; the prompt names them, e.g. \"voice 1 says\".", default: "none", price: "no effect." },
    { name: "return_video", values: "true returns the video with the sound in it instead of the sound alone.", default: "false", price: "no effect." },
    { name: "subtitles", values: "true also makes subtitle files. The docs put their links apart from the result links, where litevision does not read them, so they are not saved; not tried.", default: "false", price: "not documented." },
    { name: "format", values: "mp3, wav.", default: "mp3", price: "no effect." },
    { name: "sample_rate", values: "8000, 16000, 24000, 32000, 44100, 48000.", default: "the Provider picks", price: "no effect." },
    { name: "speech_rate", values: "-50 to 100; 0 is normal.", default: "0", price: "no effect." },
    { name: "loudness_rate", values: "-50 to 100; 0 is normal.", default: "0", price: "no effect." },
    { name: "pitch_rate", values: "-12 to 12.", default: "0", price: "no effect." },
  ],
  sources: [page("seed-audio"), models],
  checked: soundChecked,
  notes: [
    "Reads one video and voice recordings from `references`, and no image.",
    "Makes sound effects, ambience and, for lines quoted in the prompt, speech. $0.018 per second of video; the whole video's length is held when the task is made.",
    "The sound is as long as the video: an MP3 at 44.1 kHz in stereo unless `format` or `sample_rate` say otherwise. Results are deleted after 7 days; litevision downloads them at once.",
  ],
  shapeFields: [],
  formatField: "format",
};

const soundEntries = [
  { matches: /^eleven-sfx-v3$/, guide: elevenSfx },
  { matches: /^kling-sound-effects$/, guide: klingSoundEffects },
  { matches: /^kling-video-to-audio$/, guide: klingVideoToAudio },
  { matches: /^seed-audio-1\.5-video-to-audio$/, guide: seedVideoToAudio },
];

const entries = { image: imageEntries, video: videoEntries, sound: soundEntries };

export const apimodelsGuide = (modelId: string, modality: "image" | "video" | "sound"): ParameterGuide | undefined =>
  guideFor(entries[modality], modelId);
