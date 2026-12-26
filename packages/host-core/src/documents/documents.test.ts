import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { documentEngine } from "./engine.ts";
import { writeHere, type DocumentAsk } from "./index.ts";

const read = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../fixtures/pdf/${file}`, import.meta.url).href));
const cases = JSON.parse(read("cases.json").toString()) as {
  name: string;
  ask: DocumentAsk;
  images?: string[];
  sha256?: string;
  refused?: string;
}[];

describe("the PDF engine, as the cloud runs it", () => {
  it.each(cases)("$name", async ({ ask, images = [], sha256, refused }) => {
    const pdf = await writeHere(ask, {
      images: images.map((name) => [name, read(name)]),
      fonts: [],
    });
    const got =
      pdf instanceof Uint8Array ? createHash("sha256").update(pdf).digest("hex") : pdf.message;
    expect(got).toContain(refused ?? sha256);
  });

  it("starts again after a document that trips it", async () => {
    let starts = 0;
    const write = documentEngine(async () => {
      starts += 1;
      return {
        ...{ memory: { buffer: new ArrayBuffer(16) }, input: () => 0, output: () => 0 },
        output_length: () => 2,
        write: () => {
          if (starts === 1) throw Object.assign(new Error("unreachable"), { name: "RuntimeError" });
          return 0;
        },
      };
    });
    const call = { json: 1, bytes: new Uint8Array(4) };
    expect(await write(call)).toMatchObject({ refused: "constraint_failed" });
    expect(await write(call)).toHaveLength(2);
    expect(starts).toBe(2);
  });
});
