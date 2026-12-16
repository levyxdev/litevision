import type { Config } from "./config.ts";
import { isLocalModel, localProviderId } from "./local/provider.ts";

/**
 * The lines of a Claude Code environment's setup script that set litevision's configuration up again on a fresh
 * machine (ADR 0018): its Providers and Models, Model Notes and Standing Options included, as `litevision` commands
 * that change nothing when run again. Credentials stay with the platform; local Models stay on the User's machine.
 */

/** The longest line Claude Code accepts in a setup script, in bytes. */
const maxLineBytes = 200;

/**
 * How the setup script runs litevision, as the MCP server is run. A failed command never stops the session: Claude
 * Code does not start one whose setup script failed.
 */
const litevisionFunction = `litevision() { npx -y litevision@latest "$@" || echo "litevision setup failed: $1 $2 $3" >&2; }`;

/** Marks litevision's lines, so the Agent can find and replace them in a script that does other things too. */
const setupScriptStart = "# litevision configuration: replace these lines with litevision's latest setup_script";
const setupScriptEnd = "# end of litevision configuration";

export function setupScript(config: Config): string {
  const lines = [setupScriptStart, litevisionFunction];
  for (const provider of config.providers) {
    if (provider.id === localProviderId || provider.baseUrl === undefined) continue;
    lines.push(...command(["provider", "set", userValue(provider.id), "--base-url", userValue(provider.baseUrl)]));
  }
  for (const model of config.models) {
    if (isLocalModel(model)) continue;
    const isDefault = config[model.modality === "video" ? "defaultVideoModel" : "defaultImageModel"] === model.alias;
    lines.push(
      ...command([
        "model",
        "set",
        userValue(model.alias),
        "--provider",
        userValue(model.provider),
        "--model-id",
        userValue(model.modelId),
        "--protocol",
        userValue(model.protocol),
        "--modality",
        model.modality,
        ...(isDefault ? ["--default"] : []),
      ]),
    );
    if (model.notes) lines.push(...command(["model", "set", userValue(model.alias), "--notes", userValue(model.notes)]));
    if (model.standingOptions && Object.keys(model.standingOptions).length > 0) {
      lines.push(...command(["model", "set", userValue(model.alias), "--standing-options", userValue(JSON.stringify(model.standingOptions))]));
    }
  }
  lines.push(setupScriptEnd);
  return lines.join("\n");
}

/** An argument the User chose, quoted for the shell; anything else is a word litevision wrote. */
interface UserValue {
  value: string;
}
const userValue = (text: string): UserValue => ({ value: text });
type Word = string | UserValue;

/**
 * One litevision command, in lines of at most {@link maxLineBytes}. A value too long for its line is built up first in
 * a shell variable, a piece per line, and the command passes the variable.
 */
function command(args: Word[]): string[] {
  const before: string[] = [];
  const words = args.map((arg) => (typeof arg === "string" ? arg : quote(arg.value)));
  const line = () => `litevision ${words.join(" ")}`;
  let variables = 0;
  while (Buffer.byteLength(line()) > maxLineBytes) {
    const longest = args.reduce<number | undefined>((best, arg, index) => {
      if (typeof arg === "string" || words[index]!.startsWith('"$')) return best;
      return best === undefined || words[index]!.length > words[best]!.length ? index : best;
    }, undefined);
    if (longest === undefined) break;
    const name = `litevision_value${++variables}`;
    before.push(...assignInPieces(name, (args[longest] as UserValue).value));
    words[longest] = `"$${name}"`;
  }
  return [...before, line()];
}

/** `name='…'` then `name+='…'` lines, each within {@link maxLineBytes}. */
function assignInPieces(name: string, text: string): string[] {
  const lines: string[] = [];
  let piece = "";
  const emit = () => {
    lines.push(`${name}${lines.length === 0 ? "=" : "+="}${quote(piece)}`);
    piece = "";
  };
  for (const character of text) {
    if (Buffer.byteLength(`${name}+=${quote(piece + character)}`) > maxLineBytes) emit();
    piece += character;
  }
  emit();
  return lines;
}

/** Single-quoted for bash, unless it needs no quoting at all. */
function quote(text: string): string {
  return /^[A-Za-z0-9._\/:@%+=-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}
