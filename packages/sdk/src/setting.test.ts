import { expect, test } from "vitest";
import { z } from "zod";

import { app } from "./app.ts";
import { query } from "./operations.ts";
import { settingsOf } from "./runtime/settings.ts";
import { flag, setting } from "./setting.ts";
import { testApp } from "./testing.ts";

const above = setting({
  name: "approval.above",
  label: "Approve from",
  scope: "team",
  schema: z.number().min(0).max(1000).default(500),
});
const theme = setting({
  name: "theme",
  label: "Theme",
  scope: "person",
  schema: z.enum(["light", "dark"]).default("light"),
});
const reminders = setting({
  name: "reminders",
  label: "Reminders",
  schema: z
    .object({ first: z.int().default(3), last: z.int().default(10) })
    .refine((v) => v.first < v.last, "The first reminder comes before the last")
    .prefault({}),
});
const erp = setting({ name: "erp.id", label: "Number", schema: z.string(), required: true });
const editor = flag({ name: "editor", description: "The new editor.", until: "2027-03-31" });

const read = query(
  {
    name: "app.read",
    description: "Reads.",
    access: "read",
    input: z.object({}),
    output: z.object({
      above: z.number(),
      theme: z.string(),
      reminders: z.object({ first: z.number(), last: z.number() }),
      editor: z.boolean(),
    }),
  },
  (_, { settings, flags }) => ({
    above: settings.get(above),
    theme: settings.get(theme),
    reminders: settings.get(reminders),
    editor: flags.on(editor),
  }),
);
const number = query(
  { name: "app.number", description: "Reads.", access: "read", input: z.object({}) },
  (_, { settings }) => settings.get(erp),
);
const shop = app({ id: "moreau.shop", name: "Shop", modules: [] });
const definitions = [above, theme, reminders, erp, editor, read, number];
const people = {
  lea: { email: "lea@x.test", teams: ["sales", "finance"] },
  max: { email: "max@x.test", teams: ["finance"] },
  zoe: { email: "zoe@x.test" },
};
const mount = (options = {}) => testApp({ app: shop, definitions, people, ...options });

test("without a value, the code reads its own defaults", async () => {
  expect(await mount().run(read, {})).toEqual({
    above: 500,
    theme: "light",
    reminders: { first: 3, last: 10 },
    editor: false,
  });
});

test("the closest value counts: a person's, then their first team's, then everyone's", async () => {
  const t = mount({ settings: { "approval.above": 100, theme: "dark" } });
  t.settings.set(above, 200, { team: "finance" });
  t.settings.set(above, 300, { team: "sales" });
  t.settings.set(theme, "light", { person: "lea" });
  const seen = async (id: string) => {
    const { above: from, theme: colour } = await t
      .as({ member: id, levels: ["read"] })
      .run(read, {});
    return [from, colour];
  };
  // Lea is in both teams: the one an admin put first counts, nothing adds up.
  expect(await seen("lea")).toEqual([200, "light"]);
  expect(await seen("max")).toEqual([200, "dark"]);
  expect(await seen("zoe")).toEqual([100, "dark"]);
});

/** What the SDK makes of the values a host gives. */
const known = async (values: Parameters<typeof settingsOf>[1], person: string | null = "lea") => {
  const told: string[] = [];
  const of = await settingsOf(
    "moreau.shop",
    values,
    () => true,
    person,
    (name, to, why) => told.push(`${name} ${to} ${why}`),
  );
  return { ...of, told };
};

test("a locked value counts before any other", async () => {
  const values = [
    { name: "approval.above", to: "team:finance", value: 200 },
    { name: "approval.above", to: "everyone", value: 100, locked: true },
  ];
  expect((await known(values)).settings.get(above)).toBe(100);
  // Turning a flag off for good is this: what a team or a person was given counts no more.
  const off = [
    { name: "editor", to: "person:lea", value: true },
    { name: "editor", to: "everyone", value: false, locked: true },
  ];
  expect((await known(off)).flags.on(editor)).toBe(false);
});

