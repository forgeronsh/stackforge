/**
 * An action asked twice and done once: a program that got no answer sends the same call again
 * with the same `Idempotency-Key`. The host keeps the answer beside the rows of the app, in the
 * transaction that writes them.
 */
import type { OpResult } from "@stackforge/contracts/host-api";

import { StackforgeError } from "../errors.ts";
import type { Progress } from "./database.ts";
import { MAIN, fromHostError, type HostSession } from "./host.ts";
import { toJson } from "./codec.ts";

type Once = NonNullable<Progress["once"]>;

/** Printable ASCII without spaces, as every client can send in a header. */
const KEY = /^[\x21-\x7e]{1,255}$/;

/** The same text for the same JSON, whatever the order of its fields. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  ) ?? "";

async function digestOf(input: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(input));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type Taken =
  | { state: "done"; value: unknown }
  | {
      state: "new";
      /** What to save with the writes of the action. */
      keep: (value: unknown) => { once: Once };
      /** The action failed: the next call with this key runs it again. */
      drop: () => Promise<void>;
    };

/** Takes the action for this call, or gives what the first call with this key answered. */
export async function takeOnce(
  session: HostSession,
  action: string,
  person: { kind: string; id: string | null },
  key: string,
  input: unknown,
): Promise<Taken> {
  if (!KEY.test(key))
    throw new StackforgeError(
      "INVALID_INPUT",
      "`Idempotency-Key` holds 1 to 255 visible ASCII characters: a UUID is a good one.",
    );
  if (person.kind === "anyone" || person.kind === "none")
    throw new StackforgeError(
      "INVALID_INPUT",
      "`Idempotency-Key` is for who has a name here: sign in, or send the key of a machine.",
    );
  // Two callers, or two actions, never share a key.
  const mine = {
    key: `${action}:${person.kind}:${person.id}:${key}`,
    attempt: crypto.randomUUID(),
  };
  const send = (once: Once) =>
    session.reply("database.batch", MAIN, { statements: [], work: { once } });
  const digest = await digestOf(input);
  const reply = await send({ ...mine, do: "take", digest });
  if (!reply.ok) {
    if (reply.error.kind === "resource_not_declared")
      throw new StackforgeError(
        "INVALID_INPUT",
        "This app has no database, where the answers are kept: call it without `Idempotency-Key`.",
      );
    if (reply.error.kind === "malformed_call")
      throw new StackforgeError(
        "UNAVAILABLE",
        "This Stackforge host is too old to do an action once by its key: update it.",
      );
    throw fromHostError("database.batch", reply.error);
  }
  const { once } = reply.result as OpResult<"database.batch">;
  if (once !== undefined && once.state !== "new" && once.digest !== digest)
    throw new StackforgeError(
      "CONFLICT",
      "This `Idempotency-Key` was sent with another input: take a new key for a new call.",
    );
  if (once?.state === "running")
    throw new StackforgeError(
      "CONFLICT",
      "The first call with this `Idempotency-Key` goes on: ask again in a moment.",
      { retryAfter: 1 },
    );
  if (once?.state === "done") return { state: "done", value: once.result };
  return {
    state: "new",
    keep: (value) => ({
      once: {
        ...mine,
        do: "keep",
        ...(value === undefined ? {} : { result: toJson(value) as never }),
      },
    }),
    // Lost, it changes little: the host gives the action back by itself after a minute.
    drop: async () => void (await send({ ...mine, do: "drop" }).catch(() => undefined)),
  };
}
