/**
 * PostgreSQL, protocol 3.0. Each statement goes in a transaction of its own, by the extended
 * protocol: the server refuses a second statement in it. Values travel as text, both ways.
 */
import { type HostErrorKind, hostError, limits } from "@stackforge/contracts/host-api";

import { fromBase64, fromUtf8, toBase64, toHex, utf8 } from "../bytes.ts";
import { md5Hex } from "../digest.ts";
import { Failure } from "../failure.ts";
import type { SqlLogin } from "./wire.ts";
import {
  blob,
  count,
  float,
  json,
  type SqlAnswer,
  sqlError,
  type SqlParam,
  whole,
} from "./value.ts";
import {
  concat,
  digest,
  Fields,
  type SqlChannel,
  tooLarge,
  unavailable,
  unexpected,
  Wire,
  Writer,
  xor,
} from "./wire.ts";

/** The most rounds a server may ask to prove a password: Workers do no more. */
const MAX_ROUNDS = 100_000;

interface Message {
  letter: string;
  body: Uint8Array;
}

interface Column {
  name: string;
  type: number;
}

const writer = () => new Writer(false);

/** A message of ours: its letter, its length and its body. */
const message = (letter: string, body: Uint8Array): Uint8Array =>
  writer()
    .bytes(utf8(letter))
    .i32(body.length + 4)
    .bytes(body)
    .end();

const simple = (sql: string) => message("Q", writer().text(sql).end());
const SYNC = message("S", new Uint8Array());

export class Postgres {
  readonly #wire: Wire;
  readonly #write: boolean;

  private constructor(channel: SqlChannel, write: boolean) {
    this.#wire = new Wire(channel);
    this.#write = write;
  }

  static async open(channel: SqlChannel, login: SqlLogin): Promise<Postgres> {
    const postgres = new Postgres(channel, login.write);
    const wire = postgres.#wire;
    // SSLRequest, whose answer is one letter.
    await wire.send(writer().i32(8).i32(80_877_103).end());
    const tls = fromUtf8(await wire.take(1));
    if (tls === "S") wire.startTls();
    else if (tls !== "N") throw unexpected();
    else if (login.tlsRequired) throw unavailable("The database does not offer TLS.");
    const body = writer().i32(196_608);
    for (const [name, value] of [
      ["user", login.user],
      ["database", login.database],
      ["application_name", "stackforge"],
      ["client_encoding", "UTF8"],
      ["DateStyle", "ISO"],
      ["TimeZone", "UTC"],
    ] as const)
      body.text(name).text(noZero(value));
    const start = body.bytes([0]).end();
    await wire.send(
      writer()
        .i32(start.length + 4)
        .bytes(start)
        .end(),
    );
    await postgres.#signIn(login);
    for (;;) {
      const { letter, body: said } = await postgres.#read();
      if (letter === "Z") return postgres;
      if (letter === "E") throw refusedLogin(said);
    }
  }

