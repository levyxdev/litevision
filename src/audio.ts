import type { ImageType } from "./images.ts";

/**
 * Recognises a sound file and reads its length from its own bytes, for what a music Job saved and for the References it
 * is given. Lengths come from the headers, never from decoding the sound.
 */

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Recognises a sound by its content, never its file name; undefined when it is not a known sound format. */
export function audioTypeOf(bytes: Uint8Array): ImageType | undefined {
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE") return { extension: "wav", mimeType: "audio/wav" };
  if (ascii(bytes, 0, 4) === "fLaC") return { extension: "flac", mimeType: "audio/flac" };
  if (ascii(bytes, 0, 4) === "OggS") return { extension: "ogg", mimeType: "audio/ogg" };
  if (ascii(bytes, 4, 8) === "ftyp" && holdsOnlySound(bytes)) return { extension: "m4a", mimeType: "audio/mp4" };
  if (ascii(bytes, 0, 3) === "ID3" || mp3Frame(bytes, 0) !== undefined) return { extension: "mp3", mimeType: "audio/mpeg" };
  // An ADTS frame: the same sync bits as MP3, with the layer always 0.
  if (bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) return { extension: "aac", mimeType: "audio/aac" };
  return undefined;
}

/** The length in seconds of a sound file of the given type, to two decimals; undefined when its headers do not say. */
export function audioSeconds(bytes: Uint8Array, extension: string): number | undefined {
  try {
    const readers: Record<string, (bytes: Uint8Array) => number | undefined> = { wav: wavSeconds, mp3: mp3Seconds, m4a: mp4Seconds, ogg: oggSeconds };
    const seconds = readers[extension]?.(bytes);
    return seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 100) / 100 : undefined;
  } catch {
    // A truncated or odd header: litevision simply does not know.
    return undefined;
  }
}

function wavSeconds(bytes: Uint8Array): number | undefined {
  const view = viewOf(bytes);
  let bytesPerSecond: number | undefined;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const chunk = ascii(bytes, offset, offset + 4);
    const length = view.getUint32(offset + 4, true);
    if (chunk === "fmt ") bytesPerSecond = view.getUint32(offset + 16, true);
    if (chunk === "data") {
      // A streamed WAV may give more than the file holds, or 0, as its length.
      const rest = bytes.length - offset - 8;
      return bytesPerSecond === undefined ? undefined : (length === 0 || length > rest ? rest : length) / bytesPerSecond;
    }
    // Chunks are padded to an even length.
    offset += 8 + length + (length % 2);
  }
  return undefined;
}

/** Layer III bit rates in kbit/s by the header's index: MPEG 1, then MPEG 2 and 2.5. */
const mp3BitRates = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
] as const;

/** The Layer III frame header at `offset`; undefined when there is none. */
function mp3Frame(bytes: Uint8Array, offset: number) {
  const [sync, second, third, fourth] = bytes.subarray(offset, offset + 4);
  if (sync !== 0xff || second === undefined || third === undefined || fourth === undefined || (second & 0xe0) !== 0xe0) return undefined;
  const version = (second >> 3) & 3;
  const layer = (second >> 1) & 3;
  const bitRateIndex = third >> 4;
  const sampleRateIndex = (third >> 2) & 3;
  if (version === 1 || layer !== 1 || bitRateIndex === 0 || bitRateIndex === 15 || sampleRateIndex === 3) return undefined;
  const mpeg1 = version === 3;
  return {
    bitsPerSecond: mp3BitRates[mpeg1 ? 0 : 1][bitRateIndex]! * 1000,
    sampleRate: [44100, 48000, 32000][sampleRateIndex]! / (mpeg1 ? 1 : version === 2 ? 2 : 4),
    samples: mpeg1 ? 1152 : 576,
    /** Where a Xing or Info header starts, after the side information. */
    info: offset + 4 + (mpeg1 ? (fourth >> 6 === 3 ? 17 : 32) : fourth >> 6 === 3 ? 9 : 17),
  };
}

