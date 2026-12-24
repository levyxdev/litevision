import { guideFor, type ParameterGuide } from "../parameter-guide.ts";
import { googleTierSizes, nanoBanana3TierSizes } from "./google-sizes.ts";

/** Written from Google's image generation guide, Interactions API reference, model pages and pricing, checked 2026-11-05; Nano Banana 3 on 2026-12-12. */

const checked = "2026-11-05";

const sources = [
  "https://ai.google.dev/gemini-api/docs/image-generation",
  "https://aistudio.google.com/api-reference/interactions-api/create-interaction",
  "https://ai.google.dev/gemini-api/docs/pricing",
];

const tenRatios = "1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9";
const fourteenRatios = `${tenRatios}, 1:4, 4:1, 1:8, 8:1`;

const ratio = (ratios: string) => ({
  name: "response_format.aspect_ratio",
  values: `${ratios}.`,
  default: "the shape of the input image, else 1:1",
  price: "no effect: every ratio of a tier costs the same.",
});

const mimeType = { name: "response_format.mime_type", values: "image/jpeg.", default: "the Provider picks", price: "no effect." };

const imageSize = (values: string, price: string) => ({
  name: "response_format.image_size",
  values: `${values} Uppercase K: a lowercase 1k is rejected.`,
  default: "1K",
  price,
});

const shape = ["response_format.aspect_ratio"];

const nanoBanana3: ParameterGuide = {
  family: "Nano Banana 3 (gemini-nano-banana-3)",
  parameters: [
    ratio(fourteenRatios),
    imageSize("1K, 2K, 4K, 8K (16:9: 1344x756, 2720x1530, 5440x3060, 10880x6120). An SVG takes 1K or 2K.", "about $0.034 at 1K, $0.050 at 2K, $0.113 at 4K, $0.340 at 8K ($30 per 1M image tokens)."),
    { ...mimeType, values: "image/png, image/jpeg. Leave it out for an SVG.", default: "image/png when the background is transparent, else image/jpeg" },
    { name: "response_format.background", values: "auto, transparent, opaque (transparent not with image/jpeg).", default: "auto", price: "no effect." },
    { name: "generation_config.thinking_level", values: "minimal, medium, high.", default: "medium", price: "thinking bills as text output, $7.50 per 1M tokens." },
    {
      name: "generation_config.image_config.task",
      values:
        "svg_layering: makes an SVG with editable text and layers, from the prompt or a PNG, JPEG or WebP reference; its detailed parts are pictures embedded in the SVG, not paths. upscale: enlarges the references to image_size, 2K, 4K or 8K.",
      default: "none: an ordinary image",
      price: "svg_layering: each picture embedded in the SVG bills as an image, its text and markup as text output.",
    },
  ],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3", "https://docs.cloud.google.com/gemini/platform/models/capabilities/svg-layering"],
  checked: "2026-12-12",
  notes: [
    "Up to 14 reference images. An SVG reference works for an ordinary image, though Google's docs do not list it (tried 2026-12-11).",
    "litevision keeps one image per request: of an SVG and its flattened PNG preview, the SVG.",
  ],
  shapeFields: shape,
  tierSizes: nanoBanana3TierSizes,
};

const nanoBanana21: ParameterGuide = {
  family: "Nano Banana 2.1 (gemini-nano-banana-2.1)",
  parameters: [
    ratio(fourteenRatios),
    imageSize("1K, 2K, 4K (16:9: 1376x768, 2752x1536, 5504x3072).", "about $0.034 at 1K, $0.050 at 2K, $0.113 at 4K ($30 per 1M image tokens)."),
    mimeType,
  ],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-2.1"],
  checked,
  notes: ["4K tokens: the image guide says 2520, the pricing page 3780 ($0.113); the price above follows the pricing page."],
  shapeFields: shape,
  // Only 16:9's sizes are documented for this model.
  tierSizes: googleTierSizes(["1K", "2K", "4K"], ["16:9"]),
};

const flash31: ParameterGuide = {
  family: "Nano Banana 2 (gemini-3.1-flash-image)",
  parameters: [
    ratio(fourteenRatios),
    imageSize("512, 1K, 2K, 4K (16:9: 688x384, 1376x768, 2752x1536, 5504x3072).", "about $0.045 at 512, $0.067 at 1K, $0.101 at 2K, $0.151 at 4K."),
    mimeType,
  ],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-image"],
  checked,
  notes: [
    'The small tier\'s value is "512" (the guide also calls it 0.5K).',
    "The guide prints 21:9 at 512 as 792x168, which is not 21:9; probably 792x336.",
  ],
  shapeFields: shape,
  tierSizes: googleTierSizes(["512", "1K", "2K", "4K"]),
};

const flashLite31: ParameterGuide = {
  family: "Nano Banana 2 Lite (gemini-3.1-flash-lite-image)",
  parameters: [ratio(tenRatios), imageSize("1K only; 2K and 4K are not supported.", "about $0.034 per image."), mimeType],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite-image"],
  checked,
  notes: ['The model page speaks of "14 aspect ratios" but lists the 10 above.', "Not optimized for several reference images."],
  shapeFields: shape,
};

