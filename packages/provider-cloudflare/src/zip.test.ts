/** The bundle reader: what it reads, and the archives it refuses. */
import { describe, expect, it } from "vitest";

import { writeZip } from "../test/zip.ts";
import { crc32, readZip } from "./zip.ts";

const text = (s: string) => new TextEncoder().encode(s);

describe("readZip", () => {
  it("computes CRC-32 as ZIP does", () => {
    expect(crc32(text("123456789")).toString(16)).toBe("cbf43926");
  });

  it("reads stored and deflated entries", async () => {
    const big = "the same line again\n".repeat(500);
    const archive = await writeZip([
      { path: "bundle.json", bytes: text("{}"), stored: true },
      { path: "worker/index.js", bytes: text(big) },
    ]);
    const read = await readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect([...read.files.keys()]).toEqual(["bundle.json", "worker/index.js"]);
    expect(new TextDecoder().decode(read.files.get("worker/index.js"))).toBe(big);
  });

  it("refuses what is not a ZIP, or one cut short", async () => {
    expect(await readZip(text("not an archive at all, not at all"))).toEqual({
      ok: false,
      problem: "not_zip",
    });
    const archive = await writeZip([{ path: "a.txt", bytes: text("a") }]);
    expect((await readZip(archive.slice(0, archive.length - 5))).ok).toBe(false);
  });

  it("refuses an entry whose CRC-32 does not match", async () => {
    const archive = await writeZip([{ path: "a.txt", bytes: text("hello"), stored: true }]);
    archive[30 + "a.txt".length] = "j".charCodeAt(0);
    expect(await readZip(archive)).toEqual({ ok: false, problem: "bad_entry" });
  });

  it("stops inflating at the size the directory gives", async () => {
    const archive = await writeZip([{ path: "bomb", bytes: new Uint8Array(1_000_000) }]);
    // The directory claims 10 bytes; the data inflates to a million.
    const view = new DataView(archive.buffer);
    const end = archive.length - 22;
    const central = view.getUint32(end + 16, true);
    view.setUint32(central + 24, 10, true);
    expect(await readZip(archive)).toEqual({ ok: false, problem: "bad_entry" });
  });

  it("refuses more than the limits, ZIP64 and encrypted entries", async () => {
    const archive = await writeZip([
      { path: "a", bytes: text("a") },
      { path: "b", bytes: text("b") },
    ]);
    expect(await readZip(archive, { entries: 1, bytes: 100 })).toEqual({
      ok: false,
      problem: "too_large",
    });
    expect(await readZip(archive, { entries: 10, bytes: 1 })).toEqual({
      ok: false,
      problem: "too_large",
    });
    const view = new DataView(archive.buffer);
    const central = view.getUint32(archive.length - 22 + 16, true);
    view.setUint16(central + 8, 1, true);
    expect(await readZip(archive)).toEqual({ ok: false, problem: "unsupported" });
    view.setUint16(central + 8, 0, true);
    view.setUint32(central + 24, 0xffffffff, true);
    expect(await readZip(archive)).toEqual({ ok: false, problem: "unsupported" });
  });

  it("refuses the same path twice", async () => {
    const archive = await writeZip([
      { path: "a", bytes: text("a") },
      { path: "a", bytes: text("b") },
    ]);
    expect(await readZip(archive)).toEqual({ ok: false, problem: "bad_entry" });
  });
});
