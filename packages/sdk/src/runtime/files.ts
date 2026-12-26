import type { FileInfo, FileRange, Files, FileUpload } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { fromBase64, toBase64 } from "./base64.ts";
import { MAIN, type HostSession } from "./host.ts";

/** What one call reads or writes: under the limits of host-api/1 (`blob_json_bytes`). */
const PIECE = 8 * 1024 ** 2;

export interface HostFile {
  key: string;
  size: number;
  etag: string;
  content_type: string | null;
  uploaded_at: string;
  metadata: Record<string, string>;
}

interface HostUpload {
  id: string;
  key: string;
  size: number | null;
  part_bytes: number;
  parts: number | null;
  received: number[];
  complete: boolean;
  expires_at: string;
  url: string | null;
}

export const infoOf = (file: HostFile): FileInfo => ({
  key: file.key,
  size: file.size,
  etag: file.etag,
  contentType: file.content_type,
  uploadedAt: new Date(file.uploaded_at),
  metadata: file.metadata,
});

const uploadOf = (upload: HostUpload): FileUpload => {
  if (upload.url === null && !upload.complete)
    throw new StackforgeError(
      "UNAVAILABLE",
      "This host hands out no file addresses: write the file with `files.put`.",
    );
  return {
    id: upload.id,
    key: upload.key,
    url: upload.url ?? "",
    size: upload.size ?? 0,
    partSize: upload.part_bytes,
    parts: upload.parts ?? 0,
    received: upload.received,
    complete: upload.complete,
    expiresAt: upload.expires_at,
  };
};

type WriteOptions = {
  contentType?: string;
  metadata?: Record<string, string>;
  overwrite?: boolean;
};

const writeArgs = (key: string, o: WriteOptions) => ({
  key,
  ...(o.contentType === undefined ? {} : { content_type: o.contentType }),
  ...(o.metadata === undefined ? {} : { metadata: o.metadata }),
  ...(o.overwrite === false ? { if_none_match: "*" } : {}),
});

/** The bytes in pieces of `PIECE`, the last one shorter (or empty, for an empty file). */
async function* piecesOf(
  body: Uint8Array | Blob | ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    for (let at = 0; at === 0 || at < body.length; at += PIECE) yield body.subarray(at, at + PIECE);
    return;
  }
  const reader = (body instanceof Blob ? body.stream() : body).getReader();
  let held = new Uint8Array(PIECE);
  let size = 0;
  let any = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let at = 0; at < value.length;) {
        if (size === PIECE) {
          yield held;
          any = true;
          held = new Uint8Array(PIECE);
          size = 0;
        }
        const taken = value.subarray(at, at + PIECE - size);
        held.set(taken, size);
        size += taken.length;
        at += taken.length;
      }
    }
    if (size > 0 || !any) yield held.subarray(0, size);
  } finally {
    // Stopped halfway: the source is told that nobody reads it any more.
    await reader.cancel().catch(() => undefined);
  }
}

