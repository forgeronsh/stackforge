/**
 * The key that seals Forgeron Cloud's builds lives in a KMS: the Seal Worker asks it to sign and
 * never sees the private key. AWS KMS holds Ed25519 keys (`ECC_NIST_EDWARDS25519`, Nov. 2025):
 * `ED25519_SHA_512` with `MessageType: RAW` is pure Ed25519, the same signature WebCrypto checks.
 * The request is signed with AWS Signature Version 4, written here on WebCrypto alone.
 *
 * AWS is a provisional implementation: everything else only sees `Signer`, so the KMS can change
 * without touching the seal. A European KMS that only offers ECDSA P-256 would also need the trust
 * root's `ecdsa-p256-sha256` keys checked by both verifiers (TypeScript and Rust).
 */

/** What signs: a KMS key, or a key in memory for development and the tests. */
export interface Signer {
  /** The authority of the trust root this key is (`forgeron-release-…`). */
  authority: string;
  sign(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const sha256 = async (data: string | Uint8Array<ArrayBuffer>) =>
  hex(
    await crypto.subtle.digest("SHA-256", typeof data === "string" ? encoder.encode(data) : data),
  );

async function hmac(
  key: ArrayBuffer | Uint8Array<ArrayBuffer>,
  data: string,
): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", imported, encoder.encode(data));
}

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** For temporary credentials. */
  sessionToken?: string;
}

/**
 * Signs a POST of `body` to `url` for `service` in `region` (SigV4, header form). `at` is the
 * request's time; the headers returned go with the request as they are.
 */
export async function signAwsRequest(input: {
  url: string;
  region: string;
  service: string;
  credentials: AwsCredentials;
  headers: Record<string, string>;
  body: string;
  at: Date;
}): Promise<Record<string, string>> {
  const url = new URL(input.url);
  const amzDate = input.at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v])),
    host: url.host,
    "x-amz-date": amzDate,
  };
  if (input.credentials.sessionToken)
    headers["x-amz-security-token"] = input.credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonical = [
    "POST",
    url.pathname || "/",
    url.search.slice(1),
    names.map((n) => `${n}:${String(headers[n]).trim()}\n`).join(""),
    signedHeaders,
    await sha256(input.body),
  ].join("\n");
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(canonical)].join("\n");
  let key: ArrayBuffer = await hmac(
    encoder.encode(`AWS4${input.credentials.secretAccessKey}`),
    day,
  );
  for (const part of [input.region, input.service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** An Ed25519 key of AWS KMS: `kms:Sign` on it is the only right the Seal Worker holds. */
export function awsKmsSigner(options: {
  authority: string;
  region: string;
  /** Key id, ARN or alias. */
  keyId: string;
  credentials: AwsCredentials;
  /** Another endpoint (a VPC endpoint; the tests' stand-in). */
  endpoint?: string;
  fetch?: typeof fetch;
}): Signer {
  const url = options.endpoint ?? `https://kms.${options.region}.amazonaws.com/`;
  const send = options.fetch ?? fetch;
  return {
    authority: options.authority,
    async sign(message) {
      // RAW messages are at most 4096 bytes: a release statement's PAE is far below.
      if (message.length > 4096) throw new Error("A KMS signs at most 4096 bytes raw.");
      const body = JSON.stringify({
        KeyId: options.keyId,
        Message: toBase64(message),
        MessageType: "RAW",
        SigningAlgorithm: "ED25519_SHA_512",
      });
      const headers = await signAwsRequest({
        url,
        region: options.region,
        service: "kms",
        credentials: options.credentials,
        headers: {
          "content-type": "application/x-amz-json-1.1",
          "x-amz-target": "TrentService.Sign",
        },
        body,
        at: new Date(),
      });
      delete headers.host;
      const response = await send(url, { method: "POST", headers, body });
      const answer = (await response.json()) as {
        Signature?: string;
        __type?: string;
        message?: string;
      };
      if (!response.ok || answer.Signature === undefined)
        throw new Error(
          `KMS refused to sign: ${answer.__type ?? response.status} ${answer.message ?? ""}`,
        );
      return Uint8Array.from(atob(answer.Signature), (c) => c.charCodeAt(0));
    },
  };
}

/** A key in memory (PKCS #8, base64): development, self-hosting and the tests. */
export async function localSigner(authority: string, pkcs8: string): Promise<Signer> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pkcs8), (c) => c.charCodeAt(0)),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  return {
    authority,
    sign: async (message) =>
      new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, message)),
  };
}
