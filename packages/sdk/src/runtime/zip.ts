import { StackforgeError } from "../errors.ts";

/* The files packed in a ZIP that is in memory: the outside of an .xlsx. */

export const damaged = (): StackforgeError =>
  new StackforgeError(
    "INVALID_INPUT",
    "This Excel file is damaged: open it, save it again as .xlsx.",
  );

export interface Entry {
  name: string;
  packed: number;
  size: number;
  method: number;
  at: number;
}

const UNKNOWN = 0xff_ff_ff_ff;

/** The files of the ZIP, as its directory lists them. */
export function entriesOf(bytes: Uint8Array): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06_05_4b_50) end -= 1;
  if (end < 0) throw damaged();
  const entries: Entry[] = [];
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    if (view.getUint32(at, true) !== 0x02_01_4b_50) throw damaged();
    const [name, extra, comment] = [28, 30, 32].map((n) => view.getUint16(at + n, true)) as [
      number,
      number,
      number,
    ];
    const sizes = [24, 20, 42].map((n) => view.getUint32(at + n, true));
    // Some programs write every size on 64 bits, in an extra field, in this order.
    let field = at + 46 + name;
    const fields = field + extra;
    while (field + 4 <= fields && view.getUint16(field, true) !== 1)
      field += 4 + view.getUint16(field + 2, true);
    let long = field + 4;
    const [size, packed, place] = sizes.map((value) => {
      if (value !== UNKNOWN) return value;
      if (long + 8 > fields) throw damaged();
      long += 8;
      return Number(view.getBigUint64(long - 8, true));
    }) as [number, number, number];
    if (size === 0 && packed > 2) throw damaged();
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)),
      ...{ size, packed, at: place, method: view.getUint16(at + 10, true) },
    });
    at = fields + comment;
  }
  return entries;
}

/** What a packed file holds, as it is unpacked: never more than the directory says. */
export async function* unpack(bytes: Uint8Array, entry: Entry): AsyncGenerator<Uint8Array> {
  const { at, packed, method, size } = entry;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const from = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  if (view.getUint32(at, true) !== 0x04_03_4b_50 || from + packed > bytes.length) throw damaged();
  if (method !== 0 && method !== 8) throw damaged();
  const body = new Blob([bytes.slice(from, from + packed)]).stream();
  let left = size;
  for await (const part of method === 0
    ? body
    : body.pipeThrough(new DecompressionStream("deflate-raw"))) {
    left -= part.byteLength;
    if (left < 0) throw damaged();
    yield part;
  }
  if (left > 0) throw damaged();
}
