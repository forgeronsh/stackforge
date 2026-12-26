/**
 * The PDF engine (`crates/sf-pdf`, through its WebAssembly module), called by numbers: the same code,
 * and the same PDF, as a server.
 */

/** What `blob.pdf` asks (the contract says each), and `at`: when it is made, in seconds. */
export interface DocumentAsk {
  html: string;
  header?: string | undefined;
  footer?: string | undefined;
  size: "A3" | "A4" | "A5" | "Letter";
  landscape: boolean;
  margin: number;
  title?: string | undefined;
  author?: string | undefined;
  language?: string | undefined;
  archive: boolean;
  attachments: {
    name: string;
    content_type: string;
    content: string;
    description?: string | undefined;
    relationship: "source" | "data" | "alternative" | "supplement";
  }[];
  at: number;
}

/** The files it shows and is written with, by the name the HTML gives them. */
export interface DocumentFiles {
  images: [name: string, bytes: Uint8Array][];
  fonts: [name: string, bytes: Uint8Array][];
}

/** Why there is no PDF, in words for the author of the app. */
export interface DocumentRefusal {
  refused: "constraint_failed" | "too_large";
  message: string;
}

/** A call as the module reads it: `json` bytes of JSON, then the bytes of the files. */
export interface DocumentCall {
  json: number;
  bytes: Uint8Array<ArrayBuffer>;
}

export function documentCall(ask: DocumentAsk, { images, fonts }: DocumentFiles): DocumentCall {
  const listed = (files: DocumentFiles["images"]) =>
    files.map(([name, bytes]) => [name, bytes.length]);
  const json = new TextEncoder().encode(
    JSON.stringify({ ...ask, images: listed(images), fonts: listed(fonts) }),
  );
  const files = [...images, ...fonts].map(([, bytes]) => bytes);
  const bytes = new Uint8Array(files.reduce((sum, file) => sum + file.length, json.length));
  let at = 0;
  for (const piece of [json, ...files]) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return { json: json.length, bytes };
}

interface Exports {
  memory: { buffer: ArrayBuffer };
  input(length: number): number;
  write(json: number): number;
  output(): number;
  output_length(): number;
}

/** An engine over `start`, which makes an instance of the module. It writes one at a time. */
export function documentEngine(start: () => Promise<unknown>) {
  let instance: Promise<Exports> | undefined;
  let last: Promise<unknown> = Promise.resolve();

  const one = async ({ json, bytes }: DocumentCall): Promise<Uint8Array | DocumentRefusal> => {
    instance ??= start() as Promise<Exports>;
    try {
      const wasm = await instance;
      const at = wasm.input(bytes.length);
      new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
      const failed = wasm.write(json);
      const out = new Uint8Array(wasm.memory.buffer, wasm.output(), wasm.output_length()).slice();
      if (failed === 0) return out;
      return {
        refused: failed === 2 ? "too_large" : "constraint_failed",
        message: new TextDecoder().decode(out),
      };
    } catch (error) {
      // What stopped in the middle is not used again.
      instance = undefined;
      // A trap of the module (`WebAssembly.RuntimeError`): a document that trips it.
      if (error instanceof Error && error.name === "RuntimeError")
        return { refused: "constraint_failed", message: "The document cannot be laid out." };
      throw error;
    }
  };

  return (call: DocumentCall) => {
    const mine = last.then(() => one(call));
    last = mine.catch(() => undefined);
    return mine;
  };
}
