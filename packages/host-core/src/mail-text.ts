/**
 * What an app may read of the content of a mail: HTML that runs and loads nothing, and the words
 * of an answer without the conversation quoted under it. `fixtures/mail-text/` says what is
 * expected, for this code and the Rust host's.
 */

const KEPT = new Set(
  `a abbr b blockquote br caption center code col colgroup dd del div dl dt em h1 h2 h3 h4 h5 h6 hr
   i img ins li ol p pre q s small span strong sub sup table tbody td tfoot th thead tr u ul`.split(
    /\s+/,
  ),
);
const VOID = new Set(["br", "col", "hr", "img"]);
/** Gone with what they hold. */
const DROPPED = new Set(
  `audio canvas iframe math noembed noframes noscript object plaintext script select style svg
   template textarea title video xmp`.split(/\s+/),
);
const ATTRIBUTES: Record<string, readonly string[]> = {
  a: ["href"],
  img: ["src", "alt", "width", "height"],
  ol: ["start"],
  td: ["colspan", "rowspan", "align", "valign"],
  th: ["colspan", "rowspan", "align", "valign"],
};
const EVERYWHERE = ["dir", "lang", "title"];
/** More tags open than this and the rest are read as if they were not there. */
const MAX_DEPTH = 100;

const NAMED: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: "\u00a0",
  quot: '"',
};
const decode = (text: string): string =>
  text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]{2,4}));?/g,
    (whole, dec, hex, name) => {
      if (name !== undefined) return NAMED[String(name)] ?? whole;
      const code = dec === undefined ? parseInt(String(hex), 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : "\ufffd";
    },
  );
const encode = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** An attribute as it is kept, or null: a link goes to a page or an address, an image is attached. */
function kept(tag: string, name: string, raw: string): string | null {
  if (!EVERYWHERE.includes(name) && !(ATTRIBUTES[tag] ?? []).includes(name)) return null;
  // Browsers skip the control characters inside an address.
  const value = decode(raw)
    .replace(/\p{Cc}/gu, "")
    .trim();
  if (name === "href" && !/^(https?:\/\/|mailto:|tel:)/i.test(value)) return null;
  if (name === "src" && !/^cid:/i.test(value)) return null;
  return value;
}

/** Where the tag that starts at `from` ends (its `>`), quotes respected; -1 when it never does. */
function endOfTag(html: string, from: number): number {
  let quote = "";
  for (let i = from; i < html.length; i += 1) {
    const c = html.charAt(i);
    if (quote !== "") {
      if (c === quote) quote = "";
    } else if ((c === '"' || c === "'") && /=\s*$/.test(html.slice(Math.max(from, i - 8), i))) {
      quote = c;
    } else if (c === ">") return i;
  }
  return -1;
}

