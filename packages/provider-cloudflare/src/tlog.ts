/**
 * The public log of build seals: an append-only Merkle tree (RFC 6962 hashing, RFC 9162
 * proofs), read as C2SP tlog-tiles and signed as C2SP tlog-checkpoint, the formats of Sigstore's
 * Rekor v2 and of Go's checksum database. Anyone can check that a seal is in the log, and that
 * the log only grew, without trusting Forgeron Cloud.
 *
 * Every hash of a complete subtree is kept by (level, index): level 0 are the leaves; the node
 * (l, i) covers leaves i·2^l to (i+1)·2^l − 1. This module only computes; storing is the caller's.
 */

export type Hash = Uint8Array<ArrayBuffer>;

/** Reads the hash of a complete subtree; the caller guarantees it exists. */
export type NodeReader = (level: number, index: number) => Hash;

const sha256 = async (...parts: Uint8Array[]): Promise<Hash> => {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
};

/** RFC 6962: the hash of a leaf. */
export const leafHash = (entry: Uint8Array): Promise<Hash> => sha256(new Uint8Array([0]), entry);

/** RFC 6962: the hash of an interior node. */
export const nodeHash = (left: Uint8Array, right: Uint8Array): Promise<Hash> =>
  sha256(new Uint8Array([1]), left, right);

/** The hash of the empty tree. */
export const emptyRoot = (): Promise<Hash> => sha256();

/**
 * The nodes that appending the leaf at `index` completes, its own hash first, each with its
 * level: what the caller stores.
 */
export async function appendNodes(
  index: number,
  leaf: Hash,
  read: NodeReader,
): Promise<{ level: number; index: number; hash: Hash }[]> {
  const nodes = [{ level: 0, index, hash: leaf }];
  let hash = leaf;
  let i = index;
  for (let level = 0; i % 2 === 1; level++) {
    hash = await nodeHash(read(level, i - 1), hash);
    i = Math.floor(i / 2);
    nodes.push({ level: level + 1, index: i, hash });
  }
  return nodes;
}

const largestPowerBelow = (n: number) => {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
};

const isPowerOfTwo = (n: number) => n > 0 && (n & (n - 1)) === 0;

/** RFC 6962 MTH of the leaves [start, end): stored nodes where the range is one subtree. */
async function rangeHash(start: number, end: number, read: NodeReader): Promise<Hash> {
  const size = end - start;
  if (isPowerOfTwo(size) && start % size === 0) return read(Math.log2(size), start / size);
  const k = largestPowerBelow(size);
  return nodeHash(await rangeHash(start, start + k, read), await rangeHash(start + k, end, read));
}

/** The root of the tree of the first `size` leaves. */
export function treeRoot(size: number, read: NodeReader): Promise<Hash> {
  return size === 0 ? emptyRoot() : rangeHash(0, size, read);
}

/** RFC 9162 §2.1.3.1: the inclusion proof of leaf `index` in the tree of `size` leaves. */
export async function inclusionProof(
  index: number,
  size: number,
  read: NodeReader,
): Promise<Hash[]> {
  if (index < 0 || index >= size) throw new RangeError("The leaf is not in the tree.");
  const path = async (m: number, start: number, end: number): Promise<Hash[]> => {
    if (end - start === 1) return [];
    const k = largestPowerBelow(end - start);
    return m < k
      ? [...(await path(m, start, start + k)), await rangeHash(start + k, end, read)]
      : [...(await path(m - k, start + k, end)), await rangeHash(start, start + k, read)];
  };
  return path(index, 0, size);
}

/** RFC 9162 §2.1.4.1: the consistency proof between the trees of `old` and `size` leaves. */
export async function consistencyProof(
  old: number,
  size: number,
  read: NodeReader,
): Promise<Hash[]> {
  if (old < 1 || old > size) throw new RangeError("The old size is not in the tree.");
  const subproof = async (
    m: number,
    start: number,
    end: number,
    whole: boolean,
  ): Promise<Hash[]> => {
    const n = end - start;
    if (m === n) return whole ? [] : [await rangeHash(start, end, read)];
    const k = largestPowerBelow(n);
    return m <= k
      ? [...(await subproof(m, start, start + k, whole)), await rangeHash(start + k, end, read)]
      : [
          ...(await subproof(m - k, start + k, end, false)),
          await rangeHash(start, start + k, read),
        ];
  };
  return subproof(old, 0, size, true);
}

