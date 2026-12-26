/**
 * MySQL and MariaDB, protocol 4.1. The session reads only unless the connector declares `write`;
 * each statement is prepared, so the server refuses a second one in it, and its values come back
 * in their binary form.
 */
import { type HostErrorKind, hostError, limits } from "@stackforge/contracts/host-api";

import { fromBase64, fromUtf8, utf8 } from "../bytes.ts";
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

/**
 * LONG_PASSWORD, FOUND_ROWS (an update counts the rows it found, as PostgreSQL does), LONG_FLAG,
 * CONNECT_WITH_DB, PROTOCOL_41, TRANSACTIONS, SECURE_CONNECTION, MULTI_RESULTS,
 * PS_MULTI_RESULTS, PLUGIN_AUTH. Neither local files nor several statements in one.
 */
const CAPABILITIES = 0xe_a20f;
const TLS = 0x800;
/** utf8mb4_general_ci, which every version knows. */
const CHARSET = 45;
/** The charset of a column that holds bytes. */
const BINARY = 63;
const PACKET = 0xff_ffff;
const MORE_RESULTS = 8;

interface Column {
  name: string;
  charset: number;
  type: number;
  unsigned: boolean;
}

const writer = () => new Writer(true);
const fields = (bytes: Uint8Array) => new Fields(bytes, true);

export class MySql {
  readonly #wire: Wire;
  #sequence = 0;

  private constructor(channel: SqlChannel) {
    this.#wire = new Wire(channel);
  }

