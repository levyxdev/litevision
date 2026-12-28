import { describe, expect, test } from "bun:test";
import { parseCommand, usage } from "../src/cli.ts";

describe("parseCommand", () => {
  test("starts the MCP server with no command", () => {
    expect(parseCommand([])).toEqual({ kind: "serve" });
  });

  test("starts the settings page with `settings`", () => {
    expect(parseCommand(["settings"])).toEqual({ kind: "settings" });
  });

  test("prints usage for --help", () => {
    expect(parseCommand(["--help"])).toEqual({ kind: "exit", code: 0, output: usage });
  });

  test("rejects an unknown command", () => {
    const result = parseCommand(["nope"]);
    expect(result).toMatchObject({ kind: "exit", code: 1 });
    expect(result.kind === "exit" && result.output).toContain("Unknown command: nope");
  });
});

describe("provider set and model set", () => {
  test("read a Provider and a Model with every field", () => {
    expect(parseCommand(["provider", "set", "openai", "--base-url", "https://api.openai.com/v1"])).toEqual({
      kind: "provider",
      setting: { id: "openai", baseUrl: "https://api.openai.com/v1" },
    });
    expect(
      parseCommand(["model", "set", "h3", "--provider", "apimodels", "--model-id", "minimax-h3-lite", "--protocol", "apimodels", "--modality", "video", "--default", "--notes", "slow", "--standing-options", '{"generate_audio":true}']),
    ).toEqual({
      kind: "model",
      setting: { alias: "h3", provider: "apimodels", modelId: "minimax-h3-lite", protocol: "apimodels", modality: "video", default: true, notes: "slow", standingOptions: { generate_audio: true } },
    });
  });

  test("refuse what they cannot read, saying what is wrong", () => {
    const refusals: Array<[string[], string]> = [
      [["provider", "set", "openai"], "--base-url"],
      [["provider", "add", "openai"], "Unknown provider command: add"],
      [["model", "set"], "Name the Model's Alias"],
      [["model", "set", "gpt-image", "--size", "1024"], "Unknown option for model set: --size"],
      [["model", "set", "gpt-image", "--provider"], "--provider needs a value."],
      [["model", "set", "gpt-image", "--modality", "gif"], "--modality is image, video, music or sound."],
      [["model", "set", "gpt-image", "--standing-options", "[1]"], "--standing-options takes a JSON object."],
      [["model", "set", "gpt-image", "--standing-options", "{"], "--standing-options takes a JSON object."],
    ];
    for (const [argv, problem] of refusals) {
      const result = parseCommand(argv);
      expect(result).toMatchObject({ kind: "exit", code: 1 });
      expect(result.kind === "exit" && result.output).toContain(problem);
    }
  });
});
