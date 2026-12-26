import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuditEvent } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** A small app with a timer, a cron and a queued handler: each writes to the kv `main`, a data domain's resource. */
const APP = `
import { action, app, event, on, trigger, workflow, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const notes = app({
  id: "local.notes",
  name: "Notes",
  modules: ["notes"],
  permissions: {
    "jobs.background": { level: "sensitive", why: "Remind and tidy up." },
    "email.send": { level: "sensitive", why: "Say who left." },
  },
});

export const ping = trigger(
  { name: "ping", on: on.timer({ input: z.object({ note: z.string() }) }) },
  async ({ note }, { kv, run }) => kv.put("ping", note + " " + run.runId),
);

export const morning = trigger(
  { name: "morning", on: on.cron("0 8 * * *", { timezone: "Europe/Paris" }) },
  async ({ runId }, { kv }) => kv.put("morning", runId),
);

export const plan = action(
  {
    name: "notes.plan",
    description: "Ping in a second.",
    access: "write",
    input: z.object({ note: z.string() }),
    output: z.object({ id: z.string(), replaced: z.boolean() }),
  },
  ({ note }, { timers, clock }) => timers.set(ping, new Date(clock.now().getTime() + 1000), { note }),
);

export const shouted = event({
  name: "note.shouted",
  payload: z.object({ note: z.string(), at: z.date() }),
});

export const shout = action(
  {
    name: "notes.shout",
    description: "Tell the other modules.",
    access: "write",
    emits: ["note.shouted"],
    input: z.object({ note: z.string() }),
  },
  ({ note }, { events, clock }) => events.emit("note.shouted", { note, at: clock.now() }),
);

/** Fails the first time for a note "again", and every time for "never". */
export const echo = trigger(
  { name: "echo", on: on.event("note.shouted", { mode: "queue" }) },
  async ({ note, at }, { kv, person }) => {
    const tries = Number((await kv.get("tries")) ?? 0) + 1;
    await kv.put("tries", String(tries));
    if (note === "slow" && tries === 1) await new Promise((done) => setTimeout(done, 60_000));
    if (note === "never" || (note === "again" && tries === 1)) throw new Error("not now");
    await kv.put("echo", [note, at instanceof Date, person.kind].join(" "));
  },
);

export const trip = workflow(
  { name: "trip", input: z.object({ note: z.string() }), waitsFor: ["note.shouted"] },
  async ({ note }, { step }) => {
    await step.run("leave", async ({ kv, email }) => {
      await kv.put("trip", "left");
      await email.send({ to: "ada@moreau.fr", subject: "Left", text: note });
    });
    await step.sleep("rest", "1s");
    const heard = await step.waitFor("heard", { event: shouted, match: { note }, within: "1d" });
    await step.run("arrive", ({ kv }) => kv.put("trip", "heard " + (heard?.note ?? "nothing")));
  },
);

export const leave = workflow(
  { name: "leave", input: z.object({ who: z.string() }) },
  async ({ who }, { step }) => {
    const answer = await step.approval("chief", { to: { person: who }, title: "A week off", self: true });
    await step.run("note", ({ kv }) => kv.put("leave", answer.status));
  },
);
export const rest = action(
  { name: "notes.rest", description: "Asks for a week off.", access: "write", input: z.object({}) },
  (_, { workflows, person }) => workflows.start(leave, { who: person.id }),
);
export const allow = action(
  { name: "notes.allow", description: "Says yes.", access: "write", input: z.object({}) },
  async (_, { approvals }) => {
    const [asked] = await approvals.list();
    return asked === undefined ? null : approvals.answer(asked, { approved: true });
  },
);

export const travel = action(
  { name: "notes.travel", description: "Starts a trip.", access: "write", input: z.object({ note: z.string() }) },
  ({ note }, { workflows }) => workflows.start(trip, { note }),
);
`;

/** An update: a wait of `trip` has another name; the last step of `leave` does something else. */
const NEXT = APP.replace('step.waitFor("heard"', 'step.waitFor("listened"').replace(
  'kv.put("leave", answer.status)',
  'kv.delete("leave")',
);

const header = (now?: string) => ({
  recording: "host-api/1",
  name: "notes",
  description: "timers and crons of the cloud hosts",
  ...(now === undefined ? {} : { now }),
  app: { id: "local.notes", version: "0.1.0" },
  resources: [
    { kind: "database", name: "main" },
    { kind: "kv", name: "main", data_domain: "notes" },
    { kind: "schedule", name: "ping" },
    { kind: "queue", name: "main" },
    { kind: "job", name: "trip" },
    { kind: "job", name: "leave" },
  ],
  agreements: ["notes"],
  grants: ["jobs.background", "email.send"],
  people: { per_01JF0000000000000000000ADA: { email: "ada@moreau.fr", teams: [] } },
  crons: [{ name: "morning", cron: "0 8 * * *", timezone: "Europe/Paris" }],
});

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
      APP_NEXT: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": NEXT }),
    },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

