/**
 * Files sent in parts (`blob.upload*`): what the host keeps of an upload while it lasts, and the
 * rules it follows whoever sends the parts, the app or a browser at a signed address. The parts
 * themselves are in the file store; here is which ones arrived, so that an upload cut halfway
 * goes on from there.
 */
import { hostError, limits } from "@stackforge/contracts/host-api";

import { Failure } from "./database.ts";
import type { SqlCell, SqlDriver } from "./driver.ts";
import { checkFile } from "./file-ops.ts";
import type { FileInfo, FileLimits, FileStore, SentPart } from "./files.ts";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_upload (id TEXT PRIMARY KEY, resource TEXT NOT NULL,
    key TEXT NOT NULL, size INTEGER, part_bytes INTEGER NOT NULL, content_type TEXT,
    metadata TEXT NOT NULL, only_new INTEGER NOT NULL, store TEXT NOT NULL,
    expires_at TEXT NOT NULL, done TEXT)`,
  `CREATE TABLE IF NOT EXISTS sf_upload_part (upload TEXT NOT NULL, part INTEGER NOT NULL,
    size INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (upload, part))`,
];

/** The tables of uploads: what is on its way is never part of a backup. */
export const isUploadTable = (table: string): boolean => table.startsWith("sf_upload");

const MIB = 1024 ** 2;

/** The size of the parts of a file: the usual one, or more when it would need too many parts. */
export function partBytesFor(size: number | null): number {
  if (size === null) return limits.blob_part_bytes;
  return Math.max(limits.blob_part_bytes, Math.ceil(size / limits.blob_parts / MIB) * MIB);
}

/** An upload as the host keeps it. */
export interface UploadRow {
  id: string;
  resource: string;
  key: string;
  size: number | null;
  partBytes: number;
  contentType: string | null;
  metadata: Record<string, string>;
  onlyNew: boolean;
  /** What the file store calls it. */
  store: string;
  expiresAt: string;
  /** The etag of the file, once it is whole. */
  done: string | null;
}

/** An upload as its sender sees it, without its address. */
export interface UploadState {
  id: string;
  key: string;
  size: number | null;
  part_bytes: number;
  parts: number | null;
  received: number[];
  complete: boolean;
  expires_at: string;
}

const refuse = (kind: "precondition_failed" | "too_large" | "malformed_call", message: string) =>
  new Failure(hostError(kind, message));

const gone = () =>
  refuse("precondition_failed", "This upload is unknown, given up or expired: start another.");

/** What a file store throws when the parts it holds are not those the host noted. */
export class PartsLost extends Error {
  /** The store forgot the whole upload, not just a part. */
  readonly upload: boolean;
  constructor(upload: boolean) {
    super("The file store does not hold the parts of this upload.");
    this.upload = upload;
  }
}

/** The bookkeeping, in the host's SQLite. */
export class UploadLedger {
  readonly #sql: SqlDriver;
  constructor(sql: SqlDriver) {
    this.#sql = sql;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  open(row: UploadRow): void {
    this.#sql.exec(
      `INSERT INTO sf_upload (id, resource, key, size, part_bytes, content_type, metadata,
         only_new, store, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.resource,
        row.key,
        row.size,
        row.partBytes,
        row.contentType,
        JSON.stringify(row.metadata),
        row.onlyNew ? 1 : 0,
        row.store,
        row.expiresAt,
      ],
    );
  }

  #rows(where: string, params: string[]): UploadRow[] {
    return this.#sql
      .exec(
        `SELECT id, resource, key, size, part_bytes, content_type, metadata, only_new, store,
           expires_at, done FROM sf_upload WHERE ${where}`,
        params,
      )
      .rows.map((r: SqlCell[]) => ({
        id: String(r[0]),
        resource: String(r[1]),
        key: String(r[2]),
        size: r[3] === null ? null : Number(r[3]),
        partBytes: Number(r[4]),
        contentType: r[5] === null ? null : String(r[5]),
        metadata: JSON.parse(String(r[6])) as Record<string, string>,
        onlyNew: Number(r[7]) === 1,
        store: String(r[8]),
        expiresAt: String(r[9]),
        done: r[10] === null ? null : String(r[10]),
      }));
  }

  find(id: string): UploadRow | null {
    return this.#rows("id = ?", [id])[0] ?? null;
  }

  /** A few uploads whose time is over. */
  expired(now: string): UploadRow[] {
    return this.#rows("expires_at <= ? LIMIT 20", [now]);
  }

  parts(id: string): SentPart[] {
    return this.#sql
      .exec("SELECT part, size, etag FROM sf_upload_part WHERE upload = ? ORDER BY part", [id])
      .rows.map((r) => ({ part: Number(r[0]), size: Number(r[1]), etag: String(r[2]) }));
  }

  setPart(id: string, sent: SentPart): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO sf_upload_part (upload, part, size, etag) VALUES (?, ?, ?, ?)",
      [id, sent.part, sent.size, sent.etag],
    );
  }

  /** The parts are not needed any more; `done` keeps the answer to a repeated finish. */
  finish(id: string, etag: string): void {
    this.#sql.exec("UPDATE sf_upload SET done = ? WHERE id = ?", [etag, id]);
    this.forgetParts(id);
  }

  forgetParts(id: string): void {
    this.#sql.exec("DELETE FROM sf_upload_part WHERE upload = ?", [id]);
  }

  drop(id: string): void {
    this.forgetParts(id);
    this.#sql.exec("DELETE FROM sf_upload WHERE id = ?", [id]);
  }
}

