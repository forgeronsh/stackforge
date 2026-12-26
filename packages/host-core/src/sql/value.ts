/** Values, both ways: what `connector.query` takes and gives, as each database writes it. */
import { hostError, type SqlParam } from "@stackforge/contracts/host-api";

import { toBase64 } from "../bytes.ts";
import { Failure } from "../failure.ts";

export type { SqlParam };

/** What a statement gave: `affected` counts the rows it read or changed. */
export interface SqlAnswer {
  columns: string[];
  rows: unknown[][];
  affected: number;
  /** The number MySQL gave the first row inserted. */
  inserted: number | string | null;
}

/** Past what JavaScript holds exactly, a whole number goes as text. */
export function whole(n: bigint): number | string {
  const near = Number(n);
  return Number.isSafeInteger(near) ? near : n.toString();
}

/** A binary number of the server's, already as text. `NaN` and the infinities stay text. */
export function float(text: string): number | string {
  const n = Number(text);
  return Number.isFinite(n) ? n : text;
}

export function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const blob = (bytes: Uint8Array) => ({ $blob: toBase64(bytes) });

export const sqlError = (why: string) => new Failure(hostError("sql_error", why));

/** How many values a statement takes, against how many came. */
export function count(takes: number, given: number): void {
  if (takes !== given)
    throw sqlError(`The statement takes ${takes} values, and ${given} were given.`);
}
