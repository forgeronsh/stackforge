/**
 * Short-lived addresses for an app's files (`blob.url`, `blob.upload`): `https://<app>-<org>.<domain>/_sf/files/<token>`.
 * The token is signed by the platform (HMAC-SHA-256, a key derived from the platform's backup
 * secret); whoever holds it may GET or PUT that one file, or send the parts of that one upload,
 * until it expires, with no session. The App Host signs, the front door checks and serves,
 * straight from the bucket: the bytes never go through the app or through a JSON call.
 */
import { hostError, type HostError } from "@stackforge/contracts/host-api";
import {
  answerFile,
  Failure,
  PartsLost,
  type FileInfo,
  type FileLimits,
  type FileTarget,
  type SentPart,
  type UploadState,
} from "@stackforge/host-core";

import { prefixOf, r2FileStore, sendPart } from "./files.ts";

export const FILE_URL_PATH = "/_sf/files/";

/** What a token lets its holder do. Short names keep the address short. */
export interface FileClaims {
  /** The App Host's id: where its files live in the bucket. */
  h: string;
  /** The resource name and the key of the file. */
  r: string;
  k: string;
  m: "GET" | "PUT" | "UPLOAD";
  /** Expiry, in epoch milliseconds. */
  e: number;
  /** For a PUT: the media type the upload must declare. */
  t?: string;
  /** The app's declared limits, checked on a PUT. */
  l?: FileLimits;
  /** For an UPLOAD: its id in the App Host. */
  u?: string;
  /** For a GET: the name the file is saved under. */
  n?: string;
}

/** What the App Host answers about an upload: a refusal as a value, a call keeps no error class. */
export type UploadAnswer<T> = { ok: true; result: T } | { ok: false; error: HostError };

/** The uploads of an App Host, as the front door reaches them. */
export interface UploadHost {
  uploadStatus(id: string): Promise<UploadState | null>;
  /** Whether a part of this size may come, and where R2 takes it. */
  uploadExpects(
    id: string,
    part: number,
    size: number,
  ): Promise<UploadAnswer<{ resource: string; key: string; store: string }>>;
  uploadArrived(id: string, sent: SentPart): Promise<boolean>;
  uploadComplete(id: string): Promise<UploadAnswer<FileInfo>>;
  uploadAbort(id: string): Promise<boolean>;
}

const encoder = new TextEncoder();

const b64url = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

const fromB64url = (text: string): Uint8Array<ArrayBuffer> => {
  const clean = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(clean + "=".repeat((4 - (clean.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

/** The signing key of addresses, derived from the platform's secret (base64, 32 bytes or more). */
async function signingKey(secret: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  if (raw.length < 32) throw new Error("The platform secret must hold at least 32 bytes (base64).");
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode("stackforge-file-url"),
    },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

/** The token for `claims`: the claims, a dot, their signature. */
export async function signFileUrl(secret: string, claims: FileClaims): Promise<string> {
  const body = b64url(encoder.encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign("HMAC", await signingKey(secret), encoder.encode(body));
  return `${body}.${b64url(new Uint8Array(mac))}`;
}

/** The claims of a token that this platform signed and that has not expired, else null. */
export async function openFileUrl(
  secret: string,
  token: string,
  now: number,
): Promise<FileClaims | null> {
  const [body, mac, extra] = token.split(".");
  if (body === undefined || mac === undefined || extra !== undefined) return null;
  try {
    const good = await crypto.subtle.verify(
      "HMAC",
      await signingKey(secret),
      fromB64url(mac),
      encoder.encode(body),
    );
    if (!good) return null;
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(body))) as FileClaims;
    return claims.e > now ? claims : null;
  } catch {
    return null;
  }
}

function resultOf<T>(answer: UploadAnswer<T>): T {
  if (!answer.ok) throw new Failure(answer.error);
  return answer.result;
}

const UPLOAD_GONE = hostError(
  "precondition_failed",
  "This upload is given up or over: start another.",
);

/** One upload: the App Host says what may come, the bytes go straight to the bucket. */
function uploadTarget(
  claims: FileClaims,
  id: string,
  bucket: R2Bucket,
  host: UploadHost,
): FileTarget["upload"] {
  return {
    status: () => host.uploadStatus(id),
    part: async (part, size, body) => {
      const to = resultOf(await host.uploadExpects(id, part, size));
      let etag: string;
      try {
        etag = await sendPart(
          bucket,
          prefixOf(claims.h, to.resource) + to.key,
          to.store,
          part,
          body ?? new Uint8Array(),
        );
      } catch (error) {
        if (error instanceof PartsLost) throw new Failure(UPLOAD_GONE);
        throw error;
      }
      if (!(await host.uploadArrived(id, { part, size, etag }))) throw new Failure(UPLOAD_GONE);
      return etag;
    },
    complete: async () => resultOf(await host.uploadComplete(id)),
    abort: () => host.uploadAbort(id),
  };
}

/** Answers a request made at `/_sf/files/<token>`: one file, or the parts of one upload. */
export function serveFileUrl(
  request: Request,
  claims: FileClaims,
  bucket: R2Bucket,
  host?: UploadHost,
): Promise<Response> {
  const key = prefixOf(claims.h, claims.r) + claims.k;
  return answerFile(
    request,
    {
      method: claims.m,
      ...(claims.t === undefined ? {} : { contentType: claims.t }),
      ...(claims.l === undefined ? {} : { limits: claims.l }),
      ...(claims.n === undefined ? {} : { filename: claims.n }),
    },
    {
      head: () => r2FileStore(bucket, claims.h).head(claims.r, claims.k),
      read: async (etag, range) => {
        const object = await bucket.get(key, {
          onlyIf: { etagMatches: etag },
          ...(range === undefined ? {} : { range }),
        });
        return object !== null && "body" in object ? (object as R2ObjectBody).body : null;
      },
      write: async (body, _size, contentType) => {
        const object = await bucket.put(key, body, {
          ...(contentType === undefined ? {} : { httpMetadata: { contentType } }),
        });
        return {
          key: claims.k,
          size: object.size,
          etag: object.etag,
          content_type: contentType ?? null,
          uploaded_at: object.uploaded.toISOString().replace(".000Z", "Z"),
          metadata: {},
        };
      },
      ...(claims.u === undefined || host === undefined
        ? {}
        : { upload: uploadTarget(claims, claims.u, bucket, host) }),
    },
  );
}
