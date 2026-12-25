import { ApiError } from "@stackforge/sdk/pages";
import type { Node as Doc } from "@tiptap/pm/model";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Saver, type Saving } from "./saving.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const text = (words: string) => ({ words }) as unknown as Doc;

/** A page kept in memory, that refuses a revision it left behind. */
function page() {
  const store = { revision: 1, saved: [] as unknown[], down: false };
  const states: Saving[] = [];
  const saver = new Saver({
    page: "pg",
    revision: 1,
    onState: (state) => void states.push(state),
    onSaved: () => {},
    latest: async () => store.revision,
    save: async ({ revision, content }) => {
      if (store.down) throw new TypeError("Failed to fetch");
      if (revision !== store.revision) throw new ApiError("CONFLICT", "Someone else", 409);
      store.saved.push(content);
      store.revision += 1;
      return { revision: store.revision };
    },
  });
  return { store, states, saver };
}

test("saves after a pause, once, the last text", async () => {
  const { store, states, saver } = page();
  saver.changed(text("a"));
  saver.changed(text("ab"));
  await vi.advanceTimersByTimeAsync(1100);
  expect(store.saved).toEqual([text("ab")]);
  expect(states.at(-1)).toBe("saved");
  expect(saver.busy).toBe(false);
});

test("does not wait for a pause that never comes", async () => {
  const { store, saver } = page();
  for (let i = 0; i < 24; i += 1) {
    saver.changed(text(String(i)));
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(store.saved.length).toBe(1);
});

test("keeps the words while the network is gone", async () => {
  const { store, states, saver } = page();
  store.down = true;
  saver.changed(text("a"));
  await vi.advanceTimersByTimeAsync(1100);
  expect(states.at(-1)).toBe("offline");
  store.down = false;
  await vi.advanceTimersByTimeAsync(5100);
  expect(store.saved).toEqual([text("a")]);
});

test("someone else saved first: nothing is written over without a choice", async () => {
  const { store, states, saver } = page();
  store.revision = 5;
  saver.changed(text("mine"));
  await vi.advanceTimersByTimeAsync(1100);
  expect(states.at(-1)).toBe("conflict");
  saver.changed(text("mine, longer"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.saved).toEqual([]);
  await saver.keepMine();
  expect(store.saved).toEqual([text("mine, longer")]);
  expect(saver.revision).toBe(6);
});