  async #signIn(login: SqlLogin): Promise<void> {
    let scram: { first: string; owed: string } | null = null;
    for (;;) {
      const { letter, body: said } = await this.#read();
      if (letter === "E") throw refusedLogin(said);
      if (letter === "v") continue;
      if (letter !== "R") throw unexpected();
      const body = new Fields(said, false);
      const answer = writer();
      switch (body.u32()) {
        case 0:
          return;
        case 3:
          answer.text(noZero(login.password));
          break;
        case 5: {
          const inner = utf8(md5Hex(utf8(login.password + login.user)));
          answer.text(`md5${md5Hex(concat([inner, body.take(4)]))}`);
          break;
        }
        case 10: {
          const known = "SCRAM-SHA-256";
          if (!fromUtf8(body.rest).split("\0").includes(known)) throw unknownSignIn();
          const first = `n=,r=${login.nonce}`;
          const sent = utf8(`n,,${first}`);
          answer.text(known).i32(sent.length).bytes(sent);
          scram = { first, owed: "" };
          break;
        }
        case 11: {
          if (scram === null) throw unexpected();
          const proof = await prove(login, scram.first, fromUtf8(body.rest));
          scram.owed = proof.owed;
          answer.bytes(utf8(proof.last));
          break;
        }
        case 12:
          // The server knows the password too: nobody answers in its place.
          if (scram === null || scram.owed === "" || fromUtf8(body.rest) !== `v=${scram.owed}`)
            throw unavailable("The database did not prove who it is.");
          continue;
        default:
          throw unknownSignIn();
      }
      await this.#wire.send(message("p", answer.end()));
    }
  }

  /** The next message, without what the server says at any moment. */
  async #read(): Promise<Message> {
    for (;;) {
      const head = new Fields(await this.#wire.take(5), false);
      const letter = String.fromCharCode(head.u8());
      const size = head.u32() - 4;
      if (size < 0) throw unexpected();
      const body = await this.#wire.take(size);
      // Notices, settings, notifications.
      if (!"NSA".includes(letter)) return { letter, body };
    }
  }

  /** Reads until the server is ready, `each` seeing every message; its first refusal. */
  async #untilReady(each: (message: Message) => void = () => undefined): Promise<Failure | null> {
    let refusal: Failure | null = null;
    for (;;) {
      const said = await this.#read();
      if (said.letter === "Z") return refusal;
      if (said.letter !== "E") {
        each(said);
        continue;
      }
      const { severity, failure } = readRefusal(said.body);
      // The server closes the connection after these.
      if (severity === "FATAL" || severity === "PANIC") throw failure;
      refusal ??= failure;
    }
  }

  /** Throws when the connection is lost; the refusal of the server is given. */
  async query(sql: string, params: readonly SqlParam[]): Promise<SqlAnswer | Failure> {
    const wire = this.#wire;
    wire.received = 0;
    if (sql.includes("\0")) return zero();
    await wire.send(
      concat([
        simple(
          `BEGIN${this.#write ? "" : " READ ONLY"};SET LOCAL statement_timeout=${limits.connector_statement_ms};SET LOCAL bytea_output=hex`,
        ),
        message("P", writer().bytes([0]).text(sql).u16(0).end()),
        message("D", writer().text("S").end()),
        SYNC,
      ]),
    );
    let types: number[] = [];
    let columns: Column[] = [];
    const begun = await this.#untilReady();
    const refused = await this.#untilReady(({ letter, body }) => {
      if (letter === "t") types = parameterTypes(body);
      if (letter === "T") columns = described(body);
    });
    let bound: Uint8Array | Failure;
    try {
      bound = begun ?? refused ?? bind(types, params);
    } catch (error) {
      if (!Failure.is(error)) throw error;
      bound = error;
    }
    if (Failure.is(bound)) {
      await this.#end("ROLLBACK");
      return bound;
    }
    await wire.send(
      concat([
        message("B", bound),
        message("E", writer().bytes([0]).i32(0).end()),
        SYNC,
        // What only reads has nothing to keep: its end goes along.
        ...(this.#write ? [] : [simple("ROLLBACK")]),
      ]),
    );
    const answer: SqlAnswer = {
      columns: columns.map((c) => c.name),
      rows: [],
      affected: 0,
      inserted: null,
    };
    const stopped = await this.#untilReady(({ letter, body }) => {
      if (letter === "D") {
        if (answer.rows.length === limits.connector_rows) throw tooLarge();
        answer.rows.push(row(columns, body));
      }
      // `INSERT 0 2`, `SELECT 5`: the last word counts the rows.
      if (letter === "C")
        answer.affected = Number(/ (\d+)$/.exec(new Fields(body, false).text())?.[1] ?? 0);
    });
    const ended = this.#write
      ? await this.#end(stopped === null ? "COMMIT" : "ROLLBACK")
      : await this.#untilReady();
    return stopped ?? ended ?? answer;
  }

  async #end(how: string): Promise<Failure | null> {
    await this.#wire.send(simple(how));
    return this.#untilReady();
  }
}