  static async open(channel: SqlChannel, login: SqlLogin): Promise<MySql> {
    const mysql = new MySql(channel);
    const greeting = fields(await mysql.#read());
    // Too many connections, or this address is not welcome.
    if (greeting.u8() !== 10) throw unavailable("The database refuses the connection.");
    const version = greeting.text();
    greeting.take(4);
    const start = greeting.take(8);
    greeting.u8();
    const low = greeting.u16();
    greeting.take(3);
    greeting.u16();
    const size = greeting.u8();
    greeting.take(10);
    let challenge = concat([start, greeting.take(Math.max(size - 8, 13))]).subarray(0, 20);
    let method = greeting.rest.includes(0) ? greeting.text() : "mysql_native_password";

    const tls = (low & TLS) !== 0;
    if (!tls && login.tlsRequired) throw unavailable("The database does not offer TLS.");
    const hello = writer()
      .i32(tls ? CAPABILITIES | TLS : CAPABILITIES)
      .i32(0x100_0000)
      .bytes([CHARSET])
      .bytes(new Uint8Array(23));
    if (tls) {
      await mysql.#write(hello.end());
      mysql.#wire.startTls();
    }
    const proof = (await prove(method, login.password, challenge)) ?? new Uint8Array();
    await mysql.#write(
      hello
        .text(login.user)
        .bytes([proof.length])
        .bytes(proof)
        .text(login.database)
        .text(method)
        .end(),
    );
    for (let signedIn = false; !signedIn;) {
      const packet = await mysql.#read();
      const body = fields(packet);
      switch (body.u8()) {
        case 0:
          signedIn = true;
          break;
        case 0xff:
          throw refusedLogin(packet);
        // Another way to sign in, with a challenge of its own.
        case 0xfe: {
          method = body.text();
          challenge = body.rest.subarray(0, 20);
          const again = await prove(method, login.password, challenge);
          if (again === null)
            throw unavailable(
              "The database asks for a way to sign in that Stackforge does not have.",
            );
          await mysql.#write(again);
          break;
        }
        // The server knows this password already (3), or asks for it whole (4).
        case 1: {
          const asks = body.u8();
          if (asks === 3) break;
          if (asks !== 4) throw unexpected();
          if (!channel.encrypted)
            throw unavailable("The database asks for the password, and does not offer TLS.");
          await mysql.#write(writer().text(login.password).end());
          break;
        }
        default:
          throw unexpected();
      }
    }
    const time = limits.connector_statement_ms;
    for (const sql of [
      "SET NAMES utf8mb4",
      "SET SESSION time_zone='+00:00',autocommit=1",
      `SET SESSION TRANSACTION READ ${login.write ? "WRITE" : "ONLY"}`,
    ]) {
      const refused = await mysql.#set(sql);
      if (refused !== null) throw refused;
    }
    // Each has its own name for it, and an old one has none.
    await mysql.#set(
      version.includes("MariaDB")
        ? `SET SESSION max_statement_time=${Math.floor(time / 1000)}`
        : `SET SESSION max_execution_time=${time}`,
    );
    return mysql;
  }

  async #set(sql: string): Promise<Failure | null> {
    await this.#command(3, utf8(sql));
    const reply = await this.#reply();
    return Failure.is(reply) ? reply : null;
  }

  #command(command: number, body: Uint8Array): Promise<void> {
    this.#sequence = 0;
    return this.#write(concat([Uint8Array.of(command), body]));
  }

  #write(body: Uint8Array): Promise<void> {
    const out: Uint8Array[] = [];
    // A full packet has a next one, even empty.
    for (let at = 0; at <= body.length; at += PACKET) {
      const part = body.subarray(at, at + PACKET);
      const size = part.length;
      out.push(Uint8Array.of(size, size >> 8, size >> 16, this.#sequence), part);
      this.#sequence = (this.#sequence + 1) & 0xff;
    }
    return this.#wire.send(concat(out));
  }

  async #read(): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (;;) {
      const [a = 0, b = 0, c = 0, sequence = 0] = await this.#wire.take(4);
      const size = a | (b << 8) | (c << 16);
      this.#sequence = (sequence + 1) & 0xff;
      parts.push(await this.#wire.take(size));
      if (size < PACKET) return parts.length === 1 ? parts[0]! : concat(parts);
    }
  }

  /** The start of the answer to a command. */
  async #reply(): Promise<Failure | { rows: number } | (SqlAnswer & { status: number })> {
    const packet = await this.#read();
    if (packet[0] === 0xff) return readRefusal(packet);
    const body = fields(packet);
    if (packet[0] !== 0) return { rows: Number(size(body)) };
    body.u8();
    const affected = Number(size(body));
    const inserted = size(body);
    return {
      columns: [],
      rows: [],
      affected,
      inserted: inserted > 0n ? whole(inserted) : null,
      status: body.u16(),
    };
  }

  async #columns(count: number): Promise<Column[]> {
    const columns: Column[] = [];
    for (let i = 0; i < count; i += 1) columns.push(column(await this.#read()));
    if (count > 0 && ended(await this.#read()) === null) throw unexpected();
    return columns;
  }

  /** Throws when the connection is lost; the refusal of the server is given. */
  async query(sql: string, params: readonly SqlParam[]): Promise<SqlAnswer | Failure> {
    this.#wire.received = 0;
    await this.#command(0x16, utf8(sql));
    const packet = await this.#read();
    if (packet[0] === 0xff) return readRefusal(packet);
    const prepared = fields(packet);
    prepared.u8();
    const id = prepared.take(4);
    const columns = prepared.u16();
    const takes = prepared.u16();
    await this.#columns(takes);
    await this.#columns(columns);
    let answer: SqlAnswer | Failure;
    let body: Uint8Array | Failure;
    try {
      count(takes, params.length);
      body = execution(id, params);
    } catch (error) {
      if (!Failure.is(error)) throw error;
      body = error;
    }
    if (Failure.is(body)) answer = body;
    else {
      await this.#command(0x17, body);
      answer = await this.#answer();
    }
    // Forgets the statement: the server answers nothing.
    await this.#command(0x19, id);
    return answer;
  }

  /** The first rows of the answer; a procedure may give more results, which are passed. */
  async #answer(): Promise<SqlAnswer | Failure> {
    let answer: SqlAnswer | null = null;
    for (;;) {
      const reply = await this.#reply();
      if (Failure.is(reply)) return reply;
      const result = "status" in reply ? reply : await this.#rows(reply.rows);
      if (Failure.is(result)) return result;
      const { status, ...next } = result;
      if (answer === null || answer.columns.length === 0) answer = next;
      if ((status & MORE_RESULTS) === 0) return answer;
    }
  }

  async #rows(count: number): Promise<(SqlAnswer & { status: number }) | Failure> {
    const columns = await this.#columns(count);
    const rows: unknown[][] = [];
    for (;;) {
      const packet = await this.#read();
      if (packet[0] === 0xff) return readRefusal(packet);
      const status = ended(packet);
      if (status !== null)
        return {
          columns: columns.map((c) => c.name),
          rows,
          affected: rows.length,
          inserted: null,
          status,
        };
      if (rows.length === limits.connector_rows) throw tooLarge();
      rows.push(row(columns, packet));
    }
  }
}