export interface NewUpload {
  key: string;
  size?: number;
  content_type?: string;
  metadata?: Record<string, string>;
  if_none_match?: "*";
  expires_seconds: number;
}

/** The uploads of one app: the rules, on the ledger and the file store. */
export class Uploads {
  readonly #ledger: UploadLedger;
  readonly #files: FileStore;
  readonly #limit: FileLimits | undefined;
  readonly #clock: { now(): string; nextId(prefix: string): string };
  readonly #room: (bytes: number, written: boolean) => Promise<void>;

  constructor(
    ledger: UploadLedger,
    files: FileStore,
    limit: FileLimits | undefined,
    clock: { now(): string; nextId(prefix: string): string },
    /** Refuses what the app has no room for: before the parts, then when the file is made. */
    room: (bytes: number, written: boolean) => Promise<void>,
  ) {
    this.#ledger = ledger;
    this.#files = files;
    this.#limit = limit;
    this.#clock = clock;
    this.#room = room;
  }

  async open(resource: string, a: NewUpload): Promise<UploadState> {
    const size = a.size ?? null;
    checkFile(this.#limit, size ?? 0, a.content_type);
    if (a.if_none_match === "*") await this.#mustBeNew(resource, a.key);
    await this.#room(size ?? 1, false);
    const now = this.#clock.now();
    for (const old of this.#ledger.expired(now)) await this.#forget(old);
    const file = {
      key: a.key,
      contentType: a.content_type ?? null,
      metadata: a.metadata ?? {},
    };
    const row: UploadRow = {
      id: this.#clock.nextId("upl"),
      resource,
      key: a.key,
      size,
      partBytes: partBytesFor(size),
      contentType: file.contentType,
      metadata: file.metadata,
      onlyNew: a.if_none_match === "*",
      store: await this.#files.startUpload(resource, file),
      expiresAt: new Date(Date.parse(now) + a.expires_seconds * 1000)
        .toISOString()
        .replace(".000Z", "Z"),
      done: null,
    };
    this.#ledger.open(row);
    return this.#state(row);
  }

  /** The upload, unless it is unknown, of another resource, or over. */
  find(id: string, resource?: string): UploadRow | null {
    const row = this.#ledger.find(id);
    if (row === null || (resource !== undefined && row.resource !== resource)) return null;
    return row.expiresAt > this.#clock.now() ? row : null;
  }

  status(id: string, resource?: string): UploadState | null {
    const row = this.find(id, resource);
    return row === null ? null : this.#state(row);
  }

  /** Refuses a part that does not belong to the upload, before its bytes go anywhere. */
  expect(id: string, part: number, size: number, resource?: string): UploadRow {
    const row = this.find(id, resource);
    if (row === null) throw gone();
    if (row.done !== null) throw refuse("precondition_failed", "This upload is complete already.");
    if (!Number.isInteger(part) || part < 1 || part > limits.blob_parts)
      throw refuse("malformed_call", `A part has a number from 1 to ${limits.blob_parts}.`);
    if (row.size === null) {
      if (size < 1 || size > row.partBytes)
        throw refuse("malformed_call", `A part holds 1 to ${row.partBytes} bytes.`);
      checkFile(this.#limit, (part - 1) * row.partBytes + size, row.contentType ?? undefined);
      return row;
    }
    const wanted = Math.min(row.partBytes, row.size - (part - 1) * row.partBytes);
    if (wanted < 1)
      throw refuse("malformed_call", `This file has ${this.#count(row)} parts, not ${part}.`);
    if (size !== wanted)
      throw refuse("malformed_call", `Part ${part} holds ${wanted} bytes, not ${size}.`);
    return row;
  }

  /** A part sent through the host itself. */
  async part(resource: string, id: string, part: number, body: Uint8Array): Promise<string> {
    const row = this.expect(id, part, body.length, resource);
    const etag = await this.#files.putPart(resource, row.key, row.store, part, body);
    this.arrived(id, { part, size: body.length, etag });
    return etag;
  }

  /** Notes a part the file store has, unless the upload ended meanwhile. */
  arrived(id: string, sent: SentPart): boolean {
    const row = this.find(id);
    if (row === null || row.done !== null) return false;
    this.#ledger.setPart(id, sent);
    return true;
  }

  async complete(id: string, resource?: string): Promise<FileInfo> {
    const row = this.find(id, resource);
    if (row === null) throw gone();
    if (row.done !== null) {
      const object = await this.#files.head(row.resource, row.key);
      if (object !== null) return object;
      throw refuse("precondition_failed", "This upload is complete, and its file deleted since.");
    }
    const parts = this.#ledger.parts(id);
    this.#checkWhole(row, parts);
    if (row.onlyNew) await this.#mustBeNew(row.resource, row.key);
    await this.#room(
      parts.reduce((sum, p) => sum + p.size, 0),
      true,
    );
    let object: FileInfo | null;
    if (parts.length === 0) {
      // An empty file has no part: it is written at once.
      object = await this.#files.put(row.resource, {
        key: row.key,
        body: new Uint8Array(),
        contentType: row.contentType,
        metadata: row.metadata,
      });
      await this.#files.dropUpload(row.resource, row.key, row.store);
      if (object === null) throw gone();
    } else {
      try {
        object = await this.#files.finishUpload(row.resource, row.key, row.store, parts);
      } catch (error) {
        if (!(error instanceof PartsLost)) throw error;
        if (error.upload) {
          // Two finishes at once: the other one won.
          const done = this.#ledger.find(id)?.done ?? null;
          const found = done === null ? null : await this.#files.head(row.resource, row.key);
          if (found !== null) return found;
          this.#ledger.drop(id);
          throw gone();
        }
        this.#ledger.forgetParts(id);
        throw refuse("precondition_failed", "The parts are not whole any more: send them again.");
      }
    }
    this.#ledger.finish(id, object.etag);
    return object;
  }