async function open(host: string, now?: string, digest?: string) {
  const opened = await worker.fetch(`/__test/open?host=${host}`, {
    method: "POST",
    body: JSON.stringify({ ...header(now), digest }),
  });
  if (opened.status !== 200) throw new Error(`open: ${opened.status} ${await opened.text()}`);
}

const writes = async (host: string) =>
  ((await (await worker.fetch(`/__test/audit?host=${host}`)).json()) as AuditEvent[]).filter(
    (e) => e.op === "kv.put",
  );

const shout = async (host: string, note: string) =>
  expect(
    (
      await worker.fetch(`/api/notes.shout?host=${host}`, {
        method: "POST",
        body: JSON.stringify({ note }),
      })
    ).status,
  ).toBe(200);
const wake = async (host: string) =>
  ((await (await worker.fetch(`/__test/wake?host=${host}`)).json()) as { runs: number }).runs;
const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 17, 9, 0, seconds)).toISOString().replace(".000Z", "Z");

describe("queued handlers, in workerd", () => {
  it("run by the alarm once the action succeeded, for the job, with the person who acted", async () => {
    await open("acme/queue");
    await shout("acme/queue", "hey");
    await expect.poll(async () => (await writes("acme/queue")).length, { timeout: 5000 }).toBe(2);
    const [, echo] = await writes("acme/queue");
    expect(echo?.actor).toEqual({ kind: "job", id: "echo" });
    expect(await wake("acme/queue")).toBe(0);
  });

  it("run again after a failure, later each time, and no more once done", async () => {
    await open("acme/again", at(0));
    await shout("acme/again", "again");
    expect(await wake("acme/again")).toBe(1);
    expect(await writes("acme/again")).toHaveLength(1);
    expect(await wake("acme/again")).toBe(0);
    await open("acme/again", at(9));
    expect(await wake("acme/again")).toBe(0);
    await open("acme/again", at(10));
    expect(await wake("acme/again")).toBe(1);
    // Its count, then its echo.
    expect(await writes("acme/again")).toHaveLength(3);
    await open("acme/again", at(3600));
    expect(await wake("acme/again")).toBe(0);
  });

  it("are given up after 9 tries, over a day", async () => {
    await open("acme/never", at(0));
    await shout("acme/never", "never");
    for (let days = 0; days <= 11; days += 1) {
      await open("acme/never", at(86_400 * days));
      await wake("acme/never");
    }
    // The cron of the app ran every day meanwhile.
    const tries = (await writes("acme/never")).filter((e) => e.actor.id === "echo");
    expect(tries).toHaveLength(9);
  });

  it("run beside a slow one, and start again when their host stops", async () => {
    await open("acme/stops");
    await shout("acme/stops", "slow");
    const steps = async () => (await writes("acme/stops")).map((e) => e.op).length;
    // The slow one counted its try, and works.
    await expect.poll(steps, { timeout: 5000 }).toBe(1);
    await shout("acme/stops", "hey");
    await expect.poll(steps, { timeout: 5000 }).toBe(3);
    await worker.fetch("/__test/stop?host=acme/stops");
    // The next ring, 10 seconds later, finds that nothing holds the slow one any more.
    await expect.poll(steps, { timeout: 20_000, interval: 250 }).toBe(5);
  }, 30_000);
});

describe("workflows, in workerd", () => {
  it("rest, wait for an event and go on, each step once, though their host stops", async () => {
    await open("acme/trip");
    const travel = await worker.fetch("/api/notes.travel?host=acme/trip", {
      method: "POST",
      body: JSON.stringify({ note: "home" }),
    });
    expect(await travel.json()).toMatchObject({ ok: true });
    const steps = async () =>
      (await writes("acme/trip")).filter((e) => e.actor.id === "trip").length;
    await expect.poll(steps).toBe(1);
    // The mail of a step is work of its own, kept with the step.
    const mails = async () =>
      ((await (await worker.fetch("/__test/audit?host=acme/trip")).json()) as AuditEvent[])
        .filter((e) => e.op === "email.send")
        .map((e) => [e.actor.id, e.decision]);
    await expect.poll(mails).toEqual([["_sf.send", "allow"]]);
    await worker.fetch("/__test/stop?host=acme/trip");
    // Longer than its rest: it waits for the event now, and another one is not for it.
    await new Promise((done) => setTimeout(done, 1500));
    await shout("acme/trip", "away");
    await new Promise((done) => setTimeout(done, 300));
    expect(await steps()).toBe(1);
    await shout("acme/trip", "home");
    await expect.poll(steps, { timeout: 5000 }).toBe(2);
    await new Promise((done) => setTimeout(done, 300));
    expect(await steps()).toBe(2);
  }, 20_000);
});

