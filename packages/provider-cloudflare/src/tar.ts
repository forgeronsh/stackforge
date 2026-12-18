/**
 * A gzipped tar of a deploy's source, as the builder unpacks it (`tar -xzf`): ustar entries,
 * a PAX header for a path that does not fit, regular files only, owned by nobody, dated 0.
 */

const BLOCK = 512;
const encoder = new TextEncoder();

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0");
}

function header(name: string, size: number, type: "0" | "x", prefix = ""): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const put = (text: string, at: number, width: number) =>
    block.set(encoder.encode(text).subarray(0, width), at);
  put(name, 0, 100);
  put(`${octal(0o644, 8)}\0`, 100, 8);
  put(`${octal(0, 8)}\0`, 108, 8);
  put(`${octal(0, 8)}\0`, 116, 8);
  put(`${octal(size, 12)}\0`, 124, 12);
  put(`${octal(0, 12)}\0`, 136, 12);
  put("        ", 148, 8);
  put(type, 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${octal(sum, 7)}\0 `, 148, 8);
  return block;
}

/** Splits a path into ustar's prefix and name, or `null` when it does not fit. */
function split(path: string): { name: string; prefix: string } | null {
  if (encoder.encode(path).length <= 100) return { name: path, prefix: "" };
  for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100)
      return { name, prefix };
  }
  return null;
}

function pad(size: number): Uint8Array {
  const rest = size % BLOCK;
  return new Uint8Array(rest === 0 ? 0 : BLOCK - rest);
}

/** A PAX record `"<len> path=<path>\n"`, its length counting itself. */
function paxPath(path: string): Uint8Array {
  const body = encoder.encode(` path=${path}\n`).length;
  let length = body + 1;
  while (String(length).length + body !== length) length = String(length).length + body;
  return encoder.encode(`${length} path=${path}\n`);
}

/** The tar of `files` (path to bytes, in the order given), gzipped. */
export async function gzipTar(
  files: Iterable<[string, Uint8Array]>,
): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  for (const [path, bytes] of files) {
    const fits = split(path);
    if (fits === null) {
      const record = paxPath(path);
      parts.push(header("PaxHeader", record.length, "x"), record, pad(record.length));
      parts.push(header(path.slice(-100), bytes.length, "0"));
    } else {
      parts.push(header(fits.name, bytes.length, "0", fits.prefix));
    }
    parts.push(bytes, pad(bytes.length));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const stream = new Blob(parts as Uint8Array<ArrayBuffer>[])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
