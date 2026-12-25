import { isStackforgeError } from "./errors.ts";

/* The responses a `route()` gives most often, besides `new Response(...)`: a stream, a CSV file. */

/** Proxies close a stream that says nothing for a minute or so. */
const KEEP_ALIVE_MS = 15_000;

/** Sends one event: a text as it is, anything else as JSON. Waits while the reader is behind. */
export type Send = (
  data: unknown,
  options?: {
    /** The type of the event: `source.addEventListener(event, ...)`. Default: `message`. */
    event?: string;
    /** What the browser sends back (`Last-Event-ID`) when it connects again. */
    id?: string;
  },
) => Promise<void>;

/**
 * What `write` gives, as a body. It starts with the first read, not before: by then the writes of
 * the route are saved. A write waits until it is read, and fails once the reader has left.
 */
function streamed(
  produce: (write: (text: string) => Promise<void>, signal: AbortSignal) => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const gone = new AbortController();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const [reader, writer] = [readable.getReader(), writable.getWriter()];
  let started = false;
  const start = async () => {
    try {
      await produce((text) => writer.write(encoder.encode(text)), gone.signal);
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => undefined);
    }
  };
  return new ReadableStream(
    {
      async pull(controller) {
        if (!started) void start();
        started = true;
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel(reason) {
        gone.abort(reason);
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

const oneLine = (text: string) => text.replace(/[\r\n\0]+/g, " ");

/**
 * Server-sent events: `sse(async (send) => { for await (const part of parts) await send(part) })`.
 * `signal` says when the reader leaves, and the next `send` fails. An error of the code is sent as
 * an event `error`, then the stream ends.
 */
export function sse(
  produce: (send: Send, signal: AbortSignal) => Promise<void>,
  init: { headers?: Headers | Record<string, string> } = {},
): Response {
  const body = streamed(async (write, signal) => {
    const beat = setInterval(() => void write(": \n\n").catch(() => undefined), KEEP_ALIVE_MS);
    const send: Send = (data, { event, id } = {}) => {
      const text = typeof data === "string" ? data : (JSON.stringify(data) ?? "null");
      const lines = [
        ...(event === undefined ? [] : [`event: ${oneLine(event)}`]),
        ...(id === undefined ? [] : [`id: ${oneLine(id)}`]),
        ...text.split(/\r\n|\r|\n/).map((line) => `data: ${line}`),
      ];
      return write(`${lines.join("\n")}\n\n`);
    };
    try {
      await produce(send, signal);
    } catch (error) {
      if (signal.aborted) return;
      const known = isStackforgeError(error) && error.code !== "INTERNAL";
      if (!known) console.error(error);
      const { code, message } = known ? error : { code: "INTERNAL", message: "Internal error." };
      await send({ code, message }, { event: "error" });
    } finally {
      clearInterval(beat);
    }
  });
  const headers = new Headers(init.headers);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.set("cache-control", "no-store, no-transform");
  // nginx, in front of a server of one's own, would keep the events back.
  headers.set("x-accel-buffering", "no");
  return new Response(body, { headers });
}

export interface CsvOptions<Row> {
  /** The name of the file, `deals.csv`. */
  filename: string;
  /** The fields to write, in order, or their titles: `{ title: "Deal", cents: "Amount" }`. */
  columns?: readonly (keyof Row & string)[] | { readonly [K in keyof Row & string]?: string };
  /** Excel in French opens `;`. Default: `,`. */
  separator?: "," | ";" | "\t";
}

/** Sent together: a piece per row would be slow. */
const PIECE = 16_384;

/**
 * A CSV file, sent as its rows are read, however many: `csv(deals.each(), { filename: "deals.csv" })`.
 * Without `columns`, those of the first row.
 */
export function csv<Row extends object>(
  rows: Iterable<Row> | AsyncIterable<Row>,
  { filename, columns, separator = "," }: CsvOptions<Row>,
): Response {
  const line = (cells: readonly unknown[]) =>
    `${cells.map((cell) => cellOf(cell, separator)).join(separator)}\r\n`;
  const body = streamed(async (write) => {
    let titles: [string, string][] | undefined = Array.isArray(columns)
      ? columns.map((name) => [name, name])
      : columns && (Object.entries(columns) as [string, string][]);
    // The mark by which Excel knows UTF-8.
    let piece = "\ufeff";
    if (titles) piece += line(titles.map(([, title]) => title));
    for await (const row of rows) {
      if (!titles) {
        titles = Object.keys(row).map((name) => [name, name]);
        piece += line(titles.map(([, title]) => title));
      }
      piece += line(titles.map(([name]) => (row as Record<string, unknown>)[name]));
      if (piece.length < PIECE) continue;
      await write(piece);
      piece = "";
    }
    if (piece !== "") await write(piece);
  });
  const exact = encodeURIComponent(filename).replaceAll("'", "%27");
  const plain = filename.replace(/[^\w. -]/g, "_");
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${plain}"; filename*=UTF-8''${exact}`,
    },
  });
}

/** A text that a spreadsheet would run as a formula gets an apostrophe; a number stays one. */
function cellOf(value: unknown, separator: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean")
    return String(value);
  const text =
    typeof value === "string"
      ? value
      : value instanceof Date
        ? value.toISOString()
        : JSON.stringify(value);
  const safe = /^\s*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /["\r\n]|^\s|\s$/.test(safe) || safe.includes(separator)
    ? `"${safe.replaceAll('"', '""')}"`
    : safe;
}
