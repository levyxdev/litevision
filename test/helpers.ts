import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Harness, Route } from "./harness.ts";

/** Replays a hand-written Provider response from `test/fixtures/`. */
export function recorded(name: string, status = 200): Route {
  return async () =>
    new Response(await readFile(join(import.meta.dir, "fixtures", name)), {
      status,
      headers: { "content-type": "application/json" },
    });
}

/** Answers with each fixture in turn, then keeps answering with the last one. */
export function sequence(...names: string[]): Route {
  let next = 0;
  return (request) => recorded(names[Math.min(next++, names.length - 1)]!)(request);
}

export type ToolResult = Awaited<ReturnType<Harness["client"]["callTool"]>>;

export function textOf(result: ToolResult): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.map((part) => part.text ?? "").join("\n");
}

/** Every line of `jobs.jsonl`, in order. A Job has several: one when it starts, more as it changes. */
export async function readHistoryLines(harness: Pick<Harness, "dirs">): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(join(harness.dirs.home, "jobs.jsonl"), "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

/** Every line of `evidence.jsonl`, in order (ADR 0015); none while there is no file. */
export async function readEvidenceLines(harness: Pick<Harness, "dirs">): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(join(harness.dirs.home, "evidence.jsonl"), "utf8").catch(() => "");
  return text.trim() === "" ? [] : text.trim().split("\n").map((line) => JSON.parse(line));
}

/** The pid of a process that has exited, as a litevision session that ended leaves in a running Job's record. */
export async function deadPid(): Promise<number> {
  const child = Bun.spawn(["true"]);
  await child.exited;
  return child.pid;
}

/** Each Job's latest record in `jobs.jsonl`, ordered by when the Job started. Rating records are left out. */
export async function readHistory(harness: Pick<Harness, "dirs">): Promise<Array<Record<string, unknown>>> {
  const latest = new Map<unknown, Record<string, unknown>>();
  for (const record of await readHistoryLines(harness)) if (record.type === "job") latest.set(record.id, record);
  return [...latest.values()];
}

/** A 1×1 PNG, the image every OpenAI fixture returns. */
export const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** A PNG signature and header claiming the given size: enough for litevision to read its dimensions, not to decode it. */
export function pngOfSize(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

/** A JPEG's start and a JFIF segment before the start-of-frame that carries the size. */
export function jpegOfSize(width: number, height: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof0]);
}

/** An SVG whose root gives the size in pixels, with what may come before the root. */
export function svgOfSize(width: number, height: number, before = ""): Buffer {
  return Buffer.from(`${before}<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><circle r="9"/></svg>`);
}

/** The boxes of an MP4 that say how large and how long it is, and nothing else. */
export function mp4Of(width: number, height: number, seconds: number): Buffer {
  const box = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const ftyp = box("ftyp", Buffer.from("isom\0\0\x02\0isomiso2mp41", "latin1"));
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(width * 65536, 76);
  tkhd.writeUInt32BE(height * 65536, 80);
  return Buffer.concat([ftyp, box("moov", Buffer.concat([box("mvhd", mvhd), box("trak", box("tkhd", tkhd))]))]);
}

/** A silent WAV of the given length, at 1000 bytes a second. */
export function wavOf(seconds: number): Buffer {
  const header = Buffer.alloc(44);
  const data = Buffer.alloc(Math.round(seconds * 1000));
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(1000, 24);
  header.writeUInt32LE(1000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** MP3 frames at a constant 128 kbit/s and 44.1 kHz after an ID3 tag, as long as asked to within a frame. */
export function mp3Of(seconds: number): Buffer {
  const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 10, ...Array<number>(10).fill(0)]);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat([tag, ...Array<Buffer>(Math.round((seconds * 16000) / 417)).fill(frame)]);
}