const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** RFC 9162 §2.1.3.2: whether `proof` puts `leaf` at `index` in the tree of `size` with `root`. */
export async function verifyInclusion(
  leaf: Hash,
  index: number,
  size: number,
  proof: Hash[],
  root: Hash,
): Promise<boolean> {
  if (index >= size) return false;
  let fn = index;
  let sn = size - 1;
  let r = leaf;
  for (const p of proof) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = await nodeHash(p, r);
      if (fn % 2 === 0)
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
    } else r = await nodeHash(r, p);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equal(r, root);
}

/** RFC 9162 §2.1.4.2: whether `proof` shows the tree (`size`, `root`) extends (`old`, `oldRoot`). */
export async function verifyConsistency(
  old: number,
  size: number,
  proof: Hash[],
  oldRoot: Hash,
  root: Hash,
): Promise<boolean> {
  if (old < 1 || old > size) return false;
  if (old === size) return proof.length === 0 && equal(oldRoot, root);
  const path = isPowerOfTwo(old) ? [oldRoot, ...proof] : proof;
  let fn = old - 1;
  let sn = size - 1;
  while (fn % 2 === 1) {
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  const [first, ...rest] = path;
  if (first === undefined) return false;
  let fr = first;
  let sr = first;
  for (const c of rest) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      fr = await nodeHash(c, fr);
      sr = await nodeHash(c, sr);
      while (fn % 2 === 0 && fn !== 0) {
        fn = Math.floor(fn / 2);
        sn = Math.floor(sn / 2);
      }
    } else sr = await nodeHash(sr, c);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equal(fr, oldRoot) && equal(sr, root);
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** C2SP tlog-checkpoint: the body a log signs. */
export const checkpointBody = (origin: string, size: number, root: Hash) =>
  `${origin}\n${size}\n${toBase64(root)}\n`;

/** C2SP signed-note: the key id of an Ed25519 key, the first 4 bytes of a hash of name and key. */
export async function noteKeyId(name: string, publicKey: Uint8Array): Promise<Uint8Array> {
  const hash = await sha256(new TextEncoder().encode(`${name}\n`), new Uint8Array([1]), publicKey);
  return hash.slice(0, 4);
}

/** C2SP signed-note: the body, a blank line, one signature line. */
export async function signedNote(
  body: string,
  name: string,
  keyId: Uint8Array,
  sign: (message: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>,
): Promise<string> {
  const signature = await sign(new TextEncoder().encode(body));
  const blob = new Uint8Array(keyId.length + signature.length);
  blob.set(keyId);
  blob.set(signature, keyId.length);
  return `${body}\n\u2014 ${name} ${toBase64(blob)}\n`;
}

/** C2SP tlog-tiles: the path of tile `index` (`x001/x234/067`), with `.p/<width>` when partial. */
export function tilePath(level: number | "entries", index: number, width = 256): string {
  const digits = String(index).padStart(Math.ceil(Math.max(String(index).length, 3) / 3) * 3, "0");
  const groups = digits.match(/\d{3}/g) ?? [];
  const n = groups.map((g, i) => (i < groups.length - 1 ? `x${g}` : g)).join("/");
  return `tile/${level}/${n}${width < 256 ? `.p/${width}` : ""}`;
}

/** The hashes of tile (`level`, `index`) in a tree of `size` leaves, as many as are complete. */
export function tileHashes(level: number, index: number, size: number, read: NodeReader): Hash[] {
  const height = 8 * level;
  const complete = Math.floor(size / 2 ** height);
  const first = index * 256;
  const width = Math.min(256, complete - first);
  const hashes: Hash[] = [];
  for (let i = 0; i < width; i++) hashes.push(read(height, first + i));
  return hashes;
}

/** C2SP tlog-tiles: an entry bundle, each entry as a big-endian 16-bit length then its bytes. */
export function entryBundle(entries: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(entries.reduce((n, e) => n + 2 + e.length, 0));
  let at = 0;
  for (const entry of entries) {
    out[at] = entry.length >> 8;
    out[at + 1] = entry.length & 0xff;
    out.set(entry, at + 2);
    at += 2 + entry.length;
  }
  return out;
}
