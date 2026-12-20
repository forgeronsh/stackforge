import type { HostState } from "./state.ts";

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

/** One stored file, without its bytes. */
export interface FileInfo {
  key: string;
  size: number;
  etag: string;
  content_type: string | null;
  uploaded_at: string;
  metadata: Record<string, string>;
}

/** The ops `blob.*` on an object store. `resource` is the name of the declared store. */
export interface FileStore {
  head(resource: string, key: string): Promise<FileInfo | null>;
  get(
    resource: string,
    key: string,
    range?: { offset: number; length?: number },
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
}

/** `store`, after the files of the host's SQLite have moved into it (once per host instance). */
export function withLegacyFiles(store: FileStore, state: HostState): FileStore {
  let moved: Promise<void> | null = null;
  const move = async () => {
    for (;;) {
      const batch = state.takeLegacyBlobs(20);
      if (batch.length === 0) return;
      for (const file of batch) {
        const saved = await store.put(file.resource, {
          key: file.key,
          body: file.body,
          contentType: file.contentType,
          metadata: file.metadata,
        });
        if (saved === null) throw new Error("A file could not move to the object store.");
        state.dropLegacyBlob(file.resource, file.key);
      }
    }
  };
  const ready = () => {
    moved ??= move().catch((error: unknown) => {
      moved = null;
      throw error;
    });
    return moved;
  };
  return {
    head: async (r, k) => (await ready(), store.head(r, k)),
    get: async (r, k, range) => (await ready(), store.get(r, k, range)),
    put: async (r, f) => (await ready(), store.put(r, f)),
    delete: async (r, k) => (await ready(), store.delete(r, k)),
    list: async (r, q) => (await ready(), store.list(r, q)),
  };
}
