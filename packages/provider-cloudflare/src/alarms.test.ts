import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuditEvent } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** A small app with a timer and a cron: each writes to the kv `main`, a data domain's resource. */
const APP = `
import { action, app, job, schedule, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const notes = app({
  id: "local.notes",
  name: "Notes",
  modules: ["notes"],
  permissions: { "jobs.background": { level: "sensitive", why: "Remind and tidy up." } },
});

export const ping = schedule(
  { name: "ping", input: z.object({ note: z.string() }) },
  async ({ note }, { kv, run }) => kv.put("ping", note + " " + run.runId),
);

export const morning = job(
  { name: "morning", cron: "0 8 * * *", timezone: "Europe/Paris" },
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
`;

const header = (now?: string) => ({
  recording: "host-api/1",
  name: "notes",
  description: "timers and crons of the cloud hosts",
  ...(now === undefined ? {} : { now }),
  app: { id: "local.notes", version: "0.1.0" },
  resources: [
    { kind: "kv", name: "main", data_domain: "notes" },
    { kind: "schedule", name: "ping" },
  ],
  agreements: ["notes"],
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
    text: { APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }) },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

async function open(host: string, now?: string) {
  const opened = await worker.fetch(`/__test/open?host=${host}`, {
    method: "POST",
    body: JSON.stringify(header(now)),
  });
  if (opened.status !== 200) throw new Error(`open: ${opened.status} ${await opened.text()}`);
}

const writes = async (host: string) =>
  ((await (await worker.fetch(`/__test/audit?host=${host}`)).json()) as AuditEvent[]).filter(
    (e) => e.op === "kv.put",
  );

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
      timers: 0,
      crons: 0,
    });
  }, 20_000);

  it("fires a cron at its time in its zone, once", async () => {
    // 06:00 UTC on 17 Dec is 07:00 in Paris: the cron waits for 08:00.
    await open("acme/cron", "2026-12-17T06:00:00Z");
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      timers: 0,
      crons: 0,
    });
    await open("acme/cron", "2026-12-17T07:00:00Z");
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      timers: 0,
      crons: 1,
    });
    expect(await (await worker.fetch("/__test/wake?host=acme/cron")).json()).toEqual({
      timers: 0,
      crons: 0,
    });
    const found = await writes("acme/cron");
    expect(found.map((e) => e.actor)).toEqual([{ kind: "job", id: "morning" }]);
  });
});
