/**
 * The Vault of an Organization on Forgeron Cloud: the values of its apps' secrets (set by an
 * admin in Administration) and of each person's own (set in their account), kept in its Org Host
 * and sealed there with AES-256-GCM.
 *
 * - The key is the Organization's own: HKDF of the platform's root secret (`SF_BACKUP_KEY`,
 *   never in the repository) with a label of its own, so it differs from the backups' key.
 * - The app, the person and the name are the associated data: a value moved to another row, or
 *   to another Organization, does not open.
 * - Write only: Administration and the account see whether a secret is set, when and by whom.
 *   Only an App Host reads a value, at `secret.get`, for its own app.
 *
 * The same rules as the Local Runtime's Vault (crates/sf-serve, vault.rs).
 */

const IV_BYTES = 12;
const encoder = new TextEncoder();

/** The key that seals one Organization's secrets. */
export async function vaultKey(root: string, org: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(root), (c) => c.charCodeAt(0));
  if (raw.length < 32) throw new Error("The platform secret must hold at least 32 bytes.");
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(`stackforge-vault/1\n${org}`),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Where a value belongs: what it is sealed with. `person` is empty for the app's own. */
export interface SecretRow {
  org: string;
  app: string;
  person: string;
  name: string;
}

const associated = (row: SecretRow) =>
  encoder.encode(`stackforge-vault/1\n${row.org}\n${row.app}\n${row.person}\n${row.name}`);

/** Seals a value for its row: the IV, then the ciphertext and its tag. */
export async function sealSecret(
  key: CryptoKey,
  row: SecretRow,
  value: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: associated(row) },
      key,
      encoder.encode(value),
    ),
  );
  const out = new Uint8Array(IV_BYTES + sealed.length);
  out.set(iv);
  out.set(sealed, IV_BYTES);
  return out;
}

/** Opens what {@link sealSecret} sealed for this row; throws for another row or a changed byte. */
export async function openSecret(
  key: CryptoKey,
  row: SecretRow,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, IV_BYTES), additionalData: associated(row) },
      key,
      bytes.slice(IV_BYTES),
    );
  } catch {
    throw new Error(
      `The secret \`${row.name}\` does not open: it was sealed for another row or another key.`,
    );
  }
  return new TextDecoder().decode(plain);
}
