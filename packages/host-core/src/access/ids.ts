/**
 * The ids of the directory: a prefix and a ULID, as the ticket (C9) carries them: `per_` a
 * person, `ses_` a session, `inv_` an invitation,
 * `mch_` a machine, `key_` one of its keys, `trs_` a service it trusts.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type IdPrefix = "per_" | "ses_" | "inv_" | "mch_" | "key_" | "trs_";

/** Whether `id` is `prefix` followed by a ULID. */
export function isId(prefix: IdPrefix, id: string): boolean {
  return id.startsWith(prefix) && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id.slice(prefix.length));
}

/** The ULID of a moment and 80 random bits (10 bytes), given by the caller. */
export function ulid(millis: number, random: Uint8Array): string {
  let value = BigInt(Math.trunc(millis)) & 0xffff_ffff_ffffn;
  for (let i = 0; i < 10; i += 1) value = (value << 8n) | BigInt(random[i] ?? 0);
  let out = "";
  for (let i = 25; i >= 0; i -= 1) out += ALPHABET[Number((value >> BigInt(5 * i)) & 31n)];
  return out;
}
