/** Reading an SVG, which has no leading bytes of its own: it is text whose root element is `<svg>`. */

/** How much of a file is read to find the root: a licence comment or a list of entities may come before it. */
const searchedBytes = 64 * 1024;

/** The root `<svg …>` tag of an SVG; undefined for anything else, a page that only holds an SVG included. */
export function svgRootOf(bytes: Uint8Array): string | undefined {
  // Decoding drops a byte order mark.
  let text = new TextDecoder().decode(bytes.subarray(0, searchedBytes)).trimStart();
  for (let closing = prologClosing(text); closing !== undefined; closing = prologClosing(text)) {
    const end = text.indexOf(closing);
    if (end === -1) return undefined;
    text = text.slice(end + closing.length).trimStart();
  }
  return /^<svg(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>/.exec(text)?.[0];
}

/** What ends the XML declaration, comment or DOCTYPE that `text` starts with; undefined when it starts with none. */
function prologClosing(text: string): string | undefined {
  if (text.startsWith("<?")) return "?>";
  if (text.startsWith("<!--")) return "-->";
  const doctype = /^<!DOCTYPE[^[>]*(\[?)/i.exec(text);
  if (doctype === null) return undefined;
  // Illustrator declares entities inside the DOCTYPE, each with a `>` of its own.
  return doctype[1] === "[" ? "]>" : ">";
}

/**
 * The pixel size an SVG's root names in `width` and `height`; undefined when either is missing or in another unit. A
 * `viewBox` alone is no size: its units are the drawing's own.
 */
export function svgSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const attributes = new Map<string, string>();
  for (const [, name, double, single] of (svgRootOf(bytes) ?? "").matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes.set(name!, double ?? single!);
  }
  const pixels = (name: string) => Math.round(Number(/^\s*(\d*\.?\d+)(?:px)?\s*$/.exec(attributes.get(name) ?? "")?.[1] ?? 0));
  const [width, height] = [pixels("width"), pixels("height")];
  return width > 0 && height > 0 ? { width, height } : undefined;
}
