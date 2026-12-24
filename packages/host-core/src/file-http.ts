/**
 * What an address of a file answers (`/_sf/files/<token>`, from `blob.url` and `blob.upload`),
 * once its token is checked: a download with ranges, an upload in one go, or an upload in parts.
 * The front door of Forgeron Cloud and the tests' host share it; the Local Runtime follows the
 * same rules (sf-serve `files.rs`).
 */
import type { HostError } from "@stackforge/contracts/host-api";

import { Failure } from "./database.ts";
import { typeAccepted, type FileInfo, type FileLimits } from "./files.ts";
import type { UploadState } from "./uploads.ts";

/** What the address lets its holder do. */
export interface FileAccess {
  method: "GET" | "PUT" | "UPLOAD";
  /** For a PUT: the media type the upload must declare. */
  contentType?: string;
  /** For a PUT: the app's declared limits. */
  limits?: FileLimits;
  /** For a GET: saved under this name instead of shown. */
  filename?: string;
}

export type FileBody = ReadableStream | Uint8Array<ArrayBuffer>;

/** The one file, or the one upload, the address is about. */
export interface FileTarget {
  head(): Promise<FileInfo | null>;
  /** The bytes, or a range of them; null when the file is not `etag` any more. */
  read(etag: string, range?: { offset: number; length: number }): Promise<FileBody | null>;
  write(body: ReadableStream | null, size: number, contentType?: string): Promise<FileInfo>;
  upload?: {
    status(): Promise<UploadState | null>;
    /** Keeps one part, whose size the caller declares; throws a {@link Failure} to refuse. */
    part(part: number, size: number, body: ReadableStream | null): Promise<string>;
    complete(): Promise<FileInfo>;
    abort(): Promise<boolean>;
  };
}

const SAFE_INLINE = /^(?:image\/(?!svg)|audio\/|video\/|application\/pdf$)/i;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const refuse = (status: number, code: string, message: string) =>
  json(status, { error: { code, message } });

const REFUSALS: Partial<Record<HostError["kind"], [number, string]>> = {
  too_large: [413, "TOO_LARGE"],
  constraint_failed: [415, "UNSUPPORTED_TYPE"],
  precondition_failed: [409, "PRECONDITION_FAILED"],
  malformed_call: [400, "INVALID_INPUT"],
};

/**
 * The range a request asks for: null for the whole file (none asked, several asked, or not
 * readable), `"unsatisfiable"` when it starts past the end.
 */
export function parseRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | "unsatisfiable" | null {
  const found = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (found === null) return null;
  const [, from = "", to = ""] = found;
  if (from === "") {
    if (to === "") return null;
    const length = Math.min(Number(to), size);
    return length === 0 ? "unsatisfiable" : { offset: size - length, length };
  }
  const offset = Number(from);
  if (to !== "" && Number(to) < offset) return null;
  if (offset >= size) return "unsatisfiable";
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  return { offset, length: end - offset + 1 };
}