const pro3: ParameterGuide = {
  family: "Nano Banana Pro (gemini-3-pro-image)",
  parameters: [
    ratio(tenRatios),
    imageSize("1K, 2K, 4K (16:9: 1376x768, 2752x1536, 5504x3072).", "about $0.134 at 1K, the same at 2K, $0.24 at 4K."),
    mimeType,
  ],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-3-pro-image"],
  checked,
  notes: ["Up to 14 reference images, 5 of them with high fidelity."],
  shapeFields: shape,
  tierSizes: googleTierSizes(["1K", "2K", "4K"], tenRatios.split(", ")),
};

const flash25: ParameterGuide = {
  family: "Nano Banana (gemini-2.5-flash-image)",
  parameters: [
    { ...ratio(tenRatios), values: `${tenRatios}; one size each (16:9 is 1344x768).` },
    mimeType,
  ],
  sources: [...sources, "https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-image"],
  checked,
  notes: ["Takes no image_size. Works best with up to 3 reference images.", "Costs $0.039 per image."],
  shapeFields: shape,
};

const entries = [
  { matches: /gemini-nano-banana-3(?![.\d])/, guide: nanoBanana3 },
  { matches: /gemini-nano-banana-2\.1/, guide: nanoBanana21 },
  { matches: /gemini-3\.1-flash-lite-image/, guide: flashLite31 },
  { matches: /gemini-3\.1-flash-image/, guide: flash31 },
  { matches: /gemini-3-pro-image/, guide: pro3 },
  { matches: /gemini-2\.5-flash-image/, guide: flash25 },
];

export const geminiGuide = (modelId: string): ParameterGuide | undefined => guideFor(entries, modelId);

/** Written from Google's music generation guide, model pages and pricing, checked 2026-12-23. */
const musicChecked = "2026-12-23";

const musicSources = [
  "https://ai.google.dev/gemini-api/docs/music-generation",
  "https://ai.google.dev/gemini-api/docs/lyria-prompt-guide",
  "https://ai.google.dev/gemini-api/docs/pricing",
];

const musicNotes = [
  "Tempo, key, mood, structure, language, custom lyrics and \"instrumental only\" have no fields: write them in the prompt, lyrics under [Verse], [Chorus] and [Bridge] tags.",
  "A prompt that imitates an artist or an existing song, or quotes existing lyrics, may be blocked; describe the style instead. A blocked request is not billed.",
];

const lyria4: ParameterGuide = {
  family: "Lyria 4 (lyria-4)",
  parameters: [
    { name: "response_format.mime_type", values: "audio/mp3, audio/wav (48 kHz stereo).", default: "MP3 at 192 kbit/s", price: "no effect." },
    {
      name: "previous_interaction_id",
      values:
        "the provider_result_id of an earlier lyria-4 Job: the prompt then says what to change in that song, such as a time span, a named section, the lyrics or one instrument, or how to extend it.",
      default: "none: a new song",
      price: "each edit costs as much as a new song.",
    },
  ],
  sources: [...musicSources, "https://ai.google.dev/gemini-api/docs/models/lyria-4"],
  checked: musicChecked,
  notes: [
    "$0.10 per request. Songs run from about 45 seconds to 5 minutes; say the length in the prompt, e.g. \"a 90-second song\".",
    ...musicNotes,
    "References: one instrumental MP3 or WAV, 3 seconds to about 5 minutes, with no voice in it; no images. The prompt says whether to take only its style or to build on it.",
    "Takes no system_instruction or thinking options.",
  ],
  shapeFields: [],
};

const lyria3 = (family: string, model: string, mimeTypes: string, notes: string[]): ParameterGuide => ({
  family,
  parameters: [{ name: "response_format.mime_type", values: mimeTypes, default: "MP3", price: "no effect." }],
  sources: [...musicSources, `https://ai.google.dev/gemini-api/docs/models/${model}`],
  checked: musicChecked,
  notes: [...notes, ...musicNotes, "References: up to 10 images, which the music follows; no sounds. It cannot edit an earlier song."],
  shapeFields: [],
});

const musicEntries = [
  { matches: /^lyria-4/, guide: lyria4 },
  {
    matches: /^lyria-3\.5/,
    guide: lyria3("Lyria 3.5 (lyria-3.5)", "lyria-3.5", "audio/mp3, audio/wav (44.1 kHz stereo).", [
      "$0.08 per song. Songs run up to about 3 minutes; say the length in the prompt.",
    ]),
  },
  {
    matches: /^lyria-3-clip/,
    guide: lyria3("Lyria 3 Clip (lyria-3-clip-preview)", "lyria-3-clip-preview", "audio/mp3 (44.1 kHz stereo).", ["$0.04 per clip, always 30 seconds."]),
  },
  {
    matches: /^lyria-3-pro/,
    guide: lyria3("Lyria 3 Pro (lyria-3-pro-preview)", "lyria-3-pro-preview", "audio/mp3 (44.1 kHz stereo).", [
      "$0.08 per song. Google recommends lyria-4 or lyria-3.5 instead.",
    ]),
  },
];

export const geminiMusicGuide = (modelId: string): ParameterGuide | undefined => guideFor(musicEntries, modelId);
