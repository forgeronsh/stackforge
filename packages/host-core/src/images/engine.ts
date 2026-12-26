/**
 * The picture engine (`crates/sf-image`, through its WebAssembly module), called by numbers: the
 * same code, and the same pictures, as a server.
 */

export interface PictureAsk {
  width?: number | undefined;
  height?: number | undefined;
  fit: "inside" | "cover";
  format?: "jpeg" | "png" | "webp" | undefined;
  /** Of a JPEG, from 1 to 100. */
  quality: number;
}

export interface Picture {
  bytes: Uint8Array;
  width: number;
  height: number;
  contentType: string;
}

/** Why there is no picture, in words for the author of the app. */
export interface PictureRefusal {
  refused: "constraint_failed" | "too_large";
  message: string;
}

interface Exports {
  memory: { buffer: ArrayBuffer };
  input(length: number): number;
  resize(width: number, height: number, cover: number, format: number, quality: number): number;
  output(): number;
  output_length(): number;
  output_width(): number;
  output_height(): number;
  output_format(): number;
}

const FORMATS = ["jpeg", "png", "webp"] as const;
const DAMAGED: PictureRefusal = {
  refused: "constraint_failed",
  message: "This picture is damaged.",
};

/** An engine over `start`, which makes an instance of the module. It works on one at a time. */
export function pictureEngine(start: () => Promise<unknown>) {
  let instance: Promise<Exports> | undefined;
  let last: Promise<unknown> = Promise.resolve();

  const one = async (
    size: number,
    body: AsyncIterable<Uint8Array>,
    ask: PictureAsk,
  ): Promise<Picture | PictureRefusal> => {
    instance ??= start() as Promise<Exports>;
    const wasm = await instance;
    try {
      // Straight into the memory of the module: a second copy would be one too many.
      const at = wasm.input(size);
      let length = 0;
      for await (const piece of body) {
        if (length + piece.length > size) throw new RangeError("more bytes than were said");
        new Uint8Array(wasm.memory.buffer, at + length, piece.length).set(piece);
        length += piece.length;
      }
      if (length < size) throw new RangeError("fewer bytes than were said");
      const format = ask.format === undefined ? 0 : FORMATS.indexOf(ask.format) + 1;
      const failed = wasm.resize(
        ask.width ?? 0,
        ask.height ?? 0,
        ask.fit === "cover" ? 1 : 0,
        format,
        ask.quality,
      );
      const bytes = new Uint8Array(wasm.memory.buffer, wasm.output(), wasm.output_length()).slice();
      if (failed !== 0)
        return {
          refused: failed === 2 ? "too_large" : "constraint_failed",
          message: new TextDecoder().decode(bytes),
        };
      return {
        bytes,
        width: wasm.output_width(),
        height: wasm.output_height(),
        contentType: `image/${FORMATS[wasm.output_format() - 1] ?? "jpeg"}`,
      };
    } catch (error) {
      // What stopped in the middle is not used again.
      instance = undefined;
      // A trap of the module (`WebAssembly.RuntimeError`): a file made to trip its decoder.
      if (error instanceof Error && error.name === "RuntimeError") return DAMAGED;
      throw error;
    }
  };

  return (size: number, body: AsyncIterable<Uint8Array>, ask: PictureAsk) => {
    const mine = last.then(() => one(size, body, ask));
    last = mine.catch(() => undefined);
    return mine;
  };
}
