import { expect, it } from "vitest";
import { z } from "zod";

import { action, app, message } from "./index.ts";
import { readPush } from "./pages/push.ts";
import { testApp } from "./testing.ts";

const payload = z.object({ invoice: z.string() });
const late = message(
  { name: "payment.late", payload },
  { "in-app": (p) => ({ title: `${p.invoice} is late`, link: "/invoices" }), push: true },
);
const fraud = message(
  { name: "payment.fraud", payload, urgent: true },
  {
    "in-app": (p) => ({ title: `${p.invoice} looks false`, body: "Call the bank." }),
    push: (p) => ({ title: "Look at a payment", tag: p.invoice }),
  },
);
const tell = action(
  {
    name: "invoices.tell",
    description: "Tells the owner of an invoice.",
    input: z.object({ urgent: z.boolean().default(false) }),
    access: "write",
  },
  async ({ urgent }, { notify }) => notify("lea", urgent ? fraud : late, { invoice: "F-204" }),
);
const mounted = (except: string[] = []) =>
  testApp({
    app: app({
      id: "moreau.billing",
      name: "Billing",
      modules: ["invoices"],
      permissions: {
        "notifications.in-app": { level: "standard" },
        "notifications.push": { level: "standard" },
      },
    }),
    definitions: [late, fraud, tell],
    grants: { except },
  });

it("a device shows a notification that stayed unread for a minute", async () => {
  const t = mounted();
  await t.run(tell, {});
  await t.clock.advance("59s");
  expect(t.outbox.push).toEqual([]);
  await t.clock.advance("1s");
  expect(t.outbox.push).toMatchObject([
    {
      to: "lea",
      message: "payment.late",
      content: { title: "F-204 is late", link: "/invoices", urgent: false },
    },
  ]);
  await t.run(tell, {});
  t.notifications.read("lea");
  await t.clock.advance("5m");
  expect(t.outbox.push).toHaveLength(1);
});

it("an urgent one shows at once, with its own words", async () => {
  const t = mounted();
  await t.run(tell, { urgent: true });
  expect(t.outbox.push.map((p) => p.content)).toMatchObject([
    { title: "Look at a payment", tag: "F-204", urgent: true },
  ]);
  expect(t.outbox["in-app"]).toHaveLength(1);
});

it("the person turns them off, and the app needs the permission", async () => {
  const t = mounted();
  t.notifications.push("lea", "off");
  t.notifications.push("lea", "on", fraud);
  await t.run(tell, {});
  await t.run(tell, { urgent: true });
  await t.clock.advance("5m");
  expect(t.outbox.push.map((p) => p.message)).toEqual(["payment.fraud"]);
  const quiet = mounted(["notifications.push"]);
  await quiet.run(tell, { urgent: true });
  expect(quiet.outbox.push).toEqual([]);
  expect(quiet.outbox["in-app"]).toHaveLength(1);
  expect(quiet.audit.some((line) => JSON.stringify(line).includes("message.push"))).toBe(true);
});

it("opens a notification, so it needs one", () => {
  expect(() => message({ name: "a.b", payload }, { push: true })).toThrow("in-app");
});

it("a page knows this browser among those of the person", async () => {
  const id = `dev_${"0".repeat(32)}`;
  const answers = (body: unknown, status = 200) =>
    (async () => Response.json(body, { status })) as unknown as typeof fetch;
  expect(await readPush(id, answers({ devices: [{ id }] }))).toBe("on");
  expect(await readPush(null, answers({ devices: [{ id }] }))).toBe("off");
  expect(await readPush(id, answers({}, 404))).toBe("none");
});
