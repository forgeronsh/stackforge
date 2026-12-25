import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, event, on, table, trigger, workflow } from "../index.ts";
import { testApp } from "../testing.ts";

const desk = app({
  id: "moreau.desk",
  name: "Desk",
  modules: ["notes"],
  permissions: {
    "email.send": { level: "sensitive", why: "Send the reminders." },
    "jobs.background": { level: "sensitive", why: "Send the digest." },
  },
});

const lines = table("lines", { row: z.object({ id: z.string(), text: z.string() }) });
const saved = event({ name: "notes.saved", payload: z.object({ text: z.string() }) });

const remind = trigger(
  { name: "remind", on: on.timer({ input: z.object({ to: z.string() }) }) },
  async ({ to }, { email }) => {
    await email.send({ to, subject: "Reminder", text: "Now." });
  },
);

const digest = trigger(
  { name: "digest", on: on.cron("0 8 * * *", { timezone: "Europe/Paris" }) },
  async (run, ctx) => {
    await run.step("write", () => ctx.lines.insert({ id: run.runId, text: "digest" }));
    await run.step("send", () =>
      ctx.email.send({ to: "all@acme.test", subject: "Digest", text: "Today." }),
    );
  },
);

const copy = trigger(
  { name: "copy", on: on.event("notes.saved", { mode: "queue" }) },
  async ({ text }, ctx) => {
    await ctx.kv.get("any");
    await ctx.lines.insert({ id: `copy_${text}`, text });
  },
);

const save = action(
  {
    name: "notes.save",
    description: "Save a note, and remind someone.",
    access: "write",
    input: z.object({ text: z.string(), at: z.date().optional() }),
    emits: ["notes.saved"],
  },
  async ({ text, at }, { events, kv, timers }) => {
    events.emit("notes.saved", { text });
    await kv.put("draft", text, { ttlSeconds: 60 });
    if (at !== undefined) await timers.set(remind, at, { to: "ada@acme.test" }, { key: "one" });
    return {};
  },
);

const mount = () =>
  testApp({
    app: desk,
    definitions: [lines, saved, remind, digest, copy, save],
    now: "2027-01-01T09:00:00Z",
  });

describe("app.clock", () => {
  it("fires timers and crons in order, each at its own time", async () => {
    const t = mount();
    await t.run(save, { text: "a", at: new Date("2027-01-02T10:00:00Z") });
    await t.clock.advance("24 hours");
    expect(t.outbox.email.map((m) => m.at)).toEqual(["2027-01-02T07:00:00.000Z"]);
    await t.clock.advance("1d");
    expect(t.outbox.email.map(({ to, at }) => [to, at])).toEqual([
      ["all@acme.test", "2027-01-02T07:00:00.000Z"],
      ["ada@acme.test", "2027-01-02T10:00:00.000Z"],
      ["all@acme.test", "2027-01-03T07:00:00.000Z"],
    ]);
    expect(t.clock.now()).toEqual(new Date("2027-01-03T09:00:00Z"));
  });

  it("moves the time of the host too, and jumps over the crons", async () => {
    const t = mount();
    await t.run(save, { text: "a" });
    const draft = async () => {
      const reply = await t.host.call({
        op: "kv.get",
        resource: "main",
        args: { key: "draft" },
      });
      return (reply as { result: { value: unknown } }).result.value;
    };
    expect(await draft()).not.toBeNull();
    t.clock.jump("3 days");
    expect(await draft()).toBeNull();
    await t.clock.advance("1 hour");
    expect(t.outbox.email).toEqual([]);
    expect(() => t.clock.jump("soon")).toThrow("Not a length of time: `soon`");
  });

  it("empties the trash each night", async () => {
    const drafts = table("drafts", { row: z.object({ id: z.string() }), trash: { days: 2 } });
    const drop = action(
      { name: "drafts.drop", description: "Drop.", access: "write", input: z.object({}) },
      async (_, ctx) => {
        await ctx.drafts.delete("one");
        return {};
      },
    );
    const t = testApp({ app: desk, definitions: [drafts, drop] });
    await t.seed(drafts, { id: "one" });
    await t.run(drop, {});
    const emptied = () => t.logs.filter((l) => l.message.startsWith("Emptied the trash"));
    await t.clock.advance("2 days");
    expect(emptied()).toHaveLength(0);
    await t.clock.advance("1 day");
    expect(emptied()).toHaveLength(1);
  });

  it("tries a handler again later, and gives up in the end", async () => {
    const t = mount();
    t.fail("kv.get", { times: 2 });
    await t.run(save, { text: "a" });
    expect(await t.rows(lines)).toEqual([]);
    expect(t.logs.at(-1)).toMatchObject({
      message: "The run of `copy` failed.",
      fields: { tries: 1, again: "2027-01-01T09:00:10.000Z" },
    });
    await t.clock.advance("10s");
    expect(await t.rows(lines)).toEqual([]);
    await t.clock.advance("30s");
    expect(await t.rows(lines)).toHaveLength(1);

    t.fail("kv.get");
    await t.run(save, { text: "b" });
    t.clock.jump("1 hour");
    for (let i = 0; i < 10; i += 1) await t.clock.advance("16 hours");
    expect(t.logs.at(-1)).toMatchObject({ fields: { tries: 9, again: null } });
  });
});

