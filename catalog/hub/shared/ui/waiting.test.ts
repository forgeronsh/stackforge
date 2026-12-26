import { describe, expect, it, vi } from "vitest";

import {
  detailOf,
  dueOf,
  loadWaiting,
  sendAnswer,
  sentenceOf,
  type WaitingItem,
} from "./waiting.ts";

const item = (part: Partial<WaitingItem> = {}): WaitingItem => ({
  app: "people",
  appName: "People",
  icon: null,
  run: "r1",
  step: "approve",
  workflow: "timeoff",
  title: "Time off for Léa",
  show: {},
  url: "https://people.acme.example/timeoff/1",
  by: { id: "p2", name: "Léa Faure" },
  at: 0,
  until: null,
  need: 1,
  approved: 0,
  ...part,
});

const now = new Date(2026, 11, 23, 15, 0).getTime() / 1000;

describe("what waits for the person", () => {
  it("reads the list, and knows a server that has none", async () => {
    const some = vi.fn<typeof fetch>(async () => Response.json({ waiting: [item()] }));
    expect(await loadWaiting(some)).toEqual([item()]);
    const none = vi.fn<typeof fetch>(async () => new Response("", { status: 404 }));
    expect(await loadWaiting(none)).toBeNull();
    const down = vi.fn<typeof fetch>(async () => new Response("", { status: 503 }));
    await expect(loadWaiting(down)).rejects.toThrow("did not come");
  });

  it("sends an answer that outlives the page, and says why it is refused", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    await sendAnswer(item(), { approved: false, comment: "Not that week" }, fetcher);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("/_sf/waiting/people");
    expect(init).toMatchObject({
      method: "POST",
      keepalive: true,
      headers: { "x-stackforge-request": "1" },
      body: JSON.stringify({
        run: "r1",
        step: "approve",
        approved: false,
        comment: "Not that week",
      }),
    });
    const refuse = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { message: "Already answered." } }, { status: 409 }),
    );
    await expect(sendAnswer(item(), { approved: true }, refuse)).rejects.toMatchObject({
      message: "Already answered.",
      status: 409,
    });
  });

  it("tells what it is about", () => {
    expect(detailOf(item())).toBe("Asked by Léa Faure");
    expect(detailOf(item({ show: { Days: 5, Left: "11 left" } }))).toBe("5, 11 left");
    expect(detailOf(item({ need: 2, approved: 1 }))).toBe("1 of 2 approved");
    expect(detailOf(item({ by: null }))).toBe("People");
  });

  it("says a deadline in few words", () => {
    expect(dueOf(null, now)).toEqual({ text: "", late: false });
    expect(dueOf(now - 5, now)).toEqual({ text: "Late", late: true });
    expect(dueOf(now + 22 * 60, now)).toEqual({ text: "in 22 min", late: true });
    expect(dueOf(now + 3 * 3600, now)).toEqual({ text: "Today", late: false });
    expect(dueOf(now + 20 * 3600, now)).toEqual({ text: "Tomorrow", late: false });
    expect(dueOf(now + 3 * 86_400, now).text).toBe("Saturday");
    expect(dueOf(now + 20 * 86_400, now).text).toBe("12 Jan");
  });

  it("sums it up under the greeting", () => {
    expect(sentenceOf([], now)).toBe("Nothing waits for you.");
    expect(sentenceOf([item()], now)).toBe("One thing waits for you.");
    expect(sentenceOf([item({ until: now + 3 * 3600 }), item()], now)).toBe(
      "2 things wait for you, the first for today.",
    );
    expect(sentenceOf([item({ until: now + 60 })], now)).toBe(
      "One thing waits for you, due in 1 min.",
    );
  });
});