/** The status in an end of rows (EOF), if the packet is one. */
const ended = (packet: Uint8Array): number | null =>
  packet.length === 5 && packet[0] === 0xfe ? packet[3]! | (packet[4]! << 8) : null;

/** A number whose size is in its first byte. */
function size(body: Fields): bigint {
  const first = body.u8();
  const length = { 0xfc: 2, 0xfd: 3, 0xfe: 8 }[first];
  if (length === undefined) return BigInt(first);
  return body.take(length).reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
}

const sized = (body: Fields): Uint8Array => body.take(Number(size(body)));

/** What proves the password for the server's challenge, by the way to sign in it names. */
async function prove(
  method: string,
  password: string,
  challenge: Uint8Array,
): Promise<Uint8Array | null> {
  const caching = method === "caching_sha2_password";
  if (!caching && method !== "mysql_native_password") return null;
  if (password === "") return new Uint8Array();
  const algorithm = caching ? "SHA-256" : "SHA-1";
  const once = await digest(algorithm, utf8(password));
  const twice = await digest(algorithm, once);
  const mask = caching ? [twice, challenge] : [challenge, twice];
  return xor(once, await digest(algorithm, ...mask));
}

/** Why the server refused something: its number, its state and its words. */
function readRefusal(packet: Uint8Array): Failure {
  const body = fields(packet);
  body.u8();
  const code = body.u16();
  const text = fromUtf8(body.rest);
  const state = text.startsWith("#") ? text.slice(1, 6) : null;
  return new Failure(hostError(kindOf(code, state), state === null ? text : text.slice(6)));
}

function kindOf(code: number, state: string | null): HostErrorKind {
  switch (code) {
    // The time given to a statement, and to wait for a lock.
    case 1205:
    case 1969:
    case 3024:
      return "timeout";
    case 1792:
      return "forbidden_statement";
    case 1213:
      return "unavailable";
    // Its CHECK constraints have no state of their own.
    case 3819:
    case 4025:
      return "constraint_failed";
    default:
      return state === "23000" ? "constraint_failed" : "sql_error";
  }
}

/** A refusal to sign in. The app learns the reason, not the name it signs in with. */
function refusedLogin(packet: Uint8Array): Failure {
  switch ((packet[1] ?? 0) | ((packet[2] ?? 0) << 8)) {
    case 1044:
    case 1045:
    case 1698:
      return unavailable("The database refuses this name, this password or this address.");
    case 1049:
      return unavailable("The server has no database of this name.");
    case 1040:
    case 1203:
      return unavailable("The database has no connection left.");
    default:
      return unavailable("The database refuses the connection.");
  }
}

function column(packet: Uint8Array): Column {
  const body = fields(packet);
  // The catalog, the schema, the table and its first name.
  for (let i = 0; i < 4; i += 1) sized(body);
  const name = fromUtf8(sized(body));
  sized(body);
  body.u8();
  const charset = body.u16();
  body.take(4);
  const type = body.u8();
  return { name, charset, type, unsigned: (body.u16() & 0x20) !== 0 };
}