/** From the frame count a variable-rate file gives in its first frame, else from the first frame's constant bit rate. */
function mp3Seconds(bytes: Uint8Array): number | undefined {
  // An ID3v2 tag, such as cover art, comes first; its length is four 7-bit bytes.
  const tag = ascii(bytes, 0, 3) === "ID3" ? 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!) : 0;
  let start = tag;
  // Some encoders pad between the tag and the first frame.
  while (start < bytes.length && start < tag + 4096 && mp3Frame(bytes, start) === undefined) start++;
  const frame = mp3Frame(bytes, start);
  if (frame === undefined) return undefined;
  const view = viewOf(bytes);
  const name = ascii(bytes, frame.info, frame.info + 4);
  if ((name === "Xing" || name === "Info") && (view.getUint32(frame.info + 4) & 1) === 1) {
    return (view.getUint32(frame.info + 8) * frame.samples) / frame.sampleRate;
  }
  const end = ascii(bytes, bytes.length - 128, bytes.length - 125) === "TAG" ? bytes.length - 128 : bytes.length;
  return ((end - start) * 8) / frame.bitsPerSecond;
}

/** The last page's position, in samples, over the rate the first page names. */
function oggSeconds(bytes: Uint8Array): number | undefined {
  const view = viewOf(bytes);
  const first = 27 + bytes[26]!;
  const opus = ascii(bytes, first, first + 8) === "OpusHead";
  const vorbis = ascii(bytes, first + 1, first + 7) === "vorbis";
  if (!opus && !vorbis) return undefined;
  // Opus always counts at 48 kHz, from before the samples a player skips.
  const [rate, skipped] = opus ? [48000, view.getUint16(first + 10, true)] : [view.getUint32(first + 12, true), 0];
  for (let offset = bytes.length - 27; offset >= 0; offset--) {
    if (bytes[offset] === 0x4f && ascii(bytes, offset, offset + 4) === "OggS") return (Number(view.getBigInt64(offset + 6, true)) - skipped) / rate;
  }
  return undefined;
}

/** Calls `visit` with each box of an MP4's movie header, nested ones included: its type and where its content starts. */
function walkMp4(bytes: Uint8Array, visit: (type: string, body: number) => void): void {
  const view = viewOf(bytes);
  const walk = (start: number, end: number) => {
    for (let offset = start; offset + 8 <= end; ) {
      let length = view.getUint32(offset);
      let header = 8;
      if (length === 1) {
        length = Number(view.getBigUint64(offset + 8));
        header = 16;
      } else if (length === 0) {
        length = end - offset;
      }
      if (length < header) return;
      const type = ascii(bytes, offset + 4, offset + 8);
      visit(type, offset + header);
      if (type === "moov" || type === "trak" || type === "mdia") walk(offset + header, Math.min(offset + length, end));
      offset += length;
    }
  };
  walk(0, bytes.length);
}

/** Whether an MP4 container holds a sound and no picture; its brand often says only that it is an MP4. */
function holdsOnlySound(bytes: Uint8Array): boolean {
  if (/^M4[AB]/.test(ascii(bytes, 8, 12))) return true;
  const kinds = new Set<string>();
  try {
    // The handler of each track: `soun` or `vide`.
    walkMp4(bytes, (type, body) => {
      if (type === "hdlr") kinds.add(ascii(bytes, body + 8, body + 12));
    });
  } catch {
    // A truncated header: whatever tracks were found so far decide.
  }
  return kinds.has("soun") && !kinds.has("vide");
}

function mp4Seconds(bytes: Uint8Array): number | undefined {
  const view = viewOf(bytes);
  let seconds: number | undefined;
  walkMp4(bytes, (type, body) => {
    if (type !== "mvhd") return;
    const long = bytes[body] === 1;
    const timescale = view.getUint32(body + (long ? 20 : 12));
    const duration = long ? Number(view.getBigUint64(body + 24)) : view.getUint32(body + 16);
    if (timescale > 0) seconds = duration / timescale;
  });
  return seconds;
}
