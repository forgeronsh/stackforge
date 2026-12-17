/** The public log's tree: roots, proofs, checkpoints and tiles against their specifications. */
import { describe, expect, it } from "vitest";

import {
  appendNodes,
  checkpointBody,
  consistencyProof,
  emptyRoot,
  entryBundle,
  inclusionProof,
  leafHash,
  nodeHash,
  noteKeyId,
  signedNote,
  tileHashes,
  tilePath,
  treeRoot,
  verifyConsistency,
  verifyInclusion,
  type Hash,
} from "./tlog.ts";

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** A tree in memory, grown leaf by leaf as the log grows it. */
async function grow(count: number) {
  const nodes = new Map<string, Hash>();
  const read = (level: number, index: number) => {
    const hash = nodes.get(`${level}/${index}`);
    if (hash === undefined) throw new Error(`no node ${level}/${index}`);
    return hash;
  };
  const leaves: Hash[] = [];
  for (let i = 0; i < count; i++) {
    const leaf = await leafHash(new TextEncoder().encode(`entry ${i}`));
    leaves.push(leaf);
    for (const node of await appendNodes(i, leaf, read))
      nodes.set(`${node.level}/${node.index}`, node.hash);
  }
  return { read, leaves };
}

/** RFC 6962 MTH, straight from its definition. */
async function naiveRoot(leaves: Hash[]): Promise<Hash> {
  if (leaves.length === 0) return emptyRoot();
  if (leaves.length === 1) return leaves[0] as Hash;
  let k = 1;
  while (k * 2 < leaves.length) k *= 2;
  return nodeHash(await naiveRoot(leaves.slice(0, k)), await naiveRoot(leaves.slice(k)));
}

describe("the log's tree", () => {
  it("hashes as RFC 6962 (the empty tree, and every size up to 40)", async () => {
    expect(hex(await emptyRoot())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    const { read, leaves } = await grow(40);
    for (let size = 1; size <= 40; size++)
      expect(hex(await treeRoot(size, read))).toBe(hex(await naiveRoot(leaves.slice(0, size))));
  });

  it("proves inclusion and consistency, and refuses a wrong proof", async () => {
    const { read, leaves } = await grow(23);
    const stranger = await leafHash(new TextEncoder().encode("not an entry"));
    for (const size of [1, 2, 7, 8, 13, 23]) {
      const root = await treeRoot(size, read);
      for (let i = 0; i < size; i++) {
        const proof = await inclusionProof(i, size, read);
        expect(await verifyInclusion(leaves[i] as Hash, i, size, proof, root)).toBe(true);
        expect(await verifyInclusion(stranger, i, size, proof, root)).toBe(false);
      }
      for (let old = 1; old <= size; old++) {
        const proof = await consistencyProof(old, size, read);
        const oldRoot = await treeRoot(old, read);
        expect(await verifyConsistency(old, size, proof, oldRoot, root)).toBe(true);
        expect(await verifyConsistency(old, size, proof, stranger, root)).toBe(false);
      }
    }
  });

  it("writes checkpoints as C2SP signed notes", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
    );
    const id = await noteKeyId("log.forgeron.test/builds", raw);
    const body = checkpointBody("log.forgeron.test/builds", 3, await emptyRoot());
    expect(body).toBe(
      "log.forgeron.test/builds\n3\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n",
    );
    const note = await signedNote(
      body,
      "log.forgeron.test/builds",
      id,
      async (m) =>
        new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, m)),
    );
    const [, line] = note.split("\n\n");
    const match = /^\u2014 log\.forgeron\.test\/builds ([A-Za-z0-9+/=]+)\n$/.exec(line ?? "");
    const blob = Uint8Array.from(atob(match?.[1] ?? ""), (c) => c.charCodeAt(0));
    expect(blob.slice(0, 4)).toEqual(id);
    expect(
      await crypto.subtle.verify(
        { name: "Ed25519" },
        pair.publicKey,
        blob.slice(4),
        new TextEncoder().encode(body),
      ),
    ).toBe(true);
  });

  it("names and fills tiles as C2SP tlog-tiles", async () => {
    expect(tilePath(0, 5)).toBe("tile/0/005");
    expect(tilePath(1, 1234067)).toBe("tile/1/x001/x234/067");
    expect(tilePath("entries", 0, 3)).toBe("tile/entries/000.p/3");
    const { read, leaves } = await grow(300);
    expect(tileHashes(0, 0, 300, read)).toEqual(leaves.slice(0, 256));
    expect(tileHashes(0, 1, 300, read)).toEqual(leaves.slice(256, 300));
    // Level 1 holds the roots of whole 256-leaf subtrees: one so far.
    expect(tileHashes(1, 0, 300, read)).toEqual([await treeRoot(256, read)]);
    expect(entryBundle([new Uint8Array([7]), new Uint8Array(0)])).toEqual(
      new Uint8Array([0, 1, 7, 0, 0]),
    );
  });
});
