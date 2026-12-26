import type { ParameterGuide } from "../parameter-guide.ts";

/** Written from Codex's image generation and pricing docs and its image tool's own declaration (Codex 0.180.0), and from live Jobs, on 2026-12-26. */
export const codexGuide: ParameterGuide = {
  family: "Codex image generation (GPT Image 2)",
  parameters: [
    {
      name: "transparent_background",
      values: "true, false.",
      default: "false",
      price: "not documented.",
    },
  ],
  sources: ["https://learn.chatgpt.com/docs/image-generation", "https://learn.chatgpt.com/docs/pricing"],
  checked: "2026-12-26",
  notes: [
    'There is no size, quality or format field, and one is rejected. Write the aspect ratio in the prompt ("landscape 16:9", "square 1:1"): it was followed in every Job tried. A pixel size is not: every image came out at about 1.5 megapixels (1536x1024, 1672x941, 1254x1254), as a PNG. For 2K, 4K or a set quality, use GPT Image on an API Provider.',
    "Nothing is billed per image: each one uses the ChatGPT plan's Codex limits, which the User's own Codex work shares. OpenAI says a turn with an image uses them 3-5 times faster than one without.",
    "Codex chooses the image model, GPT Image 2 according to its docs. One of its language models passes the prompt on, told to change nothing; a prompt it did change is reported as a mismatch.",
  ],
  shapeFields: [],
};
