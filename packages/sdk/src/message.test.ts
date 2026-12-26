import { expect, it } from "vitest";
import { z } from "zod";

import { action, app, message } from "./index.ts";
import { testApp } from "./testing.ts";

const payload = z.object({ invoice: z.string() });
const late = message(
  { name: "payment.late", payload },
  {
    "in-app": (p) => ({ title: `${p.invoice} is late` }),
    email: (p) => ({ subject: `${p.invoice} is late`, body: "Have a look." }),
  },
);
const receipt = message(
  { name: "receipt", payload },
  { email: (p) => ({ subject: `Receipt of ${p.invoice}`, body: "Thank you." }) },
);
const remind = action(
  {
    name: "invoices.remind",
    description: "Tells the owner of an invoice.",
    input: z.object({ only: z.boolean().default(false) }),
    access: "write",
  },
  async ({ only }, { notify }) => notify("lea", only ? receipt : late, { invoice: "F-204" }),
);
const mounted = (except: string[] = []) =>
  testApp({
    app: app({
      id: "moreau.billing",
      name: "Billing",
      modules: ["invoices"],
      permissions: {
        "notifications.in-app": { level: "standard" },
        "email.send": { level: "standard" },
      },
    }),
    definitions: [late, receipt, remind],
    grants: { except },
  });

it("a mail leaves five minutes after its notification, if nobody read it", async () => {
  const t = mounted();
  await t.run(remind, {});
  expect(t.outbox["in-app"]).toHaveLength(1);
  await t.clock.advance("4m");
  expect(t.outbox.email).toHaveLength(0);
  await t.clock.advance("1m");
  expect(t.outbox.email.map((m) => m.message)).toEqual(["payment.late"]);
  await t.clock.advance("1h");
  expect(t.outbox.email).toHaveLength(1);
});

it("a notification that was read sends no mail", async () => {
  const t = mounted();
  await t.run(remind, {});
  t.notifications.read("lea");
  await t.clock.advance("10m");
  expect(t.outbox.email).toHaveLength(0);
  // The next one is another message.
  await t.run(remind, {});
  await t.clock.advance("5m");
  expect(t.outbox.email).toHaveLength(1);
});

it("each person chooses, for the app or for one message", async () => {
  const t = mounted();
  t.notifications.mail("lea", "never");
  t.notifications.mail("lea", "now", late);
  await t.run(remind, {});
  expect(t.outbox.email).toHaveLength(1);
  await t.run(remind, { only: true });
  await t.clock.advance("10m");
  expect(t.outbox.email).toHaveLength(1);
});

it("a mail with no notification beside it leaves at once", async () => {
  const t = mounted();
  await t.run(remind, { only: true });
  expect(t.outbox.email).toHaveLength(1);
  const quiet = mounted(["notifications.in-app"]);
  await quiet.run(remind, {});
  expect(quiet.outbox.email).toHaveLength(1);
});
