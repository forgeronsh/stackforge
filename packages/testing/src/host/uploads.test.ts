import { RecordingHeader } from "@stackforge/contracts/host-api";
import { describe, expect, it } from "vitest";

import { HostFake } from "./fake.ts";

const header = RecordingHeader.parse({
  recording: "host-api/1",
  name: "uploads",
  description: "Files sent in parts.",
  now: "2026-12-20T09:00:00Z",
  app: { id: "moreau.tasks", version: "1.0.0" },
  resources: [
    { kind: "blob", name: "main" },
    { kind: "blob", name: "other" },
  ],
});

const PART = 8 * 1024 ** 2;
const setup = (options: ConstructorParameters<typeof HostFake>[1] = {}) => {
  const host = new HostFake(header, options);
  const ask = (op: string, args: Record<string, unknown>, resource = "main") =>
    host.call({ op, resource, args }) as Promise<{ ok: boolean; result?: any; error?: any }>;
  const open = async (args: Record<string, unknown> = {}) =>
    (await ask("blob.upload", { key: "film", ...args })).result.upload;
  const part = (id: string, n: number, body: Uint8Array) =>
    ask("blob.upload_part", { id, part: n, body: Buffer.from(body).toString("base64") });
  return { ask, open, part };
};

describe("an upload in parts through the host", () => {
  it("makes a file of unknown size, its last part shorter", async () => {
    const { ask, open, part } = setup();
    const upload = await open({ content_type: "video/mp4", metadata: { by: "ana" } });
    expect(upload).toMatchObject({ size: null, parts: null, url: null, complete: false });
    expect((await part(upload.id, 1, new Uint8Array(PART).fill(1))).ok).toBe(true);
    expect((await part(upload.id, 2, new Uint8Array(3).fill(2))).ok).toBe(true);
    // Not a file yet.
    expect((await ask("blob.head", { key: "film" })).result.object).toBeNull();
    const done = await ask("blob.upload_complete", { id: upload.id });
    expect(done.result.object).toMatchObject({
      size: PART + 3,
      content_type: "video/mp4",
      metadata: { by: "ana" },
      etag: expect.stringMatching(/-2$/),
    });
    const tail = await ask("blob.get", { key: "film", range: { offset: PART - 1 } });
    expect([...Buffer.from(tail.result.body, "base64")]).toEqual([1, 2, 2, 2]);
    // Asked again after an answer lost on the way: the same file.
    expect((await ask("blob.upload_complete", { id: upload.id })).result).toEqual(done.result);
    expect((await ask("blob.upload_status", { id: upload.id })).result.upload.complete).toBe(true);
  });

  it("refuses to finish with a hole, or a short part in the middle", async () => {
    const { ask, open, part } = setup();
    const { id } = await open();
    await part(id, 2, new Uint8Array(3));
    expect(await ask("blob.upload_complete", { id })).toMatchObject({
      error: { kind: "precondition_failed", message: expect.stringContaining("part 1 missing") },
    });
    await part(id, 1, new Uint8Array(3));
    expect(await ask("blob.upload_complete", { id })).toMatchObject({
      error: { kind: "precondition_failed", message: expect.stringContaining("Part 1") },
    });
  });

  it("makes an empty file of an empty upload", async () => {
    const { ask, open } = setup();
    const { id, parts } = await open({ size: 0 });
    expect(parts).toBe(0);
    expect((await ask("blob.upload_complete", { id })).result.object.size).toBe(0);
  });

  it("holds an upload to the app's limits from the start", async () => {
    const files = { maxBytes: PART, types: ["video/*"] };
    const { ask, open, part } = setup({ files });
    expect(
      await ask("blob.upload", { key: "a", size: PART + 1, content_type: "video/mp4" }),
    ).toMatchObject({ error: { kind: "too_large" } });
    expect(
      await ask("blob.upload", { key: "a", size: 1, content_type: "text/plain" }),
    ).toMatchObject({ error: { kind: "constraint_failed" } });
    // Of unknown size: the limit is met on the way.
    const { id } = await open({ content_type: "video/mp4" });
    expect(await part(id, 2, new Uint8Array(1))).toMatchObject({ error: { kind: "too_large" } });
  });

  it("never replaces a file when asked not to, even one written meanwhile", async () => {
    const { ask, open, part } = setup();
    const { id } = await open({ size: 1, if_none_match: "*" });
    await part(id, 1, new Uint8Array(1));
    await ask("blob.put", { key: "film", body: "" });
    expect(await ask("blob.upload_complete", { id })).toMatchObject({
      error: { kind: "precondition_failed" },
    });
    expect(await ask("blob.upload", { key: "film", if_none_match: "*" })).toMatchObject({
      error: { kind: "precondition_failed" },
    });
  });

  it("is only of its resource, and gone once given up", async () => {
    const { ask, open } = setup();
    const { id } = await open();
    expect((await ask("blob.upload_status", { id }, "other")).result.upload).toBeNull();
    expect((await ask("blob.upload_abort", { id }, "other")).result.aborted).toBe(false);
    expect((await ask("blob.upload_abort", { id })).result.aborted).toBe(true);
    expect((await ask("blob.upload_status", { id })).result.upload).toBeNull();
  });

  it("answers 16 MiB at most in one read, and a range of any size of file", async () => {
    const { ask, open, part } = setup();
    const { id } = await open();
    for (const n of [1, 2]) await part(id, n, new Uint8Array(PART));
    await part(id, 3, new Uint8Array(1));
    await ask("blob.upload_complete", { id });
    expect(await ask("blob.get", { key: "film" })).toMatchObject({ error: { kind: "too_large" } });
    expect((await ask("blob.get", { key: "film", range: { offset: 1 } })).ok).toBe(true);
  });

  it("gets bigger parts when the file would need more than 10,000", async () => {
    const { open } = setup();
    const upload = await open({ size: 100 * 1024 ** 3 });
    expect(upload.part_bytes).toBeGreaterThan(PART);
    expect(upload.part_bytes % 1024 ** 2).toBe(0);
    expect(upload.parts).toBeLessThanOrEqual(10_000);
  });
});
