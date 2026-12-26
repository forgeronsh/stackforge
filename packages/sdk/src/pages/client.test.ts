import { afterEach, expect, test, vi } from "vitest";

import { action } from "./client.ts";

afterEach(() => vi.unstubAllGlobals());

test("an action sent while the person leaves the page outlives it", async () => {
  const sent: RequestInit[] = [];
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
    sent.push(init);
    return Promise.resolve(Response.json({ ok: true, result: "done" }));
  });
  expect(await action("notes.save", { id: "1" }, { keepalive: true })).toBe("done");
  await action("notes.save", { id: "1" });
  expect(sent.map((init) => init.keepalive)).toEqual([true, undefined]);
});
