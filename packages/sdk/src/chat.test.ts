import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, message } from "./index.ts";
import { testApp, type TestAppOptions } from "./testing.ts";

const late = message(
  { name: "invoice.late", payload: z.object({ customer: z.string(), days: z.number() }) },
  {
    "in-app": (p) => ({ title: `${p.customer} is late` }),
    chat: (p) => ({
      title: `${p.customer} is late`,
      fields: { Late: `${p.days} days`, Reminders: 2 },
      link: { text: "See the invoice", path: "/invoices/7" },
    }),
  },
);
const quiet = message(
  { name: "invoice.paid", payload: z.object({}) },
  { "in-app": () => ({ title: "Paid" }) },
);

const remind = action(
  {
    name: "invoices.remind",
    description: "Tell the sales.",
    access: "write",
    input: z.object({ customer: z.string(), fails: z.boolean().default(false) }),
  },
  async ({ customer, fails }, { notify }) => {
    await notify({ channel: "sales" }, late, { customer, days: 12 });
    await notify("p_admin", late, { customer, days: 12 });
    if (fails) throw new Error("Stopped.");
    return {};
  },
);
const wrong = action(
  { name: "invoices.wrong", description: "No chat.", access: "write", input: z.object({}) },
  async (_input, { notify }) => {
    await notify({ channel: "sales" }, quiet, {});
    return {};
  },
);

const billing = app({
  id: "moreau.billing",
  name: "Billing",
  modules: ["invoices"],
  permissions: {
    "chat.send": { level: "sensitive", why: "Tell the sales." },
    "notifications.in-app": { level: "standard" },
  },
});
const open = (options: Partial<TestAppOptions> = {}) =>
  testApp({ app: billing, definitions: [late, quiet, remind, wrong], ...options });

describe("a message for a chat channel", () => {
  it("goes to the channel with its chat text, and to a person with the others", async () => {
    const t = open();
    await t.run(remind, { customer: "Roof & sons" });
    expect(t.outbox.chat).toEqual([
      {
        channel: "sales",
        to: "sales",
        message: "invoice.late",
        content: {
          title: "Roof & sons is late",
          text: undefined,
          fields: { Late: "12 days", Reminders: "2" },
          link: { text: "See the invoice", path: "/invoices/7" },
        },
        at: expect.any(String),
      },
    ]);
    expect(t.outbox["in-app"]).toHaveLength(1);
  });

  it("leaves nowhere when the action fails, or without its permission", async () => {
    const t = open();
    await expect(t.run(remind, { customer: "Roof", fails: true })).rejects.toThrow("Stopped.");
    expect(t.outbox.chat).toEqual([]);
    const refused = open({ grants: { except: ["chat.send"] } });
    await refused.run(remind, { customer: "Roof" });
    expect(refused.outbox.chat).toEqual([]);
    expect(refused.outbox["in-app"]).toHaveLength(1);
  });

  it("needs a chat text", async () => {
    await expect(open().run(wrong, {})).rejects.toThrow(/no `chat` text/);
  });
});
