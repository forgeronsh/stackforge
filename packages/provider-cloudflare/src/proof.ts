/**
 * The proof of work a visitor gives with an action open to anyone: about a second of computing in
 * their browser, that a person does not see and a robot pays for each call. The door answers a
 * first call with a challenge; the browser looks for the number whose PBKDF2 is the target, and
 * calls again with it. PBKDF2, because a browser runs it nearly as fast as native code does.
 *
 * A challenge is `<exp>.<max>.<salt>.<target>.<mac>`: signed, so nothing is kept of it, and good for
 * one action, once, within five minutes. sf-host writes the same (`proof.rs`), and the pages of the
 * SDK answer it (`pages/proof.ts`).
 */
const ROUNDS = 5000;
const SECONDS = 5 * 60;
/** The number is under it: half as many tries, on average. A power of two, drawn evenly. */
export const PROOF_MAX = 2048;

const text = (value: string) => new TextEncoder().encode(value);
const hexOf = (bytes: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

async function derive(salt: string, answer: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", text(answer), "PBKDF2", false, ["deriveBits"]);
  const how = { name: "PBKDF2", hash: "SHA-256", salt: text(salt), iterations: ROUNDS };
  return hexOf(await crypto.subtle.deriveBits(how, key, 256));
}

/** The action a visitor calls, and the proof that came with the call. */
export interface ProofGiven {
  action: string;
  given: string | null;
}

/** The challenges of one app, under the key of its tickets: no ticket starts as they do. */
export class Proofs {
  /** The salts already answered, with the end of their challenge. */
  readonly #used = new Map<string, number>();

  /** The challenge to answer before `action` runs, or null when `given` answers one. */
  async challenge(
    key: CryptoKey,
    { action, given }: ProofGiven,
    max: number,
  ): Promise<string | null> {
    const now = Math.floor(Date.now() / 1000);
    if (given !== null && (await this.#answers(key, action, given, now))) return null;
    const salt = hexOf(crypto.getRandomValues(new Uint8Array(16)));
    const [drawn = 0] = crypto.getRandomValues(new Uint32Array(1));
    const answer = drawn & (max - 1);
    const told = `${now + SECONDS}.${max}.${salt}.${await derive(salt, String(answer))}`;
    const mac = await crypto.subtle.sign("HMAC", key, text(`proof|${action}|${told}`));
    return `${told}.${hexOf(mac)}`;
  }

  async #answers(key: CryptoKey, action: string, given: string, now: number): Promise<boolean> {
    const parts = given.split(".");
    const [exp = "", max = "", salt = "", target = "", mac = "", answer = ""] = parts;
    if (parts.length !== 6 || !/^[0-9a-f]{64}$/.test(mac) || !/^\d{1,9}$/.test(answer))
      return false;
    const told = text(`proof|${action}|${exp}.${max}.${salt}.${target}`);
    const signature = Uint8Array.from(mac.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
    if (!(await crypto.subtle.verify("HMAC", key, signature, told))) return false;
    if (Number(exp) < now || (await derive(salt, answer)) !== target) return false;
    for (const [old, end] of this.#used) if (end < now) this.#used.delete(old);
    if (this.#used.has(salt)) return false;
    this.#used.set(salt, Number(exp));
    return true;
  }
}
