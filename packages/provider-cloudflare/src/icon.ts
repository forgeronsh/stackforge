/**
 * The icons of Forgeron Cloud's tabs: the anvil of the console and its sign-in pages, and the
 * one an Organization sets for itself. An Organization's icon shows in its console avatar and,
 * as the favicon, on its sign-in address and on every app of its that has no favicon of its own.
 */

/** The anvil, dark on light and light on dark, as the favicon of the console and the sign-in. */
const ANVIL =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16.5 -16.5 165 165"><style>path{fill:#1c1c1c}@media (prefers-color-scheme:dark){path{fill:#fff}}</style><path d="M0 0H132L81.506 50.494A29 29 0 0 0 102.012 100H132V132H0V100A33 33 0 0 0 0 34Z"/></svg>';

/** The default icon, as a `data:` URL for a `<link rel="icon">`. */
export const FORGERON_ICON = `data:image/svg+xml,${encodeURIComponent(ANVIL)}`;

/** Where an Organization's icon is read, on its own address and on its apps'. */
export const ORG_ICON_PATH = "/_sf/org-icon";

/** The largest icon kept: a favicon is small, and it travels on every sign-in page. */
export const ICON_MAX_BYTES = 256 * 1024;

export type IconType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

export interface StoredIcon {
  bytes: ArrayBuffer;
  type: IconType;
}

export type IconRefusal = "too_big" | "not_an_image";

export const ICON_REFUSED: Record<IconRefusal, string> = {
  too_big: "The icon is too big: keep it under 256 KB.",
  not_an_image: "The icon must be a PNG, JPEG, WebP or SVG image.",
};

const starts = (b: Uint8Array, ...bytes: number[]) => bytes.every((v, i) => b[i] === v);

/** What the bytes are, by their first bytes and never by the name or type the sender gave. */
export function sniffIcon(bytes: Uint8Array): IconType | null {
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(bytes, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(bytes, 0x52, 0x49, 0x46, 0x46) && starts(bytes.subarray(8), 0x57, 0x45, 0x42, 0x50))
    return "image/webp";
  return isSvg(new TextDecoder().decode(bytes.subarray(0, 512)).replace(/^\uFEFF/, ""))
    ? "image/svg+xml"
    : null;
}

/** An SVG starts, after an XML declaration and comments, with its `<svg` tag: read without regexes that backtrack. */
function isSvg(head: string): boolean {
  let rest = head.trimStart();
  for (;;) {
    if (rest.startsWith("<?")) {
      const end = rest.indexOf("?>");
      if (end < 0) return false;
      rest = rest.slice(end + 2).trimStart();
    } else if (rest.startsWith("<!--")) {
      const end = rest.indexOf("-->");
      if (end < 0) return false;
      rest = rest.slice(end + 3).trimStart();
    } else break;
  }
  return /^<svg[\s>]/i.test(rest);
}

/**
 * The icon a form sent: `undefined` when no file was chosen, the icon when it is fine, a refusal
 * otherwise.
 */
export async function readIcon(
  value: string | File | null,
): Promise<StoredIcon | IconRefusal | undefined> {
  if (typeof value === "string" || value === null || value.size === 0) return undefined;
  if (value.size > ICON_MAX_BYTES) return "too_big";
  const bytes = await value.arrayBuffer();
  const type = sniffIcon(new Uint8Array(bytes));
  return type === null ? "not_an_image" : { bytes, type };
}

/** The icon of an API call, base64: checked like a form's. */
export function decodeIcon(base64: string): StoredIcon | IconRefusal {
  if (base64.length > Math.ceil((ICON_MAX_BYTES * 4) / 3) + 4) return "too_big";
  let raw: string;
  try {
    raw = atob(base64);
  } catch {
    return "not_an_image";
  }
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const type = sniffIcon(bytes);
  return type === null || bytes.byteLength > ICON_MAX_BYTES
    ? "not_an_image"
    : { bytes: bytes.buffer, type };
}

/** An icon as an answer: cached a little, never run (an SVG opened on its own runs nothing). */
export function iconResponse(icon: StoredIcon | null): Response {
  if (icon === null)
    return new Response(ANVIL, {
      headers: {
        "content-type": "image/svg+xml",
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      },
    });
  return new Response(icon.bytes, {
    headers: {
      "content-type": icon.type,
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
