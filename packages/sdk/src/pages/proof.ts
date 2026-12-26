/**
 * Answers the challenge of the public address before an action runs (`proof.ts` of the cloud's
 * door, `proof.rs` of sf-host): the number whose PBKDF2 is the target it gives.
 */
const ROUNDS = 5000;
/** Tried together: the browser spreads them over its threads. */
const TOGETHER = 32;

export const PROOF_HEADER = "x-stackforge-proof";

/** The header that answers `challenge`; `null` when nothing does. */
export async function answerTo(challenge: string): Promise<string | null> {
  const [, max, salt = "", target] = challenge.split(".");
  const text = new TextEncoder();
  const how = { name: "PBKDF2", hash: "SHA-256", salt: text.encode(salt), iterations: ROUNDS };
  const fits = async (answer: number): Promise<boolean> => {
    const secret = text.encode(String(answer));
    const key = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(how, key, 256));
    return Array.from(bits, (b) => b.toString(16).padStart(2, "0")).join("") === target;
  };
  for (let from = 0; from < Number(max); from += TOGETHER) {
    const tried = await Promise.all(Array.from({ length: TOGETHER }, (_, i) => fits(from + i)));
    const found = tried.indexOf(true);
    if (found >= 0) return `${challenge}.${from + found}`;
  }
  return null;
}