/** The HTML of a mail written again with nothing but what is listed above, every tag closed. */
export function safeHtml(html: string): string {
  // ASCII alone: the positions must stay those of `html`.
  const lower = html.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  const open: string[] = [];
  let out = "";
  let at = 0;
  const text = (to: number) => {
    out += html.slice(at, to).replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  };
  while (at < html.length) {
    const next = html.indexOf("<", at);
    if (next < 0) {
      text(html.length);
      break;
    }
    text(next);
    at = next;
    if (lower.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9:-]*)/.exec(lower.slice(at, at + 40))?.[1];
    if (name === undefined && !/^<[!?/]/.test(lower.slice(at, at + 2))) {
      out += "&lt;";
      at += 1;
      continue;
    }
    const end = endOfTag(html, at + 1);
    if (end < 0) break;
    const closing = html.charAt(at + 1) === "/";
    const inside = html.slice(at + 1 + (name?.length ?? 0), end);
    at = end + 1;
    if (name === undefined) continue;
    if (closing) {
      const depth = open.lastIndexOf(name);
      if (depth >= 0) for (const tag of open.splice(depth).toReversed()) out += `</${tag}>`;
      continue;
    }
    if (DROPPED.has(name)) {
      const close = lower.indexOf(`</${name}`, at);
      if (close < 0) break;
      at = close;
      continue;
    }
    if (!KEPT.has(name) || (open.length >= MAX_DEPTH && !VOID.has(name))) continue;
    const attributes = new Map<string, string>();
    for (const [, key = "", a, b, c] of inside.matchAll(
      /(?<=^|[\s/"'])([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g,
    )) {
      const attribute = key.toLowerCase();
      const value = kept(name, attribute, a ?? b ?? c ?? "");
      if (value !== null && !attributes.has(attribute)) attributes.set(attribute, value);
    }
    // An image that is not in the mail tells its sender who opened it.
    if (name === "img" && !attributes.has("src")) continue;
    if (attributes.has("href")) attributes.set("rel", "noopener noreferrer nofollow");
    out += `<${name}${[...attributes].map(([k, v]) => ` ${k}="${encode(v)}"`).join("")}>`;
    if (!VOID.has(name)) open.push(name);
  }
  for (const tag of open.toReversed()) out += `</${tag}>`;
  return out;
}

const ENDS_LINE = /^(br|hr|\/(p|div|li|tr|h[1-6]|blockquote|pre|table|dd|dt))$/;

/** The words of a mail that came without its text: of what `safeHtml` gave. */
export const textOfHtml = (safe: string): string =>
  decode(
    safe
      .replace(/\s+/g, " ")
      // Each `<` left is a tag's: `safeHtml` wrote the others as `&lt;`.
      .replace(/<([^<>]*)>/g, (_, tag) =>
        ENDS_LINE.test(tag) ? "\n" : /^\/t[dh]$/.test(tag) ? "\t" : "",
      ),
  )
    .replaceAll("\u00a0", " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** The line a mail program writes above what it quotes, in the languages met most. */
const HEADS = [
  /^on\s.{4,300}\swrote\s*:$/i,
  /^le\s.{4,300}\sa écrit\s*:$/i,
  /^am\s.{4,300}\sschrieb.{0,200}:$/i,
  /^el\s.{4,300}\sescribió\s*:$/i,
  /^il\s.{4,300}\sha scritto\s*:$/i,
  /^op\s.{4,300}\sschreef.{0,200}:$/i,
  /^-{2,}\s*(original message|forwarded message|message d.origine|message original|message transféré|ursprüngliche nachricht|mensaje original|messaggio originale)\s*-{2,}$/i,
  /^_{20,}$/,
];
const FROM = /^\*?(from|de|von|da|van)\s*:\*?\s/i;
const SENT =
  /^\*?(sent|date|envoyé|envoyé le|gesendet|datum|enviado|inviato|data|verzonden)\s*:\*?\s/i;

/** What the person wrote, without the conversation their mail program quoted. */
export function replyOf(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = (i: number) => (lines[i] ?? "").trim();
  const head = (i: number): boolean => {
    if (at(i) === "") return false;
    // A long head goes on over the next line, or the next two.
    const two = `${at(i)} ${at(i + 1)}`.trim();
    if (HEADS.some((h) => [at(i), two, `${two} ${at(i + 2)}`.trim()].some((l) => h.test(l))))
      return true;
    return FROM.test(at(i)) && [1, 2, 3].some((n) => SENT.test(at(i + n)));
  };
  const cut = lines.findIndex((_, i) => head(i));
  const above = lines.slice(0, cut < 0 ? lines.length : cut);
  while (above.length > 0 && /^\s*(>.*)?$/.test(above.at(-1) ?? "")) above.pop();
  const written = above.join("\n").trim();
  if (written !== "") return written;
  // Answered below, or between the lines quoted.
  const below = lines
    .slice(Math.max(cut, 0))
    .filter((line, i) => !/^\s*>/.test(line) && !(cut >= 0 && i === 0))
    .join("\n")
    .trim();
  return below === "" ? text.trim() : below;
}