/** `ctx.files`, on host-api/1. */
export function filesOf(session: HostSession): Files {
  const call = <T>(op: string, args: unknown) => session.call<T>(op, MAIN, args);

  const head = async (key: string) => {
    const { object } = await call<{ object: HostFile | null }>("blob.head", { key });
    return object === null ? null : infoOf(object);
  };

  /** The file piece by piece, or null; it stops if the file is replaced on the way. */
  const read = async (key: string, range: FileRange = {}) => {
    const from = range.offset ?? 0;
    const end = range.length === undefined ? Infinity : from + range.length;
    const piece = async (at: number) =>
      call<{ object: HostFile | null; body: string | null }>("blob.get", {
        key,
        range: { offset: at, length: Math.min(PIECE, Math.max(1, end - at)) },
      });
    const first = await piece(from);
    if (first.object === null || first.body === null) return null;
    const { etag, size } = first.object;
    const stop = Math.min(end, size);
    const start = end === from ? new Uint8Array() : fromBase64(first.body);
    async function* bytes(): AsyncGenerator<Uint8Array> {
      if (start.length > 0) yield start;
      for (let at = from + start.length; at < stop;) {
        const next = await piece(at);
        if (next.object?.etag !== etag || next.body === null)
          throw new StackforgeError("CONFLICT", `The file \`${key}\` changed while it was read.`);
        const body = fromBase64(next.body);
        yield body;
        at += body.length;
      }
    }
    return { size: Math.max(0, stop - from), bytes: bytes() };
  };

  const put = async (
    key: string,
    given: Uint8Array | string | Blob | ReadableStream<Uint8Array>,
    options: WriteOptions = {},
  ): Promise<FileInfo> => {
    const body = typeof given === "string" ? new TextEncoder().encode(given) : given;
    const type = given instanceof Blob && given.type !== "" ? { contentType: given.type } : {};
    const args = writeArgs(key, { ...type, ...options });
    const pieces = piecesOf(body);
    const first = (await pieces.next()).value ?? new Uint8Array();
    let next = await pieces.next();
    if (next.done) {
      const { object } = await call<{ object: HostFile }>("blob.put", {
        ...args,
        body: toBase64(first),
      });
      return infoOf(object);
    }
    const size =
      body instanceof Uint8Array ? body.length : body instanceof Blob ? body.size : undefined;
    // More than one call carries: in parts, and the file shows once they are all there.
    try {
      const { upload } = await call<{ upload: HostUpload }>("blob.upload", {
        ...args,
        ...(size === undefined ? {} : { size }),
      });
      const { id } = upload;
      try {
        if (upload.part_bytes !== PIECE)
          throw new StackforgeError(
            "TOO_LARGE",
            "A file this large is sent by a browser: hand out an upload (`files.upload`).",
          );
        const send = (part: number, bytes: Uint8Array) =>
          call("blob.upload_part", { id, part, body: toBase64(bytes) });
        await send(1, first);
        for (let part = 2; !next.done; part += 1) {
          await send(part, next.value);
          next = await pieces.next();
        }
        const { object } = await call<{ object: HostFile }>("blob.upload_complete", { id });
        return infoOf(object);
      } catch (error) {
        await call("blob.upload_abort", { id }).catch(() => undefined);
        throw error;
      }
    } finally {
      await pieces.return(undefined);
    }
  };

  const browse: Files["browse"] = async (options = {}) => {
    const page = await call<{ objects: HostFile[]; prefixes: string[]; cursor: string | null }>(
      "blob.list",
      {
        prefix: options.prefix ?? "",
        cursor: options.cursor ?? null,
        ...(options.delimiter === undefined ? {} : { delimiter: options.delimiter }),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      },
    );
    return { files: page.objects.map(infoOf), folders: page.prefixes, cursor: page.cursor };
  };

  return {
    head,
    get: async (key, options = {}) => {
      const found = await read(key, options.range);
      if (found === null) return null;
      const all = new Uint8Array(found.size);
      let at = 0;
      for await (const bytes of found.bytes) {
        all.set(bytes, at);
        at += bytes.length;
      }
      return all;
    },
    stream: async (key, options = {}) => {
      const found = await read(key, options.range);
      if (found === null) return null;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await found.bytes.next();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        async cancel() {
          await found.bytes.return(undefined);
        },
      });
    },
    put,
    delete: async (key) =>
      (await call<{ deleted: number }>("blob.delete", { keys: [key] })).deleted > 0,
    list: async (prefix = "") => {
      const keys: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await browse({ prefix, cursor });
        for (const file of page.files) keys.push(file.key);
        cursor = page.cursor;
      } while (cursor !== null);
      return keys;
    },
    browse,
    url: async (key, o = {}) => {
      const r = await call<{ url: string; method: "GET" | "PUT"; expires_at: string }>("blob.url", {
        key,
        method: o.method ?? "GET",
        ...(o.expiresSeconds === undefined ? {} : { expires_seconds: o.expiresSeconds }),
        ...(o.contentType === undefined ? {} : { content_type: o.contentType }),
        ...(o.filename === undefined ? {} : { filename: o.filename }),
      });
      return { url: r.url, method: r.method, expiresAt: r.expires_at };
    },
    upload: async (key, o) => {
      const { upload } = await call<{ upload: HostUpload }>("blob.upload", {
        ...writeArgs(key, o),
        size: o.size,
        ...(o.expiresSeconds === undefined ? {} : { expires_seconds: o.expiresSeconds }),
      });
      return uploadOf(upload);
    },
    uploadStatus: async (id) => {
      const { upload } = await call<{ upload: HostUpload | null }>("blob.upload_status", { id });
      return upload === null ? null : uploadOf(upload);
    },
    cancelUpload: async (id) =>
      (await call<{ aborted: boolean }>("blob.upload_abort", { id })).aborted,
  };
}
