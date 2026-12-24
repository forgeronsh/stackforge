import { checkRead, clip, type FileInfo, type FileStore } from "./files.ts";
import type { HostState } from "./state.ts";

/** The files of a host without an object store: in its SQLite, as the tests' host keeps them. */
export function stateFiles(state: HostState): FileStore {
  type Listed = { objects: FileInfo[]; prefixes: string[]; cursor: string | null };
  const head = (resource: string, key: string) =>
    (state.blob("blob.head", resource, { key }) as { object: FileInfo | null }).object;
  return {
    head: async (resource, key) => head(resource, key),
    get: async (resource, key, range, max) => {
      const info = head(resource, key);
      if (info === null) return null;
      const { offset, length } = clip(info.size, range);
      checkRead(length, max);
      return { info, body: state.blobBody(resource, key).subarray(offset, offset + length) };
    },
    put: async (resource, file) => state.putBlob(resource, file),
    delete: async (resource, keys) =>
      (state.blob("blob.delete", resource, { keys }) as { deleted: number }).deleted,
    list: async (resource, query) => state.blob("blob.list", resource, { ...query }) as Listed,
    startUpload: async (resource, file) => state.startUpload(resource, file),
    putPart: async (_resource, _key, upload, part, body) => state.putPart(upload, part, body),
    finishUpload: async (resource, key, upload, parts) =>
      state.finishUpload(resource, key, upload, parts),
    dropUpload: async (_resource, _key, upload) => state.dropUpload(upload),
  };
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
    get: async (r, k, range, max) => (await ready(), store.get(r, k, range, max)),
    put: async (r, f) => (await ready(), store.put(r, f)),
    delete: async (r, k) => (await ready(), store.delete(r, k)),
    list: async (r, q) => (await ready(), store.list(r, q)),
    startUpload: async (r, f) => (await ready(), store.startUpload(r, f)),
    putPart: (r, k, u, n, body) => store.putPart(r, k, u, n, body),
    finishUpload: (r, k, u, parts) => store.finishUpload(r, k, u, parts),
    dropUpload: (r, k, u) => store.dropUpload(r, k, u),
  };
}
