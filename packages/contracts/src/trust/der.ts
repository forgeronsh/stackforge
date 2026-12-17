// The few DER (X.690) shapes an Identity certificate needs, written and read without a library:
// definite lengths only, no indefinite or constructed strings, as DER requires.

export const TAG = {
  boolean: 0x01,
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  null: 0x05,
  oid: 0x06,
  utf8String: 0x0c,
  utcTime: 0x17,
  generalizedTime: 0x18,
  sequence: 0x30,
  set: 0x31,
} as const;

function lengthBytes(length: number): number[] {
  if (length < 0x80) return [length];
  const out: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) out.unshift(n % 256);
  return [0x80 | out.length, ...out];
}

/** One element: its tag, then its length, then its content. */
function tlv(tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = [tag, ...lengthBytes(content.length)];
  const out = new Uint8Array(head.length + content.length);
  out.set(head);
  out.set(content, head.length);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export const sequence = (...items: Uint8Array[]) => tlv(TAG.sequence, concat(...items));
export const set = (...items: Uint8Array[]) => tlv(TAG.set, concat(...items));
export const octetString = (bytes: Uint8Array) => tlv(TAG.octetString, bytes);
export const utf8 = (text: string) => tlv(TAG.utf8String, new TextEncoder().encode(text));
export const bool = (value: boolean) => tlv(TAG.boolean, Uint8Array.of(value ? 0xff : 0));
/** A BIT STRING of whole bytes (no unused bits). */
export const bitString = (bytes: Uint8Array) => tlv(TAG.bitString, concat(Uint8Array.of(0), bytes));
/** `[n] EXPLICIT`: a constructed context tag around one element. */
export const explicit = (n: number, inner: Uint8Array) => tlv(0xa0 | n, inner);
/** `[n] IMPLICIT` around primitive bytes. */
export const implicit = (n: number, bytes: Uint8Array) => tlv(0x80 | n, bytes);

/** A non-negative INTEGER from big-endian bytes: no leading zeros, one added if the top bit is set. */
export function unsigned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  const body = bytes.subarray(start);
  return tlv(TAG.integer, (body[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), body) : body);
}

export function oid(dotted: string): Uint8Array<ArrayBuffer> {
  const arcs = dotted.split(".").map((a) => BigInt(a));
  const [first = 0n, second = 0n, ...rest] = arcs;
  const out: number[] = [];
  for (const arc of [first * 40n + second, ...rest]) {
    const groups: number[] = [];
    for (let n = arc; ; n >>= 7n) {
      groups.unshift(Number(n & 0x7fn));
      if (n < 0x80n) break;
    }
    out.push(...groups.map((g, i) => (i < groups.length - 1 ? g | 0x80 : g)));
  }
  return tlv(TAG.oid, Uint8Array.from(out));
}

/** RFC 5280: UTCTime until 2049, GeneralizedTime after; whole seconds, in UTC. */
export function time(iso: string): Uint8Array<ArrayBuffer> {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  const rest = `${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(
    d.getUTCMinutes(),
  )}${two(d.getUTCSeconds())}Z`;
  const year = d.getUTCFullYear();
  return year < 2050
    ? tlv(TAG.utcTime, new TextEncoder().encode(`${two(year % 100)}${rest}`))
    : tlv(TAG.generalizedTime, new TextEncoder().encode(`${year}${rest}`));
}

// Reading --------------------------------------------------------------------------------------

/** One element read: its tag, its content, and all its bytes (what a signature covers). */
export interface Element {
  tag: number;
  content: Uint8Array;
  raw: Uint8Array;
}

export class DerError extends Error {}

/** The element at the start of `bytes`, and where the next one starts. */
function readElement(bytes: Uint8Array, at = 0): { element: Element; next: number } {
  const tag = bytes[at];
  const first = bytes[at + 1];
  if (tag === undefined || first === undefined) throw new DerError("truncated");
  if ((tag & 0x1f) === 0x1f) throw new DerError("high tag numbers are not used here");
  let length = first;
  let head = 2;
  if (first & 0x80) {
    const count = first & 0x7f;
    if (count === 0 || count > 4) throw new DerError("bad length");
    length = 0;
    for (let i = 0; i < count; i += 1) {
      const b = bytes[at + 2 + i];
      if (b === undefined) throw new DerError("truncated");
      length = length * 256 + b;
    }
    if (length < 0x80 || (count > 1 && bytes[at + 2] === 0)) throw new DerError("not DER");
    head += count;
  }
  const end = at + head + length;
  if (end > bytes.length) throw new DerError("truncated");
  return {
    element: { tag, content: bytes.subarray(at + head, end), raw: bytes.subarray(at, end) },
    next: end,
  };
}

/** The one element `bytes` holds, nothing after it. */
export function readOne(bytes: Uint8Array, tag?: number): Element {
  const { element, next } = readElement(bytes);
  if (next !== bytes.length) throw new DerError("trailing bytes");
  if (tag !== undefined && element.tag !== tag) throw new DerError(`expected tag ${tag}`);
  return element;
}

/** The elements of a SEQUENCE, a SET or an explicit tag. */
export function children(element: Element): Element[] {
  const out: Element[] = [];
  for (let at = 0; at < element.content.length;) {
    const read = readElement(element.content, at);
    out.push(read.element);
    at = read.next;
  }
  return out;
}

export function readOid(element: Element): string {
  if (element.tag !== TAG.oid) throw new DerError("expected an OID");
  const arcs: bigint[] = [];
  let value = 0n;
  for (const byte of element.content) {
    value = (value << 7n) | BigInt(byte & 0x7f);
    if (!(byte & 0x80)) {
      arcs.push(value);
      value = 0n;
    }
  }
  const [head = 0n, ...rest] = arcs;
  const first = head < 80n ? head / 40n : 2n;
  return [first, head - first * 40n, ...rest].join(".");
}

export function readTime(element: Element): string {
  const text = new TextDecoder().decode(element.content);
  const m =
    element.tag === TAG.utcTime
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
      : element.tag === TAG.generalizedTime
        ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
        : null;
  if (!m) throw new DerError("bad time");
  const [, y = "", mo, d, h, mi, s] = m;
  const year = y.length === 2 ? (Number(y) < 50 ? 2000 : 1900) + Number(y) : Number(y);
  return `${String(year).padStart(4, "0")}-${mo}-${d}T${h}:${mi}:${s}Z`;
}

/** The bytes of a BIT STRING with no unused bits. */
export function readBits(element: Element): Uint8Array {
  if (element.tag !== TAG.bitString || element.content[0] !== 0)
    throw new DerError("expected a BIT STRING of whole bytes");
  return element.content.subarray(1);
}