test("a value this version refuses is passed over and told once, and the next one counts", async () => {
  const { settings, told } = await known([
    { name: "approval.above", to: "team:finance", value: 5000 },
    { name: "approval.above", to: "everyone", value: 100 },
    { name: "theme", to: "everyone", value: "blue" },
    { name: "reminders", to: "everyone", value: { first: 12 } },
  ]);
  expect([settings.get(above), settings.get(above)]).toEqual([100, 100]);
  expect(settings.get(theme)).toBe("light");
  expect(settings.get(reminders)).toEqual({ first: 3, last: 10 });
  expect(told).toHaveLength(3);
  expect(told[0]).toMatch(/^approval.above team:finance /);
  expect(told[2]).toBe("reminders everyone The first reminder comes before the last");
});

test("a value closer to a person than the scope allows does not count", async () => {
  const values = [{ name: "approval.above", to: "person:lea", value: 1 }];
  expect((await known(values)).settings.get(above)).toBe(500);
});

test("a setting that changed its name finds what was given under the old one", async () => {
  const renamed = setting({
    name: "purchases.above",
    label: "Approve from",
    was: "approval.above",
    schema: z.number().default(500),
  });
  const old = { name: "approval.above", to: "everyone", value: 100 };
  expect((await known([old])).settings.get(renamed)).toBe(100);
  const now = { name: "purchases.above", to: "everyone", value: 40 };
  expect((await known([old, now])).settings.get(renamed)).toBe(40);
});

test("a flag open to a part of the people always gives a person the same answer", async () => {
  const at = async (percent: number, person: string | null) =>
    (await known([{ name: "editor", to: "everyone", value: true, percent }], person)).flags.on(
      editor,
    );
  const everyone = Array.from({ length: 1000 }, (_, i) => `p${i}`);
  const open = async (percent: number) => {
    const on = await Promise.all(everyone.map((p) => at(percent, p)));
    return new Set(everyone.filter((_, i) => on[i]));
  };
  const [few, more] = [await open(20), await open(50)];
  expect(few.size).toBeGreaterThan(150);
  expect(few.size).toBeLessThan(250);
  // Opening it to more people takes it from nobody.
  expect([...few].every((p) => more.has(p))).toBe(true);
  expect(await at(100, "lea")).toBe(true);
  // Nobody to draw: a job is never on by chance.
  expect(await at(99, null)).toBe(false);
});

test("a required setting fails until it has a value", async () => {
  await expect(mount().run(number, {})).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await mount({ settings: { "erp.id": "A1" } }).run(number, {})).toBe("A1");
});

test("a job reads the values of everyone, and a flag turns while the app runs", async () => {
  const t = mount({ flags: { editor: true } });
  expect((await t.run(read, {})).editor).toBe(true);
  t.flags.turn(editor, false);
  expect((await t.machine({ levels: ["read"] }).run(read, {})).editor).toBe(false);
});

test("a declaration that cannot be read is refused at once", () => {
  const schema = z.number();
  expect(() => setting({ name: "a", label: "A", schema })).toThrow(/no default/);
  expect(() => setting({ name: "A b", label: "A", schema: schema.default(1) })).toThrow(/name/);
  expect(() =>
    setting({ name: "a", label: "A", schema: schema.default(1), required: true }),
  ).toThrow(/required/);
  expect(() => mount({ settings: { "approval.above": 5000 } })).toThrow(/1000/);
  expect(() => mount({ flags: { editro: true } })).toThrow(/editro/);
  expect(() => mount().settings.set(above, 1, { person: "lea" })).toThrow(/scope/);
});

test("reading one that is not mounted is told", async () => {
  const t = testApp({ app: shop, definitions: [above, read] });
  await expect(t.run(read, {})).rejects.toThrow(/theme/);
});
