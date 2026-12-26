import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { fromBase64, toBase64, utf8 } from "../bytes.ts";
import { Failure } from "../failure.ts";
import { checkStatement, SqlConnection, type SqlChannel, type SqlEngine } from "./index.ts";
import type { SqlParam } from "./value.ts";
import { concat } from "./wire.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../../fixtures/sql/${name}`, import.meta.url), "utf8"));

interface Case {
  name: string;
  engine: SqlEngine;
  login: { user: string; password: string; database: string; write: boolean; nonce: string };
  statements: { sql: string; params: SqlParam[] }[];
  results: unknown[];
  server: string[];
  client: string;
}

/** Plays a server: gives what it said, turn by turn, and keeps what it is told. */
function played(turns: Uint8Array[]) {
  const told: Uint8Array[] = [];
  const channel: SqlChannel & { encrypted: boolean } = {
    encrypted: false,
    closed: false,
    read: async () => turns.shift() ?? null,
    write: async (bytes: Uint8Array) => void told.push(bytes),
    startTls: () => void (channel.encrypted = true),
    close: () => undefined,
  };
  return { channel, told };
}

const outcome = async (run: () => Promise<unknown>) => {
  try {
    return await run();
  } catch (error) {
    if (!Failure.is(error)) throw error;
    return { error: error.error.kind, message: error.error.message };
  }
};

describe("a conversation goes as it was recorded", () => {
  test.each(fixture("conversations.json") as Case[])("$name", async (c) => {
    const { channel, told } = played(c.server.map(fromBase64));
    const results: unknown[] = [];
    let connection: SqlConnection | undefined;
    const opened = await outcome(async () => {
      connection = await SqlConnection.open(c.engine, channel, { ...c.login, tlsRequired: true });
    });
    if (connection === undefined) results.push(opened);
    for (const { sql, params } of c.statements)
      results.push(await outcome(() => connection!.query(sql, params)));
    expect(results).toEqual(c.results);
    expect(toBase64(concat(told))).toBe(c.client);
    expect(connection?.reusable ?? true).toBe(true);
  });
});

test("a statement reads unless the connector writes", () => {
  const passes = (engine: SqlEngine, sql: string, write: boolean) => {
    try {
      checkStatement(engine, sql, write);
      return true;
    } catch {
      return false;
    }
  };
  for (const { engine, sql, reads, writes } of fixture("statements.json")) {
    expect([sql, passes(engine, sql, false)]).toEqual([sql, reads]);
    expect([sql, passes(engine, sql, true)]).toEqual([sql, writes]);
  }
});

const login = { user: "u", password: "p", database: "d", write: false, nonce: "n" };

test("nothing is said in clear to a server without TLS", async () => {
  const { channel, told } = played([utf8("N")]);
  await expect(
    SqlConnection.open("postgres", channel, { ...login, tlsRequired: true }),
  ).rejects.toThrow("does not offer TLS");
  expect(concat(told)).toHaveLength(8);
});

test("what comes with the yes to TLS is refused", async () => {
  const { channel } = played([utf8("SR\0\0\0\b\0\0\0\0")]);
  await expect(
    SqlConnection.open("postgres", channel, { ...login, tlsRequired: true }),
  ).rejects.toThrow("not in its protocol");
  expect(channel.encrypted).toBe(false);
});
