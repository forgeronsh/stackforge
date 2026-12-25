import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { pictureEngine } from "./engine.ts";
import { resizeHere, type PictureAsk } from "./index.ts";

const read = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../fixtures/image/${file}`, import.meta.url).href));
const { cases } = JSON.parse(read("cases.json").toString()) as {
  cases: { name: string; file: string; ask: PictureAsk; expect: Record<string, unknown> }[];
};

describe("the picture engine, as the cloud runs it", () => {
  it.each(cases)("$name", async ({ file, ask, expect: expected }) => {
    const got = await resizeHere(read(file), ask);
    expect(
      "refused" in got
        ? got
        : {
            width: got.width,
            height: got.height,
            type: got.contentType,
            bytes: got.bytes.length,
            sha256: createHash("sha256").update(got.bytes).digest("hex"),
          },
    ).toEqual(expected);
  });

  it("starts again after a file that trips it, or stops halfway", async () => {
    let starts = 0;
    const memory = { buffer: new ArrayBuffer(16) };
    const trap = Object.assign(new Error("unreachable"), { name: "RuntimeError" });
    const resize = pictureEngine(async () => {
      starts += 1;
      return {
        ...{ memory, input: () => 0, output: () => 0, output_length: () => 2 },
        ...{ output_width: () => 1, output_height: () => 1, output_format: () => 2 },
        resize: () => {
          if (starts === 1) throw trap;
          return 0;
        },
      };
    });
    async function* body(length: number) {
      yield new Uint8Array(length);
    }
    const ask: PictureAsk = { fit: "inside", quality: 80 };
    const [tripped, short, good] = await Promise.allSettled([
      resize(4, body(4), ask),
      resize(4, body(3), ask),
      resize(4, body(4), ask),
    ]);
    expect(tripped).toMatchObject({ value: { refused: "constraint_failed" } });
    expect(short.status).toBe("rejected");
    expect(good).toMatchObject({ value: { contentType: "image/png", width: 1 } });
    expect(starts).toBe(3);
  });
});