const unknownSignIn = () =>
  unavailable("The database asks for a way to sign in that Stackforge does not have.");

const zero = () => sqlError("A text of PostgreSQL holds no zero.");

function noZero(text: string): string {
  if (text.includes("\0")) throw zero();
  return text;
}

/** SCRAM-SHA-256 (RFC 7677): the last message of the client, and the signature the server owes. */
async function prove(
  login: SqlLogin,
  first: string,
  server: string,
): Promise<{ last: string; owed: string }> {
  const part = (name: string) => {
    const found = server.split(",").find((p) => p.startsWith(name));
    if (found === undefined) throw unexpected();
    return found.slice(name.length);
  };
  const nonce = part("r=");
  const rounds = Number(part("i="));
  if (!nonce.startsWith(login.nonce) || nonce.length === login.nonce.length) throw unexpected();
  if (!Number.isInteger(rounds) || rounds < 1) throw unexpected();
  if (rounds > MAX_ROUNDS) throw unknownSignIn();
  const { subtle } = crypto;
  const password = utf8(login.password.normalize("NFKC")) as Uint8Array<ArrayBuffer>;
  const salted = await subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: fromBase64(part("s=")) as Uint8Array<ArrayBuffer>,
      iterations: rounds,
    },
    await subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]),
    256,
  );
  const sign = async (key: Uint8Array | ArrayBuffer, text: string) => {
    const hmac = { name: "HMAC", hash: "SHA-256" };
    const own = await subtle.importKey("raw", key as ArrayBuffer, hmac, false, ["sign"]);
    return new Uint8Array(await subtle.sign("HMAC", own, utf8(text) as Uint8Array<ArrayBuffer>));
  };
  const clientKey = await sign(salted, "Client Key");
  const last = `c=biws,r=${nonce}`;
  const all = `${first},${server},${last}`;
  const signature = await sign(await digest("SHA-256", clientKey), all);
  return {
    last: `${last},p=${toBase64(xor(clientKey, signature))}`,
    owed: toBase64(await sign(await sign(salted, "Server Key"), all)),
  };
}

/** Why the server refused something. */
function readRefusal(bytes: Uint8Array): { severity: string; code: string; failure: Failure } {
  const body = new Fields(bytes, false);
  const said: Record<string, string> = {};
  for (let field = body.u8(); field !== 0; field = body.u8())
    said[String.fromCharCode(field)] = body.text();
  const { V: severity = "", C: code = "", M: text = "", H: hint } = said;
  const why = hint === undefined ? text : `${text} (${hint})`;
  return { severity, code, failure: new Failure(hostError(kindOf(code), why)) };
}

function kindOf(code: string): HostErrorKind {
  if (code === "57014") return "timeout";
  if (code === "25006") return "forbidden_statement";
  if (code.startsWith("23")) return "constraint_failed";
  if (code === "40001" || code === "40P01" || /^5[37]/.test(code)) return "unavailable";
  return "sql_error";
}

/** A refusal to sign in. The app learns the reason, not the name it signs in with. */
function refusedLogin(body: Uint8Array): Failure {
  switch (readRefusal(body).code) {
    case "28P01":
    case "28000":
      return unavailable("The database refuses this name, this password or this address.");
    case "3D000":
      return unavailable("The server has no database of this name.");
    case "53300":
      return unavailable("The database has no connection left.");
    default:
      return unavailable("The database refuses the connection.");
  }
}

function parameterTypes(bytes: Uint8Array): number[] {
  const body = new Fields(bytes, false);
  return Array.from({ length: body.u16() }, () => body.u32());
}

function described(bytes: Uint8Array): Column[] {
  const body = new Fields(bytes, false);
  return Array.from({ length: body.u16() }, () => {
    const name = body.text();
    // The table and the column it comes from.
    body.take(6);
    const type = body.u32();
    // Its size, its modifier and its format.
    body.take(8);
    return { name, type };
  });
}

