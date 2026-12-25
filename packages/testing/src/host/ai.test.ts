import { AiGenerateArgs, AiSettings, AiUsageReport } from "@stackforge/contracts/host-api";
import { AiBook, aiGateway, Failure } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

const KEY = "sk-a-secret-value";
function newBook(anyAddress = true) {
  const keys = new Map<string, string>();
  let calls = 0;
  const book = new AiBook(
    memorySqlite(),
    {
      known: () => [...keys.keys()],
      open: (source) => keys.get(source),
      set: (source, key) => void keys.set(source, key),
      delete: (source) => void keys.delete(source),
    },
    { now: () => "2026-12-31T23:59:00Z", id: () => `ai_${(calls += 1)}`, anyAddress },
  );
  return { book, keys };
}
const source = { id: "claude", api: "anthropic" as const };
const settings = {
  enabled: true,
  sources: [{ ...source, key: KEY }],
  models: [{ name: "smart", source: "claude", model: "claude-opus-5-6" }],
};
const kindOf = async (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => (Failure.is(error) ? error.error.kind : error),
  );
const args = (more = {}) =>
  AiGenerateArgs.parse({
    model: "smart",
    messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
    ...more,
  });

describe("AiBook", () => {
  it("shows that a source has a key, never the key", async () => {
    const { book } = newBook();
    const view = AiSettings.parse(await book.set(settings));
    expect(view.sources[0]?.key_set).toBe(true);
    expect(view.models[0]?.known_price?.input).toBe(4_000_000);
    expect(JSON.stringify(view)).not.toContain(KEY);
  });

  it("keeps a key while its source stays the same, and forgets it otherwise", async () => {
    const { book, keys } = newBook();
    await book.set(settings);
    await book.set({ sources: [{ ...source, europe: true }] });
    expect(keys.get("claude")).toBe(KEY);
    // Whoever changes the address does not get the key sent there.
    await book.set({ sources: [{ ...source, url: "https://elsewhere.example.com/v1" }] });
    expect(keys.size).toBe(0);
    await book.set(settings);
    await book.set({ sources: [], models: [] });
    expect(keys.size).toBe(0);
  });

  it("refuses settings that point nowhere, and private addresses in a shared cloud", async () => {
    const { book } = newBook(false);
    const compatible = (url: string) => ({
      sources: [{ id: "ours", api: "compatible" as const, url }],
    });
    for (const patch of [
      { models: settings.models },
      { sources: [source, source] },
      { sources: [{ id: "ours", api: "compatible" as const }] },
      compatible("http://ai.example.com/v1"),
      compatible("https://10.0.0.1/v1"),
      compatible("https://ai.internal/v1"),
      compatible("https://user:pass@ai.example.com/v1"),
    ])
      expect(await kindOf(book.set(patch))).toBe("precondition_failed");
    expect((await book.set(compatible("https://ai.example.com/v1"))).sources).toHaveLength(1);
    expect(
      (await newBook().book.set(compatible("http://localhost:11434/v1"))).sources,
    ).toHaveLength(1);
  });

  it("holds a budget for calls at the same time, and gives back what was not used", async () => {
    const { book } = newBook();
    await book.set({ ...settings, budgets: { person: { tokens: 250 } } });
    const ask = () =>
      book.reserve({ app: "a", person: "u", model: "smart", input: 50, output: 100 });
    const [one, two] = await Promise.allSettled([ask(), ask()]);
    expect([one.status, two.status]).toEqual(["fulfilled", "rejected"]);
    const refused = (two as PromiseRejectedResult).reason as Failure;
    expect(refused.error).toMatchObject({ kind: "budget_exhausted", retry_after: 60 });
    const { id } = (one as PromiseFulfilledResult<{ id: string }>).value;
    book.settle(id, { input: 10, output: 5, cached: 0, cost: 140 });
    book.settle(id, { input: 10, output: 5, cached: 0, cost: 140 });
    await ask();
    const report = AiUsageReport.parse(book.usage());
    expect(report.month).toBe("2026-12");
    expect(report.by_person).toHaveLength(1);
    expect(report.total).toMatchObject({ calls: 2, input: 60, output: 105 });
    expect(book.usage("2026-11").total.calls).toBe(0);
  });
});

describe("aiGateway", () => {
  const sse = (...lines: string[]) => lines.map((l) => `data: ${l}\n\n`).join("");
  const start = '{"type":"message_start","message":{"usage":{"input_tokens":10}}}';
  const open =
    '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"Hi"}}';

  it("never says the key, whatever the provider says", async () => {
    const { book } = newBook();
    await book.set(settings);
    const ai = aiGateway(book, {
      send: async () => new Response(`{"error":{"message":"bad ${KEY}"}}`, { status: 400 }),
    });
    const { answer } = await ai.generate({ app: "a", person: null, args: args() });
    expect(answer).toMatchObject({ ok: false, error: { kind: "malformed_call" } });
    expect(JSON.stringify(answer)).toContain("bad [key]");
    expect(JSON.stringify(answer)).not.toContain(KEY);
  });

  it("stops the provider when nobody listens any more, and counts what was written", async () => {
    const { book } = newBook();
    await book.set(settings);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new TextEncoder().encode(sse(start, open))),
      cancel: () => void (cancelled = true),
    });
    const stop = new AbortController();
    const ai = aiGateway(book, { send: async () => new Response(body) });
    const { answer, details } = await ai.generate(
      { app: "a", person: null, args: args() },
      { emit: () => stop.abort(), signal: stop.signal },
    );
    expect(answer.ok).toBe(false);
    expect(cancelled).toBe(true);
    expect(details).toMatchObject({ input: 10, output: 1 });
    expect(book.usage().total).toMatchObject({ calls: 1, input: 10, output: 1 });
  });

  it("does not wait longer than the app would", async () => {
    const { book } = newBook();
    await book.set(settings);
    const waits: number[] = [];
    let tries = 0;
    const ai = aiGateway(book, {
      send: async () => {
        tries += 1;
        const after = tries === 1 ? "3" : "60";
        return new Response("", { status: 429, headers: { "retry-after": after } });
      },
      sleep: async (ms) => void waits.push(ms),
    });
    const { answer } = await ai.generate({ app: "a", person: null, args: args() });
    expect(waits).toEqual([3000]);
    expect(answer).toMatchObject({ ok: false, error: { kind: "rate_limited", retry_after: 60 } });
    expect(book.usage().total).toMatchObject({ calls: 1, cost_micros: 0 });
  });
});