/** The body of an execution: the statement, and its values with their types. */
function execution(id: Uint8Array, params: readonly SqlParam[]): Uint8Array {
  const body = writer().bytes(id).bytes([0, 1, 0, 0, 0]);
  if (params.length === 0) return body.end();
  const nulls = new Uint8Array(Math.ceil(params.length / 8));
  const types: number[] = [];
  const values = writer();
  const text = (written: string) => {
    types.push(0xfd, 0);
    writeSized(values, utf8(written));
  };
  for (const [i, param] of params.entries()) {
    if (param === null) {
      nulls[i >> 3]! |= 1 << (i & 7);
      types.push(6, 0);
    } else if (typeof param === "boolean") {
      types.push(1, 0);
      values.bytes([param ? 1 : 0]);
    } else if (typeof param === "number") {
      const exact = Number.isSafeInteger(param);
      types.push(exact ? 8 : 5, 0);
      if (exact) values.i64(BigInt(param));
      else values.f64(param);
    } else if (typeof param === "string") text(param);
    // `2026-12-25 02:00:00.000`, in the session's UTC.
    else if ("$date" in param) text(param.$date.replace(/Z+$/, "").replace("T", " "));
    else if ("$blob" in param) {
      types.push(0xfc, 0);
      writeSized(values, fromBase64(param.$blob));
    } else if (Array.isArray(param.$json))
      throw sqlError(
        "MySQL has no arrays: write one `?` for each value, or pass `JSON.stringify(list)` for a JSON column.",
      );
    else text(JSON.stringify(param.$json));
  }
  return body.bytes(nulls).bytes([1]).bytes(types).bytes(values.end()).end();
}

function writeSized(out: Writer, bytes: Uint8Array): void {
  if (bytes.length < 0xfb) out.bytes([bytes.length]);
  else out.bytes([0xfe]).i64(BigInt(bytes.length));
  out.bytes(bytes);
}

function row(columns: readonly Column[], packet: Uint8Array): unknown[] {
  const body = fields(packet);
  body.u8();
  const nulls = body.take((columns.length + 9) >> 3);
  return columns.map((column, i) => {
    const bit = i + 2;
    return (nulls[bit >> 3]! & (1 << (bit & 7))) === 0 ? readValue(column, body) : null;
  });
}

function readValue({ type, unsigned, charset }: Column, body: Fields): unknown {
  switch (type) {
    case 1:
      return unsigned ? body.u8() : body.i8();
    case 2:
    case 13:
      return unsigned ? body.u16() : body.i16();
    case 3:
    case 9:
      return unsigned ? body.u32() : body.i32();
    case 8:
      return whole(unsigned ? body.u64() : body.i64());
    case 4:
      return shortest(body.f32());
    case 5:
      return float(String(body.f64()));
    case 7:
    case 10:
    case 12:
      return date(type, body);
    case 11:
      return time(body);
    // A few bits, as the number they write.
    case 16:
      return whole(sized(body).reduce((n, byte) => (n << 8n) | BigInt(byte), 0n));
    case 0:
    case 0xf6:
      return fromUtf8(sized(body));
    case 0xf5:
      return json(fromUtf8(sized(body)));
    default:
      return charset === BINARY ? blob(sized(body)) : fromUtf8(sized(body));
  }
}

/** The shortest number that is this FLOAT: 0.1, and not 0.10000000149011612. */
function shortest(n: number): number | string {
  if (!Number.isFinite(n)) return String(n);
  let digits = 1;
  while (digits < 9 && Math.fround(Number(n.toPrecision(digits))) !== n) digits += 1;
  return Number(n.toPrecision(digits));
}

const two = (n: number) => String(n).padStart(2, "0");

/** `.5` for 500 000 microseconds, nothing for none. */
const fraction = (micro: number) =>
  micro === 0 ? "" : `.${String(micro).padStart(6, "0").replace(/0+$/, "")}`;

/** `2026-12-25`, `2026-12-25T02:00:00.5`, and with a `Z` for a TIMESTAMP, which is an instant. */
function date(type: number, body: Fields): string {
  const length = body.u8();
  const [year, month, day] = length >= 4 ? [body.u16(), body.u8(), body.u8()] : [0, 0, 0];
  const [h, m, s] = length >= 7 ? [body.u8(), body.u8(), body.u8()] : [0, 0, 0];
  const micro = length >= 11 ? body.u32() : 0;
  const written = `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
  return type === 10
    ? written
    : `${written}T${two(h)}:${two(m)}:${two(s)}${fraction(micro)}${type === 7 ? "Z" : ""}`;
}

/** `-12:30:00`: a TIME goes past a day, either way. */
function time(body: Fields): string {
  const length = body.u8();
  if (length < 8) return "00:00:00";
  const sign = body.u8() === 1 ? "-" : "";
  const hours = body.u32() * 24 + body.u8();
  const clock = `${sign}${two(hours)}:${two(body.u8())}:${two(body.u8())}`;
  return clock + fraction(length >= 12 ? body.u32() : 0);
}
