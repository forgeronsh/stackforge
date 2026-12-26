/** Bytes in and out: what both protocols share under their messages. */
import { hostError, limits } from "@stackforge/contracts/host-api";

import { fromUtf8, utf8 } from "../bytes.ts";
import { Failure } from "../failure.ts";

/** A connection to a database, which can turn to TLS once both sides agreed to. */
export interface SqlChannel {
  /** What came, at least a byte; null, the server closed. */
  read(): Promise<Uint8Array | null>;
  write(bytes: Uint8Array): Promise<void>;
  /** Speaks TLS from here on. */
  startTls(): void;
  /** Whether what is written now is encrypted. */
  readonly encrypted: boolean;
  /** Whether either side ended it. */
  readonly closed: boolean;
  close(): void;
}

export const unavailable = (why: string) => new Failure(hostError("unavailable", why));

/** The server said something its protocol does not have at this point. */
export const unexpected = () =>
  unavailable("The database gave an answer that is not in its protocol.");

export const tooLarge = () =>
  new Failure(
    hostError(
      "too_large",
      `The answer is larger than ${limits.connector_rows} rows or ${limits.http_body_bytes} bytes: ask for less, with a \`limit\`.`,
    ),
  );

/** The two ways of a connection, and what was read ahead. */
export class Wire {
  /** Bytes read since the statement began. */
  received = 0;
  #ahead: Uint8Array = new Uint8Array();

  constructor(readonly channel: SqlChannel) {}

  send(bytes: Uint8Array): Promise<void> {
    return this.channel.write(bytes);
  }

  /** The next `size` bytes. Past the limit of an answer, none. */
  async take(size: number): Promise<Uint8Array> {
    this.received += size;
    if (this.received > limits.http_body_bytes) throw tooLarge();
    if (this.#ahead.length < size) {
      const chunks = [this.#ahead];
      let length = this.#ahead.length;
      while (length < size) {
        const chunk = await this.channel.read();
        if (chunk === null) throw unavailable("The connection to the database was lost.");
        chunks.push(chunk);
        length += chunk.length;
      }
      this.#ahead = concat(chunks);
    }
    const taken = this.#ahead.subarray(0, size);
    this.#ahead = this.#ahead.subarray(size);
    return taken;
  }

  /** Turns to TLS. What came before it in clear was read already, or somebody added it. */
  startTls(): void {
    if (this.#ahead.length > 0) throw unexpected();
    this.channel.startTls();
  }
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** Reads a message, field by field. `little`: the order of the bytes of its numbers. */
export class Fields {
  #at = 0;
  readonly #view: DataView;

  constructor(
    readonly bytes: Uint8Array,
    readonly little: boolean,
  ) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get rest(): Uint8Array {
    return this.bytes.subarray(this.#at);
  }

  #pass(size: number): number {
    const at = this.#at;
    if (at + size > this.bytes.length) throw unexpected();
    this.#at += size;
    return at;
  }

  take(size: number): Uint8Array {
    const at = this.#pass(size);
    return this.bytes.subarray(at, at + size);
  }

  u8 = () => this.#view.getUint8(this.#pass(1));
  i8 = () => this.#view.getInt8(this.#pass(1));
  u16 = () => this.#view.getUint16(this.#pass(2), this.little);
  i16 = () => this.#view.getInt16(this.#pass(2), this.little);
  u32 = () => this.#view.getUint32(this.#pass(4), this.little);
  i32 = () => this.#view.getInt32(this.#pass(4), this.little);
  u64 = () => this.#view.getBigUint64(this.#pass(8), this.little);
  i64 = () => this.#view.getBigInt64(this.#pass(8), this.little);
  f32 = () => this.#view.getFloat32(this.#pass(4), this.little);
  f64 = () => this.#view.getFloat64(this.#pass(8), this.little);

  /** The text before the next zero, which is passed. */
  text(): string {
    const end = this.bytes.indexOf(0, this.#at);
    if (end < 0) throw unexpected();
    const text = fromUtf8(this.take(end - this.#at));
    this.#pass(1);
    return text;
  }
}

/** Writes a message, field by field. */
export class Writer {
  readonly #parts: Uint8Array[] = [];

  constructor(readonly little: boolean) {}

  bytes(bytes: Uint8Array | readonly number[]): this {
    this.#parts.push(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
    return this;
  }

  /** A text, and the zero that ends it. */
  text(text: string): this {
    return this.bytes(utf8(text)).bytes([0]);
  }

  #number(size: number, write: (view: DataView) => void): this {
    const bytes = new Uint8Array(size);
    write(new DataView(bytes.buffer));
    return this.bytes(bytes);
  }

  u16 = (n: number) => this.#number(2, (v) => v.setUint16(0, n, this.little));
  i32 = (n: number) => this.#number(4, (v) => v.setInt32(0, n, this.little));
  i64 = (n: bigint) => this.#number(8, (v) => v.setBigInt64(0, n, this.little));
  f64 = (n: number) => this.#number(8, (v) => v.setFloat64(0, n, this.little));

  end = (): Uint8Array => concat(this.#parts);
}

type Bytes = Uint8Array<ArrayBuffer>;

export const digest = async (algorithm: "SHA-1" | "SHA-256", ...parts: Uint8Array[]) =>
  new Uint8Array(await crypto.subtle.digest(algorithm, concat(parts) as Bytes));

export const xor = (a: Uint8Array, b: Uint8Array): Uint8Array =>
  a.map((byte, i) => byte ^ (b[i] ?? 0));

/** Who connects, to what. */
export interface SqlLogin {
  user: string;
  password: string;
  database: string;
  /** Whether statements may change something. */
  write: boolean;
  /** Whether a server without TLS is refused. */
  tlsRequired: boolean;
  /** Drawn for each connection: SCRAM proves the password with it. */
  nonce: string;
}
