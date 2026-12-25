/**
 * The keys of machines: programs that call an app's API in their own name. A key is
 * `sfk_<43 characters><6 characters>`: 256 random bits, then a CRC-32 of them, both in base 62.
 * The prefix lets a scanner find one left in a repository; the checksum lets it, and the front
 * door, tell a key from any other text without asking anyone. The same as sf-core::access::machine.
 */

const KEY_PREFIX = "sfk_";
const RANDOM = 43;
const CHECKSUM = 6;

/** What an Organization keeps at most. */
export const MACHINES_MAX = 200;
export const KEYS_PER_MACHINE = 10;

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function base62(value: bigint, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out = ALPHABET[Number(value % 62n)] + out;
    value /= 62n;
  }
  return out;
}

/** CRC-32 (IEEE), as zip and PNG have it. */
function crc32(text: string): number {
  let crc = 0xffff_ffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb8_8320 : 0);
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

/** The key of 32 random bytes, given by the caller. */
export function machineKey(random: Uint8Array): string {
  const value = random.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
  const body = base62(value, RANDOM);
  return `${KEY_PREFIX}${body}${base62(BigInt(crc32(body)), CHECKSUM)}`;
}

/** Whether a text is written as a key is; not whether anyone holds it. */
export function isMachineKey(text: string): boolean {
  if (!/^sfk_[0-9A-Za-z]{49}$/.test(text)) return false;
  const body = text.slice(KEY_PREFIX.length, KEY_PREFIX.length + RANDOM);
  return text.endsWith(base62(BigInt(crc32(body)), CHECKSUM));
}

/** What a list shows of a key, to tell it from another. */
export const keyHint = (key: string): string => `${key.slice(0, KEY_PREFIX.length + 4)}…`;

/** The key of an `Authorization` header; `null` when it carries something else. */
export function bearerKey(authorization: string | null): string | null {
  const token = /^bearer +(\S+)$/i.exec(authorization ?? "")?.[1];
  return token?.startsWith(KEY_PREFIX) === true ? token : null;
}

/** The name of a machine: lower case letters, digits and dashes, 2 to 40 long. */
export const isMachineName = (name: string): boolean => /^[a-z][a-z0-9-]{1,39}$/.test(name);