/** The values of the statement, as text for the type the server expects of each. */
function bind(types: readonly number[], params: readonly SqlParam[]): Uint8Array {
  count(types.length, params.length);
  const body = writer().bytes([0, 0]).u16(0).u16(params.length);
  for (const [i, param] of params.entries()) {
    if (param === null) {
      body.i32(-1);
      continue;
    }
    const written = utf8(noZero(literal(param, types[i])));
    body.i32(written.length).bytes(written);
  }
  return body.u16(0).end();
}

function literal(param: Exclude<SqlParam, null>, type: number | undefined): string {
  if (typeof param !== "object") return String(param);
  if ("$date" in param) return param.$date;
  if ("$blob" in param) return `\\x${toHex(fromBase64(param.$blob))}`;
  // 114 is json, 3802 jsonb.
  return Array.isArray(param.$json) && type !== 114 && type !== 3802
    ? array(param.$json)
    : JSON.stringify(param.$json);
}

/** An array, as a literal of the server's: `{1,"a b",NULL}`. */
function array(items: readonly unknown[]): string {
  const written = items.map((item) => {
    if (item === null) return "NULL";
    if (Array.isArray(item)) return array(item);
    if (typeof item === "string") return quoted(item);
    return typeof item === "object" ? quoted(JSON.stringify(item)) : String(item);
  });
  return `{${written.join(",")}}`;
}

const quoted = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

function row(columns: readonly Column[], bytes: Uint8Array): unknown[] {
  const body = new Fields(bytes, false);
  if (body.u16() !== columns.length) throw unexpected();
  return columns.map(({ type }) => {
    // -1: NULL.
    const size = body.i32();
    return size < 0 ? null : readValue(type, fromUtf8(body.take(size)));
  });
}

/** The type of what an array holds, by the type of the array. */
const ITEMS = new Map([
  [1000, 16],
  [1005, 21],
  [1007, 23],
  [1016, 20],
  [1021, 700],
  [1022, 701],
  [199, 114],
  [3807, 3802],
  [1115, 1114],
  [1185, 1184],
  // char, varchar, text, uuid, date, time, interval, numeric: as text.
  ...[1002, 1014, 1015, 1009, 2951, 1182, 1183, 1187, 1231].map((t): [number, number] => [t, 25]),
]);

function readValue(type: number, text: string): unknown {
  const item = ITEMS.get(type);
  // `[0:2]={…}`: an array that does not start at 1 says so.
  if (item !== undefined) return readArray(item, text, Math.max(text.indexOf("{"), 0)).items;
  switch (type) {
    case 16:
      return text === "t";
    case 20:
    case 21:
    case 23:
    case 26:
      return whole(BigInt(text));
    case 700:
    case 701:
      return float(text);
    case 114:
    case 3802:
      return json(text);
    case 17:
      return blob(Uint8Array.from(text.match(/[0-9a-f]{2}/g) ?? [], (b) => parseInt(b, 16)));
    // `2026-12-25 02:00:00.5+00`, unless it is `infinity`.
    case 1114:
    case 1184:
      return text.replace(" ", "T").replace(/\+00$/, "Z");
    default:
      return text;
  }
}

/** Reads `{…}` from `start`, and where it ends. */
function readArray(item: number, text: string, start: number): { items: unknown[]; end: number } {
  const items: unknown[] = [];
  let at = start + 1;
  while (at < text.length && text[at] !== "}") {
    if (text[at] === "{") {
      const inner = readArray(item, text, at);
      items.push(inner.items);
      at = inner.end;
    } else if (text[at] === '"') {
      let value = "";
      for (at += 1; at < text.length && text[at] !== '"'; at += 1) {
        if (text[at] === "\\") at += 1;
        value += text.charAt(at);
      }
      items.push(readValue(item, value));
      at += 1;
    } else {
      const from = at;
      while (at < text.length && text[at] !== "," && text[at] !== "}") at += 1;
      const value = text.slice(from, at);
      items.push(value === "NULL" ? null : readValue(item, value));
    }
    if (text[at] === ",") at += 1;
  }
  return { items, end: at + 1 };
}
