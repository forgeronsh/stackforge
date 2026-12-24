/**
 * The nightly backups of an Organization (P2-18): what its Org Host and every App Host hold,
 * compressed, then sealed with AES-256-GCM under a key of that Organization alone (HKDF of the
 * platform's backup secret), and kept 30 days in a bucket. The bucket sees only ciphertext; a
 * backup opened under another Organization's key, or changed by one byte, does not open.
 */

import type { TableDump } from "./dump.ts";

/** Where sealed backups are kept: an R2 bucket on Cloudflare (see {@link r2BackupStore}). */
export interface BackupStore {
  put(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  get(key: string): Promise<Uint8Array<ArrayBuffer> | null>;
  /** Every key under `prefix`, oldest first. */
  list(prefix: string): Promise<string[]>;
  delete(keys: string[]): Promise<void>;
}

/** How long a backup is kept, in days. */
export const BACKUP_DAYS = 30;

const MAGIC = new TextEncoder().encode("sfb1");
const IV_BYTES = 12;

async function organizationKey(secret: string, org: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  if (raw.length < 32) throw new Error("SF_BACKUP_KEY must hold at least 32 bytes (base64).");
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(`stackforge-backup\n${org}`),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function through(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** `value` as JSON, gzipped, sealed for `org`: `sfb1`, the IV, then the ciphertext. */
export async function sealBackup(
  secret: string,
  org: string,
  value: unknown,
): Promise<Uint8Array<ArrayBuffer>> {
  const plain = await through(
    new TextEncoder().encode(JSON.stringify(value)),
    new CompressionStream("gzip"),
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: MAGIC },
      await organizationKey(secret, org),
      plain,
    ),
  );
  const out = new Uint8Array(MAGIC.length + IV_BYTES + sealed.length);
  out.set(MAGIC);
  out.set(iv, MAGIC.length);
  out.set(sealed, MAGIC.length + IV_BYTES);
  return out;
}

/** Opens what {@link sealBackup} sealed for `org`; throws when it was not, or was changed. */
export async function openBackup(
  secret: string,
  org: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<unknown> {
  if (bytes.length < MAGIC.length + IV_BYTES || MAGIC.some((b, i) => bytes[i] !== b))
    throw new Error("Not a Stackforge backup.");
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(MAGIC.length, MAGIC.length + IV_BYTES),
      additionalData: MAGIC,
    },
    await organizationKey(secret, org),
    bytes.slice(MAGIC.length + IV_BYTES),
  );
  const json = await through(new Uint8Array(plain), new DecompressionStream("gzip"));
  return JSON.parse(new TextDecoder().decode(json));
}

/** A sealed piece of a backup, kept beside it: a big database takes many. */
export interface BackupPart {
  key: string;
  /** SHA-256 of the sealed bytes: a piece is never taken for another. */
  sha256: string;
  bytes: number;
}

/** The tables of one database in a backup: their schema, and where their rows are. */
export interface SavedTables {
  schema: TableDump["schema"];
  parts: BackupPart[];
}

/** Where the pieces of the backup `key` are kept (outside `<org>/`, which lists backups). */
export const backupPartsPrefix = (org: string, key: string) =>
  `${org}.parts/${key.slice(org.length + 1).replace(/\.sfb$/, "")}/`;

const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Seals and keeps the pieces of a backup, and opens them again, for one Organization. */
export class BackupParts {
  readonly #store: BackupStore;
  readonly #secret: string;
  readonly #org: string;

  constructor(store: BackupStore, secret: string, org: string) {
    this.#store = store;
    this.#secret = secret;
    this.#org = org;
  }

  async save(key: string, rows: TableDump["rows"]): Promise<BackupPart> {
    const sealed = await sealBackup(this.#secret, this.#org, rows);
    await this.#store.put(key, sealed);
    return { key, sha256: await digest(sealed), bytes: sealed.length };
  }

  /** The rows of a piece; throws when it is gone or is not the one that was kept. */
  async open(part: BackupPart): Promise<TableDump["rows"]> {
    const sealed = await this.#store.get(part.key);
    if (sealed === null || (await digest(sealed)) !== part.sha256)
      throw new Error(`The piece ${part.key} of the backup is missing or changed.`);
    return (await openBackup(this.#secret, this.#org, sealed)) as TableDump["rows"];
  }
}

/** Backups run each night between 01:00 and 04:00 UTC, at a minute fixed by the handle. */
export function nextBackupAt(handle: string, now: number): number {
  let spread = 0;
  for (const c of handle) spread = (spread * 31 + c.charCodeAt(0)) % 180;
  const day = new Date(now);
  const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 1, spread);
  return at > now ? at : at + 86_400_000;
}

/** The key of a backup taken at `at` (ms): sorted by name is sorted by time. */
export const backupKey = (org: string, at: number) =>
  `${org}/${new Date(at).toISOString().replace(/[:.]/g, "-")}.sfb`;

/**
 * What the console lists of a backup, kept beside it when it is taken (it is sealed, and the
 * bucket's keys say only when): its size, which apps and how many files it holds. Never a name
 * of a person nor any data: the same facts the Organization's own console shows.
 */
export interface BackupMeta {
  /** When it was taken, ISO. */
  at: string;
  /** The sealed bytes it takes in the bucket. */
  bytes: number;
  /** The apps whose data it holds. */
  apps: string[];
  /** How many files of those apps it holds, and their bytes (kept once, shared between backups). */
  files: number;
  filesBytes: number;
}

/** Where the {@link BackupMeta} of the backup `key` is kept (outside `<org>/`, which lists backups). */
export const backupMetaKey = (org: string, key: string) =>
  `${org}.meta/${key.slice(org.length + 1)}.json`;

/** The backups of an R2 bucket (binding `SF_BACKUP_BUCKET`). */
export function r2BackupStore(bucket: R2Bucket): BackupStore {
  return {
    async put(key, bytes) {
      await bucket.put(key, bytes);
    },
    async get(key) {
      const object = await bucket.get(key);
      return object === null ? null : new Uint8Array(await object.arrayBuffer());
    },
    async list(prefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor });
        keys.push(...page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return keys.sort();
    },
    async delete(keys) {
      // R2 deletes at most 1000 keys a call.
      for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
    },
  };
}
