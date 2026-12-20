/**
 * Short-lived addresses for an app's files (`blob.url`): `https://<app>-<org>.<domain>/_sf/files/<token>`.
 * The token is signed by the platform (HMAC-SHA-256, a key derived from the platform's backup
 * secret); whoever holds it may GET or PUT that one file until it expires, with no session. The
 * App Host signs, the front door checks and serves, straight from the bucket: the bytes never
 * go through the app or through a JSON call.
 */
import { typeAccepted, type FileLimits } from "@stackforge/host-core";

export const FILE_URL_PATH = "/_sf/files/";

/** What a token lets its holder do. Short names keep the address short. */
export interface FileClaims {
  /** The App Host's id: where its files live in the bucket. */
  h: string;
  /** The resource name and the key of the file. */
  r: string;
  k: string;
  m: "GET" | "PUT";
  /** Expiry, in epoch milliseconds. */
  e: number;
  /** For a PUT: the media type the upload must declare. */
  t?: string;
  /** The app's declared limits, checked on a PUT. */
  l?: FileLimits;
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

const SAFE_INLINE = /^(?:image\/(?!svg)|audio\/|video\/|application\/pdf$)/i;

const refuse = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** Answers a request made at `/_sf/files/<token>`: GET, HEAD or PUT of one file. */
export async function serveFileUrl(
  request: Request,
  claims: FileClaims,
  bucket: R2Bucket,
): Promise<Response> {
  const key = `files/${claims.h}/${claims.r}/${claims.k}`;
  const method = request.method;
  if (claims.m === "GET" && (method === "GET" || method === "HEAD")) {
    const object = method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
    if (object === null) return refuse(404, "NOT_FOUND", "This file does not exist.");
    const type = object.httpMetadata?.contentType ?? "application/octet-stream";
    const headers = new Headers({
      "content-type": type,
      "content-length": String(object.size),
      etag: object.httpEtag,
      "cache-control": "private, no-store",
      // An upload is someone's content on the app's address: it never runs there.
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      ...(SAFE_INLINE.test(type) ? {} : { "content-disposition": "attachment" }),
    });
    return new Response(method === "HEAD" ? null : (object as R2ObjectBody).body, { headers });
  }
  if (claims.m === "PUT" && method === "PUT") {
    const size = Number(request.headers.get("content-length"));
    if (!Number.isInteger(size) || size < 0 || request.headers.get("content-length") === null)
      return refuse(411, "LENGTH_REQUIRED", "Send a Content-Length with the file.");
    const type = request.headers.get("content-type") ?? undefined;
    if (
      claims.t !== undefined &&
      type?.split(";")[0]?.trim().toLowerCase() !== claims.t.toLowerCase()
    )
      return refuse(415, "UNSUPPORTED_TYPE", `This address takes ${claims.t} only.`);
    if (claims.l !== undefined) {
      if (size > claims.l.maxBytes)
        return refuse(413, "TOO_LARGE", `This app accepts files up to ${claims.l.maxBytes} bytes.`);
      if (!typeAccepted(claims.l.types, type))
        return refuse(415, "UNSUPPORTED_TYPE", "This app does not accept this file type.");
    }
    const object = await bucket.put(key, request.body, {
      ...(type === undefined ? {} : { httpMetadata: { contentType: type } }),
    });
    return new Response(JSON.stringify({ key: claims.k, size: object.size, etag: object.etag }), {
      status: 201,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  return refuse(405, "METHOD_NOT_ALLOWED", `This address takes ${claims.m} only.`);
}
