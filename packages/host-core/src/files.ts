import { hostError } from "@stackforge/contracts/host-api";

import { Failure } from "./failure.ts";

/**
 * Files (the `blob` resource): the limits an app declares, and where the bytes are kept. The host
 * checks the limits whatever the store is; the Local Runtime keeps files in its SQLite, Forgeron
 * Cloud keeps them in an object store in Europe, and the app sees the same ops.
 */

/** What the manifest's `resources.blob` asks of the host: the largest file and the accepted types. */
export interface FileLimits {
  maxBytes: number;
  types: string[];
}

const UNITS: Record<string, number> = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

/** `25MB` as bytes (binary units), or null for anything else. */
export function parseSize(size: string): number | null {
  const found = /^([1-9][0-9]*)(KB|MB|GB)$/.exec(size);
  const unit = found?.[2];
  return found === null || unit === undefined ? null : Number(found[1]) * (UNITS[unit] ?? 0);
}

/** The limits of a manifest's file store, or null when it declares none (or none valid). */
export function fileLimits(manifest: Record<string, unknown>): FileLimits | null {
  const resources = manifest.resources as { blob?: { maxSize?: unknown; types?: unknown } } | null;
  const blob = resources?.blob;
  if (blob === undefined || blob === null || typeof blob.maxSize !== "string") return null;
  const maxBytes = parseSize(blob.maxSize);
  if (maxBytes === null || !Array.isArray(blob.types)) return null;
  return {
    maxBytes,
    types: blob.types.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase()),
  };
}

/** Whether a media type is accepted: exact (`application/pdf`), `image/*` or `*`. */
export function typeAccepted(types: readonly string[], contentType: string | undefined): boolean {
  const type = (contentType ?? "application/octet-stream").split(";")[0]?.trim().toLowerCase();
  if (type === undefined || type === "") return false;
  return types.some((accepted) => {
    if (accepted === "*" || accepted === "*/*") return true;
    if (accepted.endsWith("/*")) return type.startsWith(accepted.slice(0, -1));
    return accepted === type;
  });
}

const TYPES: Record<string, string> = {
  csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  jsonl: "application/x-ndjson",
  mp4: "video/mp4",
  parquet: "application/vnd.apache.parquet",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webp: "image/webp",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};

/** The media type a file name says (`type_of` of sf-host): that of the files a compute leaves. */
export const typeOfName = (name: string): string =>
  TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** One stored file, without its bytes. */
export interface FileInfo {
  key: string;
  size: number;
  etag: string;
  content_type: string | null;
  uploaded_at: string;
  metadata: Record<string, string>;
}

/** A part of an upload that the file store holds. */
export interface SentPart {
  part: number;
  size: number;
  etag: string;
}

/** The ops `blob.*` on an object store. `resource` is the name of the declared store. */
export interface FileStore {
  head(resource: string, key: string): Promise<FileInfo | null>;
  get(
    resource: string,
    key: string,
    range?: { offset: number; length?: number },
    /** Past this many bytes to answer, a {@link Failure} (`too_large`) instead of the bytes. */
    max?: number,
  ): Promise<{ info: FileInfo; body: Uint8Array } | null>;
  /** Writes the file; null when a precondition (`if_match`, `if_none_match`) is not met. */
  put(
    resource: string,
    file: {
      key: string;
      body: Uint8Array;
      contentType: string | null;
      metadata: Record<string, string>;
      ifMatch?: string;
      ifNoneMatch?: "*";
    },
  ): Promise<FileInfo | null>;
  delete(resource: string, keys: string[]): Promise<number>;
  list(
    resource: string,
    query: { prefix: string; delimiter?: string; cursor: string | null; limit: number },
  ): Promise<{ objects: FileInfo[]; prefixes: string[]; cursor: string | null }>;
  /** Opens an upload in parts; what it returns names it in the calls below. */
  startUpload(
    resource: string,
    file: { key: string; contentType: string | null; metadata: Record<string, string> },
  ): Promise<string>;
  /** Keeps a part, in place of the one of the same number; returns its etag. */
  putPart(
    resource: string,
    key: string,
    upload: string,
    part: number,
    body: Uint8Array,
  ): Promise<string>;
  /** Makes the file of its parts; throws `PartsLost` when the store lacks one. */
  finishUpload(resource: string, key: string, upload: string, parts: SentPart[]): Promise<FileInfo>;
  /** Forgets an upload and its parts; nothing when it is gone already. */
  dropUpload(resource: string, key: string, upload: string): Promise<void>;
}

/** Where a range starts and how many bytes it holds in a file of `size` bytes. */
export function clip(
  size: number,
  range?: { offset: number; length?: number },
): { offset: number; length: number } {
  const offset = Math.min(range?.offset ?? 0, size);
  return { offset, length: Math.min(range?.length ?? size, size - offset) };
}

/** Refuses to answer more bytes at once than `max`. */
export function checkRead(length: number, max: number | undefined): void {
  if (max !== undefined && length > max)
    throw new Failure(
      hostError(
        "too_large",
        `A read answers at most ${max} bytes: ask for a range, or hand out an address (blob.url).`,
      ),
    );
}
