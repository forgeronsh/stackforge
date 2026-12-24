import type { Sequences } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { select, type Writes } from "./database.ts";

/*
 * `sequences`: the last number of each series is a row of `_sf_sequence`, a table the host makes in
 * every database. It is read and written like the rows of the app, so two actions that take the
 * same number are a conflict, and one of them starts again.
 */

type Per = { per?: string | number } | undefined;

const NAME = /^[A-Za-z][\w.-]{0,79}$/;

/**
 * One after the other in an action and its handlers: `Promise.all` of two `next` must not give
 * the same number twice.
 */
const turns = new WeakMap<Writes, Promise<unknown>>();

export function sequencesOf(writes: Writes): Sequences {
  const key = (name: string, options: Per): [string, string] => {
    if (typeof name !== "string" || !NAME.test(name))
      throw invalid("The name of a sequence is a word: `invoice`.");
    const per = String(options?.per ?? "");
    if (per.length > 200) throw invalid("`per` has 200 characters at most.");
    return [name, per];
  };
  const last = async ([name, per]: [string, string]): Promise<number> => {
    const rows = await select(writes, "SELECT n FROM _sf_sequence WHERE name = ? AND per = ?", [
      name,
      per,
    ]);
    return Number(rows[0]?.["n"] ?? 0);
  };
  const put = ([name, per]: [string, string], n: number) =>
    writes.add({
      sql: "INSERT INTO _sf_sequence (name, per, n) VALUES (?, ?, ?) ON CONFLICT (name, per) DO UPDATE SET n = excluded.n",
      params: [name, per, n],
    });
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = (turns.get(writes) ?? Promise.resolve()).then(work);
    turns.set(
      writes,
      mine.catch(() => undefined),
    );
    return mine;
  };
  return Object.freeze({
    next: async (name: string, options?: Per) => {
      const series = key(name, options);
      return inTurn(async () => {
        const n = (await last(series)) + 1;
        put(series, n);
        return n;
      });
    },
    last: async (name: string, options?: Per) => {
      const series = key(name, options);
      return inTurn(() => last(series));
    },
    skipTo: async (name: string, n: number, options?: Per) => {
      const series = key(name, options);
      if (!Number.isSafeInteger(n) || n < 0) throw invalid("`skipTo` takes a whole number.");
      await inTurn(async () => {
        if (n > (await last(series))) put(series, n);
      });
    },
  });
}

const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);
