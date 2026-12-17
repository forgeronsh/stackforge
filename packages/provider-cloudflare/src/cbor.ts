/**
 * The little CBOR (RFC 8949) a passkey needs: the attestation object and the COSE public key
 * it carries. Definite lengths only, as WebAuthn requires (CTAP2 canonical CBOR); no tags, no
 * floats. Anything else is refused rather than guessed.
 */

export type Cbor =
  | number
  | Uint8Array
  | string
  | boolean
  | null
  | Cbor[]
  | Map<number | string, Cbor>;

export class CborError extends Error {}

/** Decodes one item at the start of `bytes`; `end` is where the next byte starts. */
export function decodeCbor(bytes: Uint8Array, start = 0): { value: Cbor; end: number } {
  let at = start;
  const byte = (): number => {
    const b = bytes[at];
    if (b === undefined) throw new CborError("CBOR ends too early.");
    at += 1;
    return b;
  };
  const length = (info: number): number => {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (size === 0) throw new CborError("Indefinite or reserved CBOR lengths are not accepted.");
    let n = 0;
    for (let i = 0; i < size; i += 1) n = n * 256 + byte();
    if (!Number.isSafeInteger(n)) throw new CborError("A CBOR length is too large.");
    return n;
  };
  const take = (n: number): Uint8Array => {
    if (at + n > bytes.length) throw new CborError("CBOR ends too early.");
    const out = bytes.slice(at, at + n);
    at += n;
    return out;
  };
  const item = (depth: number): Cbor => {
    if (depth > 16) throw new CborError("CBOR nests too deep.");
    const head = byte();
    const major = head >> 5;
    const info = head & 0x1f;
    switch (major) {
      case 0:
        return length(info);
      case 1:
        return -1 - length(info);
      case 2:
        return take(length(info));
      case 3:
        return new TextDecoder("utf-8", { fatal: true }).decode(take(length(info)));
      case 4: {
        const n = length(info);
        const out: Cbor[] = [];
        for (let i = 0; i < n; i += 1) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        const n = length(info);
        const out = new Map<number | string, Cbor>();
        for (let i = 0; i < n; i += 1) {
          const key = item(depth + 1);
          if (typeof key !== "number" && typeof key !== "string")
            throw new CborError("A CBOR map key is neither a number nor a text.");
          if (out.has(key)) throw new CborError("A CBOR map repeats a key.");
          out.set(key, item(depth + 1));
        }
        return out;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new CborError("CBOR floats and other simple values are not accepted.");
      default:
        throw new CborError("CBOR tags are not accepted.");
    }
  };
  const value = item(0);
  return { value, end: at };
}
