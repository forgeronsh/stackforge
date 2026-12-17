// RFC 8785 (JSON Canonicalization Scheme): one byte sequence per JSON value, so that a digest of
// it is stable across languages. Keys sorted by UTF-16 code units, no whitespace, numbers and
// strings as ECMAScript's JSON.stringify writes them (which is what the RFC builds on).

export class CanonicalJsonError extends Error {}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new CanonicalJsonError("JSON has no NaN or Infinity.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new CanonicalJsonError(`JSON has no ${typeof value}.`);
}

/** `sha256:<hex>` of some bytes, with Web Crypto (Bun, Node and the runtime's isolates). */
export async function sha256(bytes: Uint8Array<ArrayBuffer> | string): Promise<string> {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return `sha256:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The digest of a JSON value's canonical form. */
export function canonicalDigest(value: unknown): Promise<string> {
  return sha256(canonicalJson(value));
}
