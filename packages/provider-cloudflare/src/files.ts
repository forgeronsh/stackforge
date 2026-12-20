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
