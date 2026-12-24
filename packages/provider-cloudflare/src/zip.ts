/**
 * Reads a bundle (`.sfb`): a ZIP archive whose entries are stored or deflated, as `sf-bundle`
 * writes it. Only what a bundle needs: no ZIP64, no encryption, no archive split across disks.
 * The central directory is the index; each entry's CRC-32 and size are checked, and inflating
 * stops at the size the directory gives, so a small archive cannot expand without bound.
 */

export type ZipProblem =
  /** Not a ZIP archive, or one cut short. */
  | "not_zip"
  /** ZIP64, encryption, several disks, or a compression other than stored and deflate. */
  | "unsupported"
  /** More entries or more bytes than the limits allow. */
  | "too_large"
  /** An entry whose header, size or CRC-32 does not match the directory, or a path twice. */
  | "bad_entry";

export interface ZipLimits {
  /** At most this many entries. */
  entries: number;
  /** At most this many bytes once every entry is inflated. */
  bytes: number;
}

const DEFAULT_LIMITS: ZipLimits = { entries: 4096, bytes: 64 * 1024 * 1024 };

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (ISO 3309), the checksum of every ZIP entry. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) crc = (CRC_TABLE[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Inflates raw deflate data, refusing more than `size` bytes. */
async function inflate(
  data: Uint8Array<ArrayBuffer>,
  size: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.byteLength > size) {
        await reader.cancel();
        return null;
      }
      out.set(value, at);
      at += value.byteLength;
    }
  } catch {
    return null;
  }
  return at === size ? out : null;
}

/** The files of a ZIP archive by path, or why it cannot be read. */
export async function readZip(
  archive: Uint8Array<ArrayBuffer>,
  limits: ZipLimits = DEFAULT_LIMITS,
): Promise<
  { ok: true; files: Map<string, Uint8Array<ArrayBuffer>> } | { ok: false; problem: ZipProblem }
> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const fail = (problem: ZipProblem) => ({ ok: false as const, problem });

  // The end record is the last 22 bytes, unless an archive comment follows it.
  let end = -1;
  for (let at = archive.byteLength - 22; at >= Math.max(0, archive.byteLength - 22 - 65535); at--)
    if (u32(at) === END && at + 22 + u16(at + 20) === archive.byteLength) {
      end = at;
      break;
    }
  if (end < 0) return fail("not_zip");
  const count = u16(end + 10);
  const directorySize = u32(end + 12);
  const directoryAt = u32(end + 16);
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count)
    return fail("unsupported");
  if (count === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff)
    return fail("unsupported");
  if (count > limits.entries) return fail("too_large");
  if (directoryAt + directorySize > end) return fail("not_zip");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let total = 0;
  let at = directoryAt;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== CENTRAL) return fail("not_zip");
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const next = at + 46 + nameLength + u16(at + 30) + u16(at + 32);
    const local = u32(at + 42);
    if (next > end) return fail("not_zip");
    if (flags & 0x1 || flags & 0x40) return fail("unsupported");
    if (method !== 0 && method !== 8) return fail("unsupported");
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff)
      return fail("unsupported");
    let path: string;
    try {
      path = decoder.decode(archive.subarray(at + 46, at + 46 + nameLength));
    } catch {
      return fail("bad_entry");
    }
    at = next;
    total += size;
    if (total > limits.bytes) return fail("too_large");

    if (local + 30 > directoryAt || u32(local) !== LOCAL) return fail("bad_entry");
    if (u16(local + 8) !== method) return fail("bad_entry");
    const dataAt = local + 30 + u16(local + 26) + u16(local + 28);
    if (dataAt + packed > directoryAt) return fail("bad_entry");
    const data = archive.slice(dataAt, dataAt + packed);
    if (path.endsWith("/")) {
      // A folder entry: nothing to keep, but nothing hidden in it either.
      if (size !== 0) return fail("bad_entry");
      continue;
    }
    if (files.has(path)) return fail("bad_entry");
    const bytes = method === 0 ? (packed === size ? data : null) : await inflate(data, size);
    if (bytes === null || crc32(bytes) !== crc) return fail("bad_entry");
    files.set(path, bytes);
  }
  return { ok: true, files };
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A file to write in an archive. */
export interface ZipEntry {
  path: string;
  bytes: Uint8Array;
  /** Stored instead of deflated. */
  stored?: boolean;
}

/** Writes an archive as `sf-bundle` does: deflated entries, in the order given, no comment. */
export async function writeZip(entries: ZipEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    const data = entry.stored ? entry.bytes : await deflate(entry.bytes);
    const method = entry.stored ? 0 : 8;
    const crc = crc32(entry.bytes);
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(8, method, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, entry.bytes.length, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 0x031e, true);
    c.setUint16(6, 20, true);
    c.setUint16(10, method, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, entry.bytes.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const directorySize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