it("refuses a trigger whose name the manifest cannot hold", () => {
  const dotted = () =>
    trigger({ name: "notes.remind", on: on.timer({ input: z.object({}) }) }, () => undefined);
  expect(dotted).toThrow("The schedule `notes.remind` needs another name");
});

describe("app.crash", () => {
  it("stops a job after a step: the host runs it again from there", async () => {
    const t = mount();
    t.crash(digest, { afterStep: "write" });
    await t.clock.advance("1 day");
    expect(await t.rows(lines)).toHaveLength(1);
    expect(t.outbox.email).toHaveLength(1);

    t.crash(digest, { afterStep: "send" });
    await t.runJob(digest);
    expect(await t.rows(lines)).toHaveLength(2);
    expect(t.outbox.email).toHaveLength(2);
  });

  it("stops a handler as it starts", async () => {
    const t = mount();
    t.crash(copy);
    await t.run(save, { text: "a" });
    expect(await t.rows(lines)).toHaveLength(1);
    expect(t.logs).toEqual([]);
  });
});

describe("a workflow in a test", () => {
  const follow = workflow(
    { name: "follow", input: z.object({ to: z.string() }), waitsFor: ["notes.saved"] },
    async ({ to }, { step }) => {
      const mail = (subject: string) =>
        step.run(subject, ({ email }) => email.send({ to, subject, text: "." }));
      await mail("welcome");
      await step.sleep("pause", "3d");
      const answer = await step.waitFor("answer", { event: saved, within: "7d" });
      await mail(answer === null ? "silence" : answer.text);
    },
  );
  const begin = action(
    { name: "notes.begin", description: "Follow.", access: "write", input: z.object({}) },
    async (_, { workflows }) => {
      await workflows.start(follow, { to: "ada@acme.test" });
      return {};
    },
  );
  const open = async () => {
    const t = testApp({ app: desk, definitions: [lines, saved, copy, save, follow, begin] });
    const subjects = () => t.outbox.email.map((m) => (m.content as { subject: string }).subject);
    return { t, subjects };
  };

  it("sleeps and waits with the clock, and survives a stop", async () => {
    const { t, subjects } = await open();
    t.crash(follow, { afterStep: "welcome" });
    await t.run(begin, {});
    expect(subjects()).toEqual(["welcome"]);
    await t.clock.advance("4 days");
    await t.run(save, { text: "thanks" });
    expect(subjects()).toEqual(["welcome", "thanks"]);

    await t.run(begin, {});
    await t.clock.advance("9 days");
    expect(subjects()).toHaveLength(3);
    await t.clock.advance("1 day");
    expect(subjects().at(-1)).toBe("silence");
  });
});