  async abort(id: string, resource?: string): Promise<boolean> {
    const row = this.find(id, resource);
    if (row === null || row.done !== null) return false;
    await this.#forget(row);
    return true;
  }

  async #forget(row: UploadRow): Promise<void> {
    if (row.done === null) await this.#files.dropUpload(row.resource, row.key, row.store);
    this.#ledger.drop(row.id);
  }

  async #mustBeNew(resource: string, key: string): Promise<void> {
    if ((await this.#files.head(resource, key)) !== null)
      throw refuse("precondition_failed", `The blob \`${key}\` already exists.`);
  }

  #checkWhole(row: UploadRow, parts: SentPart[]): void {
    const count = row.size === null ? parts.length : this.#count(row);
    const missing: number[] = [];
    const have = new Set(parts.map((p) => p.part));
    const last = row.size === null ? (parts.at(-1)?.part ?? 0) : count;
    for (let n = 1; n <= last && missing.length < 5; n += 1) if (!have.has(n)) missing.push(n);
    if (missing.length > 0)
      throw refuse(
        "precondition_failed",
        `This upload is not whole: part ${missing.join(", ")}${missing.length === 5 ? "..." : ""} missing.`,
      );
    const short = parts.slice(0, -1).find((p) => p.size !== row.partBytes);
    if (short !== undefined)
      throw refuse(
        "precondition_failed",
        `Part ${short.part} is not the last one: it must hold ${row.partBytes} bytes.`,
      );
  }

  #count(row: { size: number | null; partBytes: number }): number {
    return Math.ceil((row.size ?? 0) / row.partBytes);
  }

  #state(row: UploadRow): UploadState {
    return {
      id: row.id,
      key: row.key,
      size: row.size,
      part_bytes: row.partBytes,
      parts: row.size === null ? null : this.#count(row),
      received: this.#ledger.parts(row.id).map((p) => p.part),
      complete: row.done !== null,
      expires_at: row.expiresAt,
    };
  }
}
