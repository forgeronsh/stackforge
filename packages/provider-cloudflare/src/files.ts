/**
 * The files of the apps (`blob.*` of host-api/1) on R2, in the European jurisdiction: the App Host
 * keeps their metadata nowhere, the bucket is the only copy.
 */
import {
  checkRead,
  clip,
  partBytesFor,
  PartsLost,
  type FileInfo,
  type FileStore,
} from "@stackforge/host-core";

/** Whether R2 refused with one of these codes: it writes them at the end of its messages. */
const refusedWith = (error: unknown, ...codes: number[]): boolean =>
  error instanceof Error && codes.some((code) => error.message.includes(`(${code})`));

const NO_SUCH_UPLOAD = 10024;
const INVALID_PART = 10025;
const RANGE_PAST_THE_END = 10039;
const PARTS_OF_OTHER_SIZES = 10048;

/** The objects of an App Host live under `files/<host id>/<resource>/<key>`. */
export const prefixOf = (host: string, resource: string) => `files/${host}/${resource}/`;

function describe(object: R2Object, base: string): FileInfo {
  return {
    key: object.key.slice(base.length),
    size: object.size,
    etag: object.etag,
    content_type: object.httpMetadata?.contentType ?? null,
    uploaded_at: object.uploaded.toISOString().replace(".000Z", "Z"),
    metadata: object.customMetadata ?? {},
  };
}

export function r2FileStore(bucket: R2Bucket, host: string): FileStore {
  return {
    async head(resource, key) {
      const base = prefixOf(host, resource);
      const object = await bucket.head(base + key);
      return object === null ? null : describe(object, base);
    },
    async get(resource, key, range, max) {
      const base = prefixOf(host, resource);
      let object: R2ObjectBody | null;
      try {
        object = await bucket.get(base + key, range === undefined ? {} : { range });
      } catch (error) {
        if (!refusedWith(error, RANGE_PAST_THE_END)) throw error;
        const found = await bucket.head(base + key);
        return found === null ? null : { info: describe(found, base), body: new Uint8Array() };
      }
      if (object === null) return null;
      try {
        checkRead(clip(object.size, range).length, max);
      } catch (error) {
        await object.body.cancel();
        throw error;
      }
      return {
        info: describe(object, base),
        body: new Uint8Array(await object.arrayBuffer()),
      };
    },
    async put(resource, file) {
      const base = prefixOf(host, resource);
      const onlyIf: R2Conditional | undefined =
        file.ifNoneMatch === "*"
          ? { etagDoesNotMatch: "*" }
          : file.ifMatch === undefined
            ? undefined
            : { etagMatches: file.ifMatch };
      // R2 compares a missing object with `etagMatches` as a failed condition: null, as wanted.
      const object = await bucket.put(base + file.key, file.body, {
        ...(onlyIf === undefined ? {} : { onlyIf }),
        ...(file.contentType === null ? {} : { httpMetadata: { contentType: file.contentType } }),
        customMetadata: file.metadata,
      });
      return object === null ? null : describe(object, base);
    },
    async delete(resource, keys) {
      const base = prefixOf(host, resource);
      // R2 does not say how many keys existed: count them first.
      let deleted = 0;
      for (const key of keys) if ((await bucket.head(base + key)) !== null) deleted += 1;
      for (let i = 0; i < keys.length; i += 1000)
        await bucket.delete(keys.slice(i, i + 1000).map((key) => base + key));
      return deleted;
    },
    async list(resource, query) {
      const base = prefixOf(host, resource);
      const page = await bucket.list({
        prefix: base + query.prefix,
        limit: query.limit,
        include: ["httpMetadata", "customMetadata"],
        ...(query.delimiter === undefined ? {} : { delimiter: query.delimiter }),
        ...(query.cursor === null ? {} : { cursor: query.cursor }),
      });
      return {
        objects: page.objects.map((o) => describe(o, base)),
        prefixes: page.delimitedPrefixes.map((p) => p.slice(base.length)),
        cursor: page.truncated ? page.cursor : null,
      };
    },
    async startUpload(resource, file) {
      const upload = await bucket.createMultipartUpload(prefixOf(host, resource) + file.key, {
        ...(file.contentType === null ? {} : { httpMetadata: { contentType: file.contentType } }),
        customMetadata: file.metadata,
      });
      return upload.uploadId;
    },
    putPart: (resource, key, upload, part, body) =>
      sendPart(bucket, prefixOf(host, resource) + key, upload, part, body),
    async finishUpload(resource, key, upload, parts) {
      const base = prefixOf(host, resource);
      try {
        await bucket
          .resumeMultipartUpload(base + key, upload)
          .complete(parts.map((p) => ({ partNumber: p.part, etag: p.etag })));
      } catch (error) {
        if (refusedWith(error, NO_SUCH_UPLOAD)) throw new PartsLost(true);
        if (refusedWith(error, INVALID_PART, PARTS_OF_OTHER_SIZES)) throw new PartsLost(false);
        throw error;
      }
      const object = await bucket.head(base + key);
      if (object === null) throw new PartsLost(true);
      return describe(object, base);
    },
    async dropUpload(resource, key, upload) {
      try {
        await bucket.resumeMultipartUpload(prefixOf(host, resource) + key, upload).abort();
      } catch (error) {
        // R2 forgets an unfinished upload by itself after 7 days.
        if (!refusedWith(error, NO_SUCH_UPLOAD)) throw error;
      }
    },
  };
}

