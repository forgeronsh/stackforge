/**
 * The files of the apps (`blob.*` of host-api/1) on R2, in the European jurisdiction: the App Host
 * keeps their metadata nowhere, the bucket is the only copy.
 */
import type { FileInfo, FileStore } from "@stackforge/host-core";

/** The objects of an App Host live under `files/<host id>/<resource>/<key>`. */
const prefixOf = (host: string, resource: string) => `files/${host}/${resource}/`;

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
    async get(resource, key, range) {
      const base = prefixOf(host, resource);
      const object = await bucket.get(base + key, range === undefined ? {} : { range });
      if (object === null) return null;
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
  };
}

/** One file of an app as a backup lists it: the bytes sit in the backup bucket, by etag. */
export interface BackedUpFile {
  /** `<resource>/<key>`, below the host's own prefix. */
  path: string;
  size: number;
  etag: string;
  content_type: string | null;
  metadata: Record<string, string>;
}

/** Where a backup keeps the bytes of a file: shared by every backup that holds the same bytes. */
const savedAs = (org: string, app: string, etag: string) => `${org}.files/${app}/${etag}`;

/** The refs (`<app>/<etag>`) a backup holds, to know which saved bytes can go. */
export const backedUpRefs = (app: string, files: BackedUpFile[]) =>
  files.map((f) => `${app}/${f.etag}`);

/**
 * Copies the files of an app into the backup bucket (bytes already there are not copied again)
 * and lists them. The listing goes into the sealed backup; the bytes stay as they are in R2.
 */
export async function backUpFiles(
  files: R2Bucket,
  host: string,
  backup: R2Bucket,
  org: string,
  app: string,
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
    for (const object of page.objects) {
      const to = savedAs(org, app, object.etag);
      if ((await backup.head(to)) === null) {
        const body = await files.get(object.key);
        if (body !== null) await backup.put(to, body.body);
      }
      listed.push({
        path: object.key.slice(base.length),
        size: object.size,
        etag: object.etag,
        content_type: object.httpMetadata?.contentType ?? null,
        metadata: object.customMetadata ?? {},
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return listed;
}

/**
 * Puts the files of an app back as a backup lists them: the files made since go, the others are
 * copied from the backup bucket. Returns how many the backup bucket no longer had.
 */
export async function restoreFiles(
  files: R2Bucket,
  host: string,
  backup: R2Bucket,
  org: string,
  app: string,
  listed: BackedUpFile[],
): Promise<number> {
  const base = `files/${host}/`;
  let cursor: string | undefined;
  do {
    const page = await files.list({ prefix: base, ...(cursor === undefined ? {} : { cursor }) });
    const keys = page.objects.map((o) => o.key);
    if (keys.length > 0) await files.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  let missing = 0;
  for (const file of listed) {
    const saved = await backup.get(savedAs(org, app, file.etag));
    if (saved === null) {
      missing += 1;
      continue;
    }
    await files.put(base + file.path, saved.body, {
      ...(file.content_type === null ? {} : { httpMetadata: { contentType: file.content_type } }),
      customMetadata: file.metadata,
    });
  }
  return missing;
}
