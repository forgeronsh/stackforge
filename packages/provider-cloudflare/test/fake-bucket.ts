/**
 * An R2 bucket in memory, as strict as R2 on what the files of the apps rely on: MD5 etags, etags
 * of files made of parts, parts of one size of 5 MiB at least, conditions, ranges, pages. The
 * errors carry R2's codes. workerd alone has no R2.
 */
import { md5Hex } from "@stackforge/host-core";

interface Stored {
  bytes: Uint8Array<ArrayBuffer>;
  etag: string;
  contentType: string | undefined;
  custom: Record<string, string>;
  uploaded: Date;
}

interface Options {
  onlyIf?: { etagDoesNotMatch?: string; etagMatches?: string };
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
}

interface Upload {
  key: string;
  options: Options;
  parts: Map<number, { bytes: Uint8Array<ArrayBuffer>; etag: string }>;
}

type Body = Uint8Array | ReadableStream | null;

const MIN_PART = 5 * 1024 ** 2;
const failure = (message: string, code: number) => new Error(`${message} (${code})`);

async function bytesOf(body: Body): Promise<Uint8Array<ArrayBuffer>> {
  if (body instanceof Uint8Array) return new Uint8Array(body);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

export function fakeBucket(options: { pageSize?: number } = {}) {
  const objects = new Map<string, Stored>();
  const uploads = new Map<string, Upload>();
  /** Every write of bytes, whole or in part, in order. */
  const writes: string[] = [];
  let counter = 0;

  const describe = (key: string, o: Stored) => ({
    key,
    size: o.bytes.length,
    etag: o.etag,
    httpEtag: `"${o.etag}"`,
    uploaded: o.uploaded,
    httpMetadata: o.contentType === undefined ? {} : { contentType: o.contentType },
    customMetadata: o.custom,
  });
  const keep = (key: string, bytes: Uint8Array<ArrayBuffer>, etag: string, o: Options) => {
    const stored: Stored = {
      bytes,
      etag,
      contentType: o.httpMetadata?.contentType,
      custom: o.customMetadata ?? {},
      uploaded: new Date("2026-12-20T09:00:00Z"),
    };
    objects.set(key, stored);
    return describe(key, stored);
  };

  const uploadOf = (key: string, id: string): Upload => {
    const upload = uploads.get(id);
    if (upload === undefined || upload.key !== key)
      throw failure("The specified multipart upload does not exist.", 10024);
    return upload;
  };
  const multipart = (key: string, uploadId: string) => ({
    key,
    uploadId,
    async uploadPart(partNumber: number, body: Body) {
      const upload = uploadOf(key, uploadId);
      const bytes = await bytesOf(body);
      const etag = md5Hex(bytes);
      upload.parts.set(partNumber, { bytes, etag });
      writes.push(`${key}#${partNumber}`);
      return { partNumber, etag };
    },
    async complete(sent: { partNumber: number; etag: string }[]) {
      const upload = uploadOf(key, uploadId);
      const parts = sent.map((p) => {
        const found = upload.parts.get(p.partNumber);
        if (found === undefined || found.etag !== p.etag)
          throw failure("One or more of the specified parts could not be found.", 10025);
        return found;
      });
      const size = parts[0]?.bytes.length ?? 0;
      if (parts.slice(0, -1).some((p) => p.bytes.length < MIN_PART))
        throw failure("Your proposed upload is smaller than the minimum allowed size.", 10011);
      if (parts.slice(0, -1).some((p) => p.bytes.length !== size))
        throw failure("All non-trailing parts must have the same length.", 10048);
      if ((parts.at(-1)?.bytes.length ?? 0) > size)
        throw failure("All non-trailing parts must have the same length.", 10048);
      const digests = parts.flatMap((p) =>
        (p.etag.match(/../g) ?? []).map((h) => Number.parseInt(h, 16)),
      );
      uploads.delete(uploadId);
      return keep(
        key,
        new Uint8Array(await new Blob(parts.map((p) => p.bytes)).arrayBuffer()),
        `${md5Hex(Uint8Array.from(digests))}-${parts.length}`,
        upload.options,
      );
    },
    async abort() {
      uploadOf(key, uploadId);
      uploads.delete(uploadId);
    },
  });

  const bucket = {
    async head(key: string) {
      const o = objects.get(key);
      return o === undefined ? null : describe(key, o);
    },
    async get(key: string, o: Options & { range?: { offset?: number; length?: number } } = {}) {
      const found = objects.get(key);
      if (found === undefined) return null;
      const info = describe(key, found);
      if (o.onlyIf?.etagMatches !== undefined && o.onlyIf.etagMatches !== found.etag) return info;
      const offset = o.range?.offset ?? 0;
      if (o.range !== undefined && offset >= found.bytes.length)
        throw failure("The requested range is not satisfiable", 10039);
      const part = found.bytes.slice(offset, offset + (o.range?.length ?? found.bytes.length));
      const body = new Blob([part]).stream();
      return { ...info, body, arrayBuffer: () => new Response(body).arrayBuffer() };
    },
    async put(key: string, body: Body, o: Options = {}) {
      const bytes = await bytesOf(body);
      const current = objects.get(key);
      if (o.onlyIf?.etagDoesNotMatch === "*" && current !== undefined) return null;
      if (o.onlyIf?.etagMatches !== undefined && current?.etag !== o.onlyIf.etagMatches)
        return null;
      writes.push(key);
      return keep(key, bytes, md5Hex(bytes), o);
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) objects.delete(key);
    },
    async list(o: { prefix: string; delimiter?: string; limit?: number; cursor?: string }) {
      const all = [...objects.keys()].filter((k) => k.startsWith(o.prefix)).toSorted();
      const limit = Math.min(o.limit ?? 1000, options.pageSize ?? 1000);
      const prefixes = new Set<string>();
      const found: ReturnType<typeof describe>[] = [];
      for (const key of all) {
        const rest = key.slice(o.prefix.length);
        const cut = o.delimiter === undefined ? -1 : rest.indexOf(o.delimiter);
        if (cut >= 0) prefixes.add(o.prefix + rest.slice(0, cut + 1));
        else if (o.cursor === undefined || key > o.cursor)
          found.push(describe(key, objects.get(key) as Stored));
      }
      const page = found.slice(0, limit);
      const truncated = found.length > page.length;
      return {
        objects: page,
        delimitedPrefixes: [...prefixes],
        truncated,
        ...(truncated ? { cursor: page.at(-1)?.key } : {}),
      };
    },
    async createMultipartUpload(key: string, o: Options = {}) {
      const id = `r2-upload-${(counter += 1)}`;
      uploads.set(id, { key, options: o, parts: new Map() });
      return multipart(key, id);
    },
    resumeMultipartUpload: (key: string, id: string) => multipart(key, id),
  };
  return { bucket: bucket as unknown as R2Bucket, objects, uploads, writes };
}