/** Sends one part to R2; returns its etag. */
export async function sendPart(
  bucket: R2Bucket,
  key: string,
  upload: string,
  part: number,
  body: ReadableStream | Uint8Array,
): Promise<string> {
  try {
    return (await bucket.resumeMultipartUpload(key, upload).uploadPart(part, body)).etag;
  } catch (error) {
    if (refusedWith(error, NO_SUCH_UPLOAD)) throw new PartsLost(true);
    throw error;
  }
}

/**
 * Sends a file in parts to the real bucket, reads it by a range and deletes it, for the smoke test
 * after a deploy: what a test's bucket only imitates. Says what went wrong, or `null`.
 */
export async function tryFiles(bucket: R2Bucket): Promise<string | null> {
  const store = r2FileStore(bucket, "smoke");
  const about = { key: crypto.randomUUID(), contentType: "text/plain", metadata: {} };
  const first = new Uint8Array(5 * 1024 ** 2).fill(97);
  const last = new TextEncoder().encode("end");
  const upload = await store.startUpload("main", about);
  try {
    const parts = [];
    for (const [i, body] of [first, last].entries())
      parts.push({
        part: i + 1,
        size: body.length,
        etag: await store.putPart("main", about.key, upload, i + 1, body),
      });
    if ((await store.head("main", about.key)) !== null) return "The file is there too early.";
    const file = await store.finishUpload("main", about.key, upload, parts);
    if (file.size !== first.length + last.length) return `The file holds ${file.size} bytes.`;
    const range = await store.get("main", about.key, { offset: first.length - 1, length: 3 });
    const read = new TextDecoder().decode(range?.body);
    if (read !== "aen") return `A range reads "${read}".`;
    const past = await store.get("main", about.key, { offset: file.size });
    if (past?.body.length !== 0) return "A range past the end reads something.";
    // An upload that is over must be known as such: a sender then starts another.
    const late = await store.putPart("main", about.key, upload, 1, first).then(
      () => null,
      (error: unknown) => error,
    );
    if (!(late instanceof PartsLost)) return `A part after the end is not refused: ${late}`;
    return null;
  } finally {
    await store.dropUpload("main", about.key, upload);
    await store.delete("main", [about.key]);
  }
}

/** Above this size a file is copied in ranges: one write to R2 holds 5 GiB at most. */
const COPY_WHOLE = 1024 ** 3;

/** The object is not the one listed any more. */
class Changed extends Error {}

/** Copies the object `etag` at `from`, whatever its size; throws {@link Changed} if it is another. */
async function copyObject(
  source: R2Bucket,
  from: { key: string; size: number; etag: string },
  target: R2Bucket,
  to: string,
  options: R2PutOptions & R2MultipartOptions,
  whole: number,
): Promise<void> {
  const read = async (range?: { offset: number; length: number }): Promise<ReadableStream> => {
    const object = await source.get(from.key, {
      onlyIf: { etagMatches: from.etag },
      ...(range === undefined ? {} : { range }),
    });
    if (object === null || !("body" in object)) throw new Changed("The file changed meanwhile.");
    return (object as R2ObjectBody).body;
  };
  if (from.size <= whole) {
    await target.put(to, await read(), options);
    return;
  }
  // Bigger parts than an upload's: a copy never leaves Cloudflare, and has nothing to resume.
  const partBytes = Math.max(partBytesFor(from.size), Math.floor(whole / 4));
  const upload = await target.createMultipartUpload(to, options);
  try {
    const parts: R2UploadedPart[] = [];
    for (let offset = 0; offset < from.size; offset += partBytes) {
      const length = Math.min(partBytes, from.size - offset);
      parts.push(await upload.uploadPart(parts.length + 1, await read({ offset, length })));
    }
    await upload.complete(parts);
  } catch (error) {
    await upload.abort().catch(() => undefined);
    throw error;
  }
}

