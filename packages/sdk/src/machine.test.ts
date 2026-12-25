import { expect, test } from "vitest";

import { action, app, query, table, z } from "./index.ts";
import { testApp } from "./testing.ts";

const Note = z.object({ id: z.string(), title: z.string() });
const notes = table("notes", { row: Note });
const payrolls = table("payrolls", { row: Note }, { read: ({ person }) => person.has("admin") });
const input = z.object({});
const options = { description: "A test.", input } as const;

const who = query({ ...options, name: "note.who", access: "read" }, (_, { caller }) => [
  caller.kind,
  caller.id,
  caller.has("read"),
]);
const mine = query({ ...options, name: "note.mine", access: "read" }, (_, { person }) => person.id);
const add = action({ ...options, name: "note.add", access: "write" }, (_, { notes, ids }) =>
  notes.insert({ id: ids.next("n"), title: "From a machine" }),
);
const own = query({ ...options, name: "note.own", access: "read" }, (_, { caller, notes }) =>
  notes.count({ createdBy: caller.id }),
);
const peek = query({ ...options, name: "note.peek", access: "read" }, (_, { payrolls }) =>
  payrolls.list(),
);
const nightly = query(
  { ...options, name: "note.nightly", access: "read", asApp: "The export reads every row." },
  (_, { asApp }) => asApp.payrolls.list(),
);

const start = () =>
  testApp({
    app: app({ id: "local.notes", name: "Notes", modules: ["note"] }),
    definitions: [notes, payrolls, who, mine, add, own, peek, nightly],
  });

test("a machine calls in its own name, with the levels it was given", async () => {
  const robot = (await start()).machine({ levels: ["read"] });
  expect(await robot.run(who, {})).toEqual(["machine", expect.stringMatching(/^mch_/), true]);
  await expect(robot.run(add, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("what a machine writes says so", async () => {
  const robot = (await start()).machine({ levels: ["read", "write"] });
  await robot.run(add, {});
  expect(await robot.run(own, {})).toBe(1);
});

test("a machine is never a person: code and rights made for one refuse it", async () => {
  const robot = (await start()).machine({ levels: ["read"] });
  await expect(robot.run(mine, {})).rejects.toThrow("a machine is calling");
  await expect(robot.run(peek, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await robot.run(nightly, {})).toEqual([]);
});
