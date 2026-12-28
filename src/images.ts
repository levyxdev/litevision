import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { ConfigError } from "./config.ts";
import { audioTypeOf } from "./audio.ts";
import type { ReferenceImage } from "./protocols/protocol.ts";
import { svgRootOf } from "./svg.ts";

export interface ImageType {
  extension: string;
  mimeType: string;
}

/** Recognises an image by its content, never its file name; undefined when it is not a known image format. */
export function imageTypeOf(bytes: Uint8Array): ImageType | undefined {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return { extension: "png", mimeType: "image/png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: "jpg", mimeType: "image/jpeg" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { extension: "webp", mimeType: "image/webp" };
  if (ascii(0, 4) === "GIF8") return { extension: "gif", mimeType: "image/gif" };
  if (ascii(4, 8) === "ftyp") {
    // AVIF and HEIC images use the same container as MP4; its brand tells them apart.
    const brand = ascii(8, 12);
    if (brand === "avif" || brand === "avis") return { extension: "avif", mimeType: "image/avif" };
    if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) return { extension: "heic", mimeType: "image/heic" };
  }
  if (svgRootOf(bytes) !== undefined) return { extension: "svg", mimeType: "image/svg+xml" };
  return undefined;
}

/**
 * Reads reference images from disk; relative paths resolve against `cwd`. Every format litevision recognises is sent, and
 * the Provider decides whether it takes it (ADR 0010); any other file is refused, having no media type to send it with.
 */
export async function readReferences(paths: string[], cwd: string): Promise<ReferenceImage[]> {
  return readFiles(paths, cwd, {
    what: "Reference image",
    file: "an image file",
    typeOf: imageTypeOf,
    known: "an image litevision recognises: PNG, JPEG, WebP, GIF, AVIF, HEIC or SVG",
  });
}

/** Reads a music Job's References from disk, sounds or images, on the same terms as {@link readReferences}. */
export async function readMusicReferences(paths: string[], cwd: string): Promise<ReferenceImage[]> {
  return readFiles(paths, cwd, {
    what: "Reference",
    file: "a sound or image file",
    typeOf: (bytes) => audioTypeOf(bytes) ?? imageTypeOf(bytes),
    known: "a sound or image litevision recognises: MP3, WAV, M4A, OGG, FLAC, AAC, PNG, JPEG, WebP, GIF, AVIF, HEIC or SVG",
  });
}

/** Recognises a video by its container; an M4A, which is an MP4 that holds only sound, must be ruled out first. */
export function videoTypeOf(bytes: Uint8Array): ImageType | undefined {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (ascii(4, 8) === "ftyp") {
    return ascii(8, 12).startsWith("qt") ? { extension: "mov", mimeType: "video/quicktime" } : { extension: "mp4", mimeType: "video/mp4" };
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return { extension: "webm", mimeType: "video/webm" };
  return undefined;
}

/** Reads a sound Job's References from disk, the video the sound is for, audio files or images, as {@link readReferences}. */
export async function readSoundReferences(paths: string[], cwd: string): Promise<ReferenceImage[]> {
  return readFiles(paths, cwd, {
    what: "Reference",
    file: "a video, audio or image file",
    typeOf: (bytes) => imageTypeOf(bytes) ?? audioTypeOf(bytes) ?? videoTypeOf(bytes),
    known: "a video, audio file or image litevision recognises: MP4, MOV, WebM, MP3, WAV, M4A, OGG, FLAC, AAC, PNG, JPEG, WebP, GIF, AVIF, HEIC or SVG",
  });
}

/** What {@link readFiles} accepts, and the words its errors use for it. */
interface Accepted {
  what: string;
  file: string;
  typeOf(bytes: Uint8Array): ImageType | undefined;
  known: string;
}

async function readFiles(paths: string[], cwd: string, { what, file, typeOf, known }: Accepted): Promise<ReferenceImage[]> {
  return Promise.all(
    paths.map(async (given) => {
      const path = resolve(cwd, given);
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await readFile(path));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new ConfigError(`${what} "${given}" does not exist (looked for ${path}).`);
        if (code === "EISDIR") throw new ConfigError(`${what} "${given}" is a directory, not ${file}.`);
        throw new ConfigError(`Could not read ${what.toLowerCase()} "${given}": ${(error as Error).message}`);
      }
      const type = typeOf(bytes);
      if (type === undefined) {
        throw new ConfigError(`${what} "${given}" is not ${known}.`);
      }
      return { path, fileName: basename(path), mimeType: type.mimeType, bytes };
    }),
  );
}
