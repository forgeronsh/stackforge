import type { Context } from "../context.ts";
import type { TableDefinition } from "../data.ts";
import type { Writes } from "./database.ts";

/** What the framework's own work does with a context, and the code of an app cannot. */
export interface Inside {
  readonly tables: ReadonlyMap<string, TableDefinition>;
  readonly writes: Writes;
  /** Waits for the handlers that run with the code. */
  settle(): Promise<void>;
  /** Saves what is done so far, and what follows from it. */
  save(): Promise<void>;
  /** Gives what takes back all that is done from here. */
  mark(): () => void;
  /** Runs `body` with every call that changes something outside the database refused. */
  dry<T>(body: () => Promise<T>): Promise<T>;
  /** The action that the history names for what follows. */
  actAs(action: string): void;
}

const all = new WeakMap<Context, Inside>();

export const giveInside = (ctx: Context, inside: Inside): void => void all.set(ctx, inside);

export function insideOf(ctx: Context): Inside {
  const found = all.get(ctx);
  if (found === undefined) throw new TypeError("Not a context of the engine.");
  return found;
}