/** `attachment`, with a name that any browser reads (RFC 6266). */
export function attachment(filename: string): string {
  const clean = filename.replace(/[\p{Cc}/\\]/gu, "_");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["%]/g, "_");
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The declared length of a request's body, or null. */
function declaredLength(request: Request): number | null {
  const text = request.headers.get("content-length");
  return text !== null && /^\d+$/.test(text) ? Number(text) : null;
}

async function download(
  request: Request,
  access: FileAccess,
  target: FileTarget,
): Promise<Response> {
  const info = await target.head();
  if (info === null) return refuse(404, "NOT_FOUND", "This file does not exist.");
  const etag = `"${info.etag}"`;
  const type = info.content_type ?? "application/octet-stream";
  const headers = new Headers({
    "content-type": type,
    "content-length": String(info.size),
    "accept-ranges": "bytes",
    etag,
    "cache-control": "private, no-store",
    // An upload is someone's content on the app's address: it never runs there.
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
  });
  if (access.filename !== undefined)
    headers.set("content-disposition", attachment(access.filename));
  else if (!SAFE_INLINE.test(type)) headers.set("content-disposition", "attachment");
  if (request.method === "HEAD") return new Response(null, { headers });
  const ifRange = request.headers.get("if-range");
  const range =
    ifRange === null || ifRange === etag
      ? parseRange(request.headers.get("range"), info.size)
      : null;
  if (range === "unsatisfiable") {
    const answer = refuse(416, "RANGE_NOT_SATISFIABLE", `This file has ${info.size} bytes.`);
    answer.headers.set("content-range", `bytes */${info.size}`);
    return answer;
  }
  const body = await target.read(info.etag, range ?? undefined);
  if (body === null) return refuse(409, "CHANGED", "This file changed meanwhile: ask again.");
  if (range === null) return new Response(body, { headers });
  headers.set("content-length", String(range.length));
  headers.set(
    "content-range",
    `bytes ${range.offset}-${range.offset + range.length - 1}/${info.size}`,
  );
  return new Response(body, { status: 206, headers });
}

async function uploadWhole(
  request: Request,
  access: FileAccess,
  target: FileTarget,
): Promise<Response> {
  const size = declaredLength(request);
  if (size === null) return refuse(411, "LENGTH_REQUIRED", "Send a Content-Length with the file.");
  const type = request.headers.get("content-type") ?? undefined;
  const wanted = access.contentType;
  if (wanted !== undefined && type?.split(";")[0]?.trim().toLowerCase() !== wanted.toLowerCase())
    return refuse(415, "UNSUPPORTED_TYPE", `This address takes ${wanted} only.`);
  if (access.limits !== undefined) {
    if (size > access.limits.maxBytes)
      return refuse(
        413,
        "TOO_LARGE",
        `This app accepts files up to ${access.limits.maxBytes} bytes.`,
      );
    if (!typeAccepted(access.limits.types, type))
      return refuse(415, "UNSUPPORTED_TYPE", "This app does not accept this file type.");
  }
  const info = await target.write(request.body, size, type);
  return json(201, { key: info.key, size: info.size, etag: info.etag, object: info });
}

async function uploadParts(
  request: Request,
  upload: NonNullable<FileTarget["upload"]>,
): Promise<Response> {
  switch (request.method) {
    case "GET": {
      const state = await upload.status();
      return state === null
        ? refuse(404, "NOT_FOUND", "This upload is unknown, given up or expired: start another.")
        : json(200, { upload: state });
    }
    case "PUT": {
      const part = Number(new URL(request.url).searchParams.get("part") ?? Number.NaN);
      const size = declaredLength(request);
      if (size === null)
        return refuse(411, "LENGTH_REQUIRED", "Send a Content-Length with the part.");
      return json(200, { part, etag: await upload.part(part, size, request.body) });
    }
    case "POST":
      return json(201, { object: await upload.complete() });
    case "DELETE":
      return json(200, { aborted: await upload.abort() });
    default:
      return refuse(
        405,
        "METHOD_NOT_ALLOWED",
        "This address takes GET (what arrived), PUT ?part=n, POST (finish) and DELETE.",
      );
  }
}

/** Answers a request made at the address of a file. */
export async function answerFile(
  request: Request,
  access: FileAccess,
  target: FileTarget,
): Promise<Response> {
  const method = request.method;
  try {
    if (access.method === "GET" && (method === "GET" || method === "HEAD"))
      return await download(request, access, target);
    if (access.method === "PUT" && method === "PUT")
      return await uploadWhole(request, access, target);
    if (access.method === "UPLOAD" && target.upload !== undefined)
      return await uploadParts(request, target.upload);
  } catch (error) {
    const known = Failure.is(error) ? REFUSALS[error.error.kind] : undefined;
    if (known === undefined || !Failure.is(error)) throw error;
    return refuse(known[0], known[1], error.error.message);
  }
  return refuse(405, "METHOD_NOT_ALLOWED", `This address takes ${access.method} only.`);
}