describe("approvals, in workerd", () => {
  it("wake the workflow at the answer of the person asked", async () => {
    await open("acme/leave");
    const post = async (name: string) =>
      (
        await worker.fetch(`/api/${name}?host=acme/leave`, { method: "POST", body: "{}" })
      ).json() as Promise<{ ok: boolean; result?: unknown }>;
    expect(await post("notes.rest")).toMatchObject({ ok: true });
    await expect
      .poll(async () => (await post("notes.allow")).result, { timeout: 5000 })
      .toEqual({ status: "approved", missing: 0 });
    await expect
      .poll(async () => (await writes("acme/leave")).map((e) => e.actor.id), { timeout: 5000 })
      .toEqual(["leave"]);
  }, 20_000);
});

describe("workflows at rest while their app is updated, in workerd", () => {
  it("go on with the new code when it takes the same path, else with the one they had", async () => {
    const host = "acme/update";
    await open(host, undefined, "one");
    const post = async (name: string, body: unknown = {}) =>
      (
        await worker.fetch(`/api/${name}?host=${host}`, {
          method: "POST",
          body: JSON.stringify(body),
        })
      ).json() as Promise<{ ok: boolean; result?: unknown }>;
    expect(await post("notes.travel", { note: "home" })).toMatchObject({ ok: true });
    expect(await post("notes.rest")).toMatchObject({ ok: true });
    const kept = async () =>
      ((await (await worker.fetch(`/__test/audit?host=${host}`)).json()) as AuditEvent[])
        .filter((e) => e.op.startsWith("kv."))
        .map((e) => `${e.actor.id} ${e.op}`);
    await expect.poll(kept).toEqual(["trip kv.put"]);
    // Past the rest of the trip: both wait, one for an event, one for an answer.
    await new Promise((done) => setTimeout(done, 1500));
    await open(host, undefined, "next");
    await expect
      .poll(async () => (await post("notes.allow")).result, { timeout: 5000 })
      .toEqual({ status: "approved", missing: 0 });
    await expect.poll(kept, { timeout: 5000 }).toEqual(["trip kv.put", "leave kv.delete"]);
    // The new code waits for `listened`: the event would be asked for again, and never come.
    await shout(host, "home");
    await expect
      .poll(async () => (await kept()).slice(2), { timeout: 5000 })
      .toContain("trip kv.put");
  }, 30_000);
});

describe("timers and crons of the App Host, in workerd", () => {
  it("hands a timer to the app when its alarm rings, with a ticket of the job", async () => {
    await open("acme/timer");
    const planned = await worker.fetch("/api/notes.plan?host=acme/timer", {
      method: "POST",
      body: JSON.stringify({ note: "hi" }),
    });
    const body = (await planned.json()) as { ok: boolean; result: { id: string } };
    expect(body.ok).toBe(true);
    let found: AuditEvent[] = [];
    for (let i = 0; i < 50 && found.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      found = await writes("acme/timer");
    }
    expect(found).toHaveLength(1);
    expect(found[0]?.actor).toEqual({ kind: "job", id: "ping" });
    // Handed over once: nothing is due any more.
    expect(await (await worker.fetch("/__test/wake?host=acme/timer")).json()).toEqual({
      messages: 0,
      timers: 0,
      runs: 0,
    });
  }, 20_000);

  it("fires a cron at its time in its zone, once", async () => {
    // 06:00 UTC on 17 Dec is 07:00 in Paris: the cron waits for 08:00.
    await open("acme/cron", "2026-12-17T06:00:00Z");
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      messages: 0,
      timers: 0,
      runs: 0,
    });
    await open("acme/cron", "2026-12-17T07:00:00Z");
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      messages: 0,
      timers: 0,
      runs: 1,
    });
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      messages: 0,
      timers: 0,
      runs: 0,
    });
    const found = await writes("acme/cron");
    expect(found.map((e) => e.actor)).toEqual([{ kind: "job", id: "morning" }]);
  });
});
