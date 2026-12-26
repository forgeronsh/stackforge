import { afterEach, expect, it, vi } from "vitest";

import { flush, heldStore, hold, settled } from "./held.ts";
import { onNotice, type Notice } from "./notices.ts";

const answer = { id: "rq_1", action: "requests.decide", input: { id: "rq_1", approved: true } };
const later = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(async () => {
  flush();
  await later();
  settled();
  vi.unstubAllGlobals();
});

it("hides the request at once and shows it again when the answer is taken back", () => {
  const run = vi.fn<() => Promise<unknown>>(async () => ({}));
  const one = hold([answer], run);
  expect(heldStore.hidden().has("rq_1")).toBe(true);
  one.undo();
  expect(heldStore.hidden().has("rq_1")).toBe(false);
  one.send();
  expect(run).not.toHaveBeenCalled();
});

it("sends once, and stays hidden until the list is read again", async () => {
  const run = vi.fn<() => Promise<unknown>>(async () => ({}));
  const one = hold([answer], run);
  one.send();
  one.send();
  settled();
  expect(heldStore.hidden().has("rq_1")).toBe(true);
  await later();
  expect(run).toHaveBeenCalledTimes(1);
  settled();
  expect(heldStore.hidden().has("rq_1")).toBe(false);
});

it("puts a refused request back and says why", async () => {
  const said: Notice[] = [];
  const stop = onNotice((n) => said.push(n));
  hold([answer], async () => {
    throw new Error("This request no longer waits for you.");
  }).send();
  await later();
  expect(heldStore.hidden().has("rq_1")).toBe(false);
  expect(said).toEqual([{ title: "This request no longer waits for you.", bad: true }]);
  stop();
});

it("sends what is held when the page goes away, with a call that outlives it", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, result: {} }));
  vi.stubGlobal("fetch", fetcher);
  hold([answer], vi.fn());
  flush(true);
  await later();
  expect(fetcher).toHaveBeenCalledWith(
    "/api/requests.decide",
    expect.objectContaining({ keepalive: true, body: JSON.stringify(answer.input) }),
  );
});
