/**
 * What signs a build seal (D-056): an Ed25519 key that only the Seal Worker holds, as a secret of
 * its own Worker. Everything else only sees `Signer`, so a KMS or an HSM can take the key's place
 * later without touching the seal.
 */

/** What signs: the release key of the Seal Worker, or a key of the tests. */
export interface Signer {
  /** The authority of the trust root this key is (`forgeron-release-…`). */
  authority: string;
  sign(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

/** An Ed25519 key in memory (PKCS #8, base64): the Seal Worker's secret, or a test key. */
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
