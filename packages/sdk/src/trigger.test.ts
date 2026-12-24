import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, definitionOf, event, on, trigger, type Context } from "./index.ts";
import { testApp } from "./testing.ts";

const definition = app({
  id: "test.billing",
  name: "Billing",
  modules: ["billing"],
  secrets: ["HOOK"],
  permissions: {
    "jobs.background": { level: "sensitive", why: "Tidy up." },
    "webhooks.receive": { level: "sensitive", why: "Know what is paid." },
  },
});
const seen: unknown[] = [];
const weekly = trigger(
  { name: "weekly", on: on.cron("0 8 * * 1", { timezone: "Europe/Paris" }) },
  ({ runId }) => void seen.push(runId),
);
const remind = trigger(
  { name: "remind", on: on.timer({ input: z.object({ deal: z.string() }) }) },
  ({ deal }) => void seen.push(deal),
);
const moved = event({ name: "deal.moved", payload: z.object({ to: z.string() }) });
const onMoved = trigger(
  { name: "on-moved", on: on.event("deal.moved") },
  ({ to }: { to: string }) => void seen.push(to),
);
const paid = trigger(
  { name: "paid", on: on.webhook({ provider: "stripe", secret: "HOOK" }) },
  async ({ id, event: name, data, run }, { kv }: Context) => {
    await run.step("note", () => kv.put("paid", id ?? ""));
    seen.push([name, data.amount]);
  },
);
const move = action(
  {
    name: "billing.move",
    description: "Moves.",
    access: "write",
    emits: ["deal.moved"],
    input: z.object({}),
  },
  (_, { events, timers, clock }) => {
    events.emit("deal.moved", { to: "won" });
    return timers.set(remind, clock.addDays(1), { deal: "d1" }).then(() => {});
  },
);

describe("trigger", () => {
  it("runs on a date, a timer, an event or a webhook", async () => {
    const mounted = testApp({
      app: definition,
      definitions: [weekly, remind, moved, onMoved, paid, move],
    });
    await mounted.runJob(weekly, { runId: "r1" });
    await mounted.runSchedule(remind, { deal: "d1" });
    await mounted.runWebhook(paid, { id: "evt_1", event: "invoice.paid", data: { amount: 3 } });
    expect(seen).toEqual(["r1", "d1", ["invoice.paid", 3]]);
    await mounted.run(move, {});
    await expect.poll(() => seen.at(-1)).toBe("won");
  });

  it("says how a service signs when nothing else does", () => {
    const providerOf = (source: Parameters<typeof on.webhook>[0]) =>
      definitionOf(trigger({ name: "x", on: on.webhook(source) }, () => {}))?.options["provider"];
    expect(providerOf({ secret: "HOOK" })).toBe("standard");
    expect(providerOf({ secret: "HOOK", signature: { header: "x-sign", encoding: "hex" } })).toBe(
      "hmac",
    );
    expect(providerOf({ secret: "HOOK", provider: "github" })).toBe("github");
  });
});