/** One file of an app as a backup lists it: the bytes sit in the backup bucket, by etag. */
export interface BackedUpFile {
  /** `<resource>/<key>`, below the host's own prefix. */
  path: string;
  size: number;
  etag: string;
  content_type: string | null;
  metadata: Record<string, string>;
  /** Its bytes could not be copied: the backup knows the file, and cannot put it back. */
  missed?: true;
}

/** Where a backup keeps the bytes of a file: shared by every backup that holds the same bytes. */
const savedAs = (org: string, app: string, etag: string) => `${org}.files/${app}/${etag}`;

/** The refs (`<app>/<etag>`) a backup holds, to know which saved bytes can go. */
export const backedUpRefs = (app: string, files: BackedUpFile[]) =>
  files.filter((f) => f.missed !== true).map((f) => `${app}/${f.etag}`);

/**
 * Copies the files of an app into the backup bucket (bytes already there are not copied again)
 * and lists them. The listing goes into the sealed backup; the bytes stay as they are in R2. A
 * file that cannot be copied is listed as missed: it never costs the backup of everything else.
 */
export async function backUpFiles(
  files: R2Bucket,
  host: string,
  backup: R2Bucket,
  org: string,
  app: string,
  whole = COPY_WHOLE,
): Promise<BackedUpFile[]> {
  const base = `files/${host}/`;
  const listed: BackedUpFile[] = [];
  let cursor: string | undefined;
  do {
    const page = await files.list({
      prefix: base,
      include: ["httpMetadata", "customMetadata"],
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const found of page.objects) {
      const file = await saveFile(files, found, backup, (etag) => savedAs(org, app, etag), whole);
      if (file === null) continue;
      listed.push({ ...file, path: found.key.slice(base.length) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return listed;
}

/** Saves one file; null when it was deleted meanwhile. */
async function saveFile(
  files: R2Bucket,
  found: R2Object,
  backup: R2Bucket,
  to: (etag: string) => string,
  whole: number,
): Promise<Omit<BackedUpFile, "path"> | null> {
  const entry = (object: R2Object) => ({
    size: object.size,
    etag: object.etag,
    content_type: object.httpMetadata?.contentType ?? null,
    metadata: object.customMetadata ?? {},
  });
  let object = found;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const saved = to(object.etag);
      if ((await backup.head(saved)) === null)
        await copyObject(files, object, backup, saved, {}, whole);
      return entry(object);
    } catch (error) {
      if (attempt >= 3) {
        console.error("backup: a file was not copied", error instanceof Error ? error.message : "");
        return { ...entry(object), missed: true };
      }
      // Written again since it was listed: the backup takes the file as it is now.
      const now = await files.head(object.key).catch(() => object);
      if (now === null) return null;
      object = now;
    }
  }
}

/**
 * Puts the files of an app back as a backup lists them: the files made since go, those that did
 * not change stay, the others are copied from the backup bucket. Returns how many could not be
 * put back; such a file, when it is still there, stays as it is.
 */
export async function restoreFiles(
  files: R2Bucket,
  host: string,
  backup: R2Bucket,
  org: string,
  app: string,
  listed: BackedUpFile[],
  whole = COPY_WHOLE,
): Promise<number> {
  const base = `files/${host}/`;
  const wanted = new Map(listed.map((f) => [f.path, f]));
  const same = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await files.list({
      prefix: base,
      include: ["httpMetadata", "customMetadata"],
      ...(cursor === undefined ? {} : { cursor }),
    });
    const gone: string[] = [];
    for (const object of page.objects) {
      const path = object.key.slice(base.length);
      const file = wanted.get(path);
      if (file === undefined) gone.push(object.key);
      else if (sameFile(object, file)) same.add(path);
    }
    if (gone.length > 0) await files.delete(gone);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  let missing = 0;
  for (const file of listed) {
    if (same.has(file.path)) continue;
    const key = savedAs(org, app, file.etag);
    const saved = file.missed === true ? null : await backup.head(key);
    if (saved === null) {
      missing += 1;
      continue;
    }
    try {
      await copyObject(
        backup,
        saved,
        files,
        base + file.path,
        {
          ...(file.content_type === null
            ? {}
            : { httpMetadata: { contentType: file.content_type } }),
          customMetadata: file.metadata,
        },
        whole,
      );
    } catch (error) {
      console.error("restore: a file was not copied", error instanceof Error ? error.message : "");
      missing += 1;
    }
  }
  return missing;
}

const sameFile = (object: R2Object, file: BackedUpFile): boolean => {
  const metadata = Object.entries(object.customMetadata ?? {});
  return (
    object.etag === file.etag &&
    (object.httpMetadata?.contentType ?? null) === file.content_type &&
    metadata.length === Object.keys(file.metadata).length &&
    metadata.every(([name, value]) => file.metadata[name] === value)
  );
};
