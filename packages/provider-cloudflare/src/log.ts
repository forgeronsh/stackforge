/**
 * The public log of build seals (P2-19): one Durable Object holds the tree, its entries and its
 * signed checkpoint, and answers as a C2SP tlog-tiles log (`/checkpoint`, `/tile/…`). The Seal
 * Worker appends each seal before it gives the seal out, so a seal nobody can find in the log is
 * a seal Forgeron Cloud did not make.
 *
 * Tiles are read from the Durable Object's rows for now; a copy on R2 behind a cache comes with
 * the real traffic (measurements postponed).
 */
import { DurableObject } from "cloudflare:workers";

import {
  appendNodes,
  checkpointBody,
  consistencyProof,
  entryBundle,
  inclusionProof,
  leafHash,
  noteKeyId,
  signedNote,
  tileHashes,
  treeRoot,
  type Hash,
} from "./tlog.ts";

/** The bindings of the log. */
export interface LogBindings {
  /** The log's name, which checkpoints start with (`log.<domain>/builds`). */
  SF_LOG_ORIGIN?: string;
  /** The checkpoint key, Ed25519 PKCS #8 in base64: development only, a KMS key in production. */
  SF_LOG_KEY?: string;
}

/** What signs checkpoints: the note's key name, its key id, and the signing itself. */
export interface CheckpointKey {
  name: string;
  keyId: Uint8Array;
  sign(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
}

/** The largest entry the tiles can hold (a 16-bit length). */
export const LOG_ENTRY_BYTES = 65_535;

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

const TILE = /^\/tile\/(entries|[0-9]+)\/((?:x[0-9]{3}\/)*[0-9]{3})(?:\.p\/([0-9]{1,3}))?$/;

export class LogObject extends DurableObject<LogBindings> {
  #key: Promise<CheckpointKey | null> | undefined;

  constructor(ctx: DurableObjectState, env: LogBindings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS log_entry (idx INTEGER PRIMARY KEY,
      body BLOB NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS log_node (level INTEGER NOT NULL,
      idx INTEGER NOT NULL, hash BLOB NOT NULL, PRIMARY KEY (level, idx))`);
  }

  /** The checkpoint key: `SF_LOG_KEY` by default. */
  protected async checkpointKey(): Promise<CheckpointKey | null> {
    const pkcs8 = this.env.SF_LOG_KEY;
    if (pkcs8 === undefined) return null;
    const bytes = Uint8Array.from(atob(pkcs8), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, true, ["sign"]);
    const jwk = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
    const x = (jwk.x ?? "").replaceAll("-", "+").replaceAll("_", "/");
    const publicKey = Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
    const name = this.#origin();
    return {
      name,
      keyId: await noteKeyId(name, publicKey),
      sign: async (message) =>
        new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, message)),
    };
  }

  #origin(): string {
    return this.env.SF_LOG_ORIGIN ?? "log.forgeron.test/builds";
  }

  #size(): number {
    return Number(this.ctx.storage.sql.exec("SELECT count(*) AS n FROM log_entry").one().n);
  }

  #read = (level: number, index: number): Hash => {
    const row = this.ctx.storage.sql
      .exec("SELECT hash FROM log_node WHERE level = ? AND idx = ?", level, index)
      .toArray()[0];
    if (row === undefined) throw new Error(`The log has no node ${level}/${index}.`);
    return new Uint8Array(row.hash as ArrayBuffer);
  };

  /** Appends an entry; its index and the log's new size. */
  async append(
    entry: Uint8Array<ArrayBuffer>,
  ): Promise<{ ok: true; index: number; size: number } | { ok: false; reason: "too_large" }> {
    if (entry.byteLength > LOG_ENTRY_BYTES) return { ok: false, reason: "too_large" };
    // One append at a time: the nodes of the next one depend on this one's.
    return this.ctx.blockConcurrencyWhile(async () => {
      const index = this.#size();
      const nodes = await appendNodes(index, await leafHash(entry), this.#read);
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("INSERT INTO log_entry (idx, body) VALUES (?, ?)", index, entry);
        for (const node of nodes)
          this.ctx.storage.sql.exec(
            "INSERT INTO log_node (level, idx, hash) VALUES (?, ?, ?)",
            node.level,
            node.index,
            node.hash,
          );
      });
      return { ok: true as const, index, size: index + 1 };
    });
  }

  /** The signed checkpoint of the log as it is (C2SP tlog-checkpoint); `null` without a key. */
  async checkpoint(): Promise<string | null> {
    this.#key ??= this.checkpointKey();
    const key = await this.#key;
    if (key === null) return null;
    const size = this.#size();
    const body = checkpointBody(this.#origin(), size, await treeRoot(size, this.#read));
    return signedNote(body, key.name, key.keyId, key.sign);
  }

  /** The inclusion proof of entry `index` in the tree of `size` entries, base64 hashes. */
  async inclusion(index: number, size: number): Promise<string[] | null> {
    if (!(index >= 0 && index < size && size <= this.#size())) return null;
    return (await inclusionProof(index, size, this.#read)).map(toBase64);
  }

  /** The consistency proof between the trees of `old` and `size` entries, base64 hashes. */
  async consistency(old: number, size: number): Promise<string[] | null> {
    if (!(old >= 1 && old <= size && size <= this.#size())) return null;
    return (await consistencyProof(old, size, this.#read)).map(toBase64);
  }

  /** The log's public read API: `/checkpoint` and the tiles. */
  override async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") return new Response("Method not allowed.", { status: 405 });
    const path = new URL(request.url).pathname;
    if (path === "/checkpoint") {
      const note = await this.checkpoint();
      return note === null
        ? new Response("The log has no key.", { status: 503 })
        : new Response(note, {
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
    }
    const tile = TILE.exec(path);
    if (tile === null) return new Response("Not found.", { status: 404 });
    const [, level = "", n = "", partial] = tile;
    const index = Number(n.replaceAll("x", "").replaceAll("/", ""));
    const width = partial === undefined ? 256 : Number(partial);
    if (width < 1 || width > 256) return new Response("Not found.", { status: 404 });
    const size = this.#size();
    let body: Uint8Array<ArrayBuffer>;
    if (level === "entries") {
      const first = index * 256;
      if (first + width > size) return new Response("Not found.", { status: 404 });
      const rows = this.ctx.storage.sql
        .exec(
          "SELECT body FROM log_entry WHERE idx >= ? AND idx < ? ORDER BY idx",
          first,
          first + width,
        )
        .toArray();
      body = entryBundle(rows.map((r) => new Uint8Array(r.body as ArrayBuffer)));
    } else {
      const hashes = tileHashes(Number(level), index, size, this.#read);
      if (hashes.length < width) return new Response("Not found.", { status: 404 });
      body = new Uint8Array(width * 32);
      hashes.slice(0, width).forEach((hash, i) => body.set(hash, i * 32));
    }
    // A full tile never changes; a partial one is replaced by a wider one.
    return new Response(body, {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control":
          partial === undefined ? "public, max-age=31536000, immutable" : "public, max-age=60",
      },
    });
  }
}
