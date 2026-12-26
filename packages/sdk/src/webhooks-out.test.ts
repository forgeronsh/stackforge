import { expect, it } from "vitest";

import { action, app, event, z } from "./index.ts";
import { status, testApp } from "./testing.ts";

const crm = app({ id: "moreau.crm", name: "CRM", summary: "Deals.", modules: ["deals"] });
const won = event({ name: "deal.won", payload: z.object({ amount: z.number() }), webhook: true });
const noted = event({ name: "deal.noted", payload: z.object({ note: z.string() }) });
const win = action(
  {
    name: "deals.win",
    description: "Win a deal.",
    access: "write",
    input: z.object({ amount: z.number() }),
    emits: ["deal.won", "deal.noted"],
  },
  ({ amount }, { events }) => {
    events.emit("deal.won", { amount });
    events.emit("deal.noted", { note: "for us only" });
  },
);

it("sends an event to the addresses that listen to it, and no other", async () => {
  const hook = "https://hooks.example.com/crm";
  const t = await testApp({
    app: crm,
    definitions: [won, noted, win],
    webhooks: { [hook]: ["deal.won", "deal.noted"], "https://other.example.com/": [] },
    http: { "hooks.example.com": status(204) },
  });
  await t.run(win, { amount: 1200 });
  expect(t.http.calls).toHaveLength(1);
  const [sent] = t.http.calls;
  expect(sent).toMatchObject({ method: "POST", url: hook });
  expect(sent!.json()).toMatchObject({ type: "deal.won", data: { amount: 1200 } });
  expect(sent!.headers.get("webhook-id")).toMatch(/^msg_/);
  expect(sent!.headers.get("webhook-signature")).toMatch(/^v1,/);
});
