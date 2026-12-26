import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, message } from "./index.ts";
import { testApp, type TestAppOptions } from "./testing.ts";

const down = message(
  { name: "site.down", payload: z.object({ site: z.string() }), urgent: true },
  {
    "in-app": (p) => ({ title: `${p.site} is down` }),
    sms: (p) => ({ text: `${p.site} is down: call the site manager.` }),
  },
);
const alarm = action(
  {
    name: "sites.alarm",
    description: "Tell the person on duty.",
    access: "write",
    input: z.object({ site: z.string() }),
  },
  async ({ site }, { notify }) => {
    await notify("p_admin", down, { site });
    return {};
  },
);
const text = action(
  {
    name: "sites.text",
    description: "Write to someone.",
    access: "write",
    input: z.object({ to: z.string(), text: z.string() }),
  },
  async ({ to, text: said }, { sms }) => sms.send({ to, text: said, tag: "visit" }),
);
const state = action(
  {
    name: "sites.state",
    description: "What became of it.",
    access: "write",
    input: z.object({ id: z.string() }),
  },
  async ({ id }, { sms }) => {
    const sent = await sms.get(id);
    return { status: sent?.status, reason: sent?.reason };
  },
);

const sites = app({
  id: "moreau.sites",
  name: "Sites",
  modules: ["sites"],
  permissions: {
    "sms.send": { level: "sensitive", why: "Reach the person on duty." },
    "notifications.in-app": { level: "standard" },
  },
});
const open = (options: Partial<TestAppOptions> = {}) =>
  testApp({ app: sites, definitions: [down, alarm, text, state], ...options });

describe("an urgent message", () => {
  it("is texted when its notification stays unread for 15 minutes", async () => {
    const t = open();
    await t.run(alarm, { site: "Lyon" });
    await t.clock.advance("14m");
    expect(t.outbox.sms).toHaveLength(0);
    await t.clock.advance("1m");
    expect(t.outbox.sms).toMatchObject([
      {
        to: "p_admin",
        message: "site.down",
        content: { text: "Lyon is down: call the site manager.", parts: 1 },
      },
    ]);
  });

  it("is not texted to someone who saw it", async () => {
    const t = open();
    await t.run(alarm, { site: "Lyon" });
    t.notifications.read("p_admin");
    await t.clock.advance("20m");
    expect(t.outbox.sms).toHaveLength(0);
  });

  it("alone may have a text", () => {
    const calm = { name: "site.up", payload: z.object({}) };
    expect(() => message(calm, { sms: () => ({ text: "Up" }) })).toThrow("urgent: true");
  });
});

describe("ctx.sms", () => {
  it("writes to a number, and tells what became of it", async () => {
    const t = open();
    const { id } = (await t.run(text, { to: "+33612345678", text: "We come at 9." })) as {
      id: string;
    };
    expect(t.outbox.sms).toMatchObject([{ id, to: "+33612345678", message: "visit" }]);
    expect(await t.run(state, { id })).toEqual({ status: "sent" });
    t.outbox.sms[0]!.fail("Twilio 30003");
    expect(await t.run(state, { id })).toEqual({ status: "failed", reason: "Twilio 30003" });
  });

  it("refuses a number no country reads, and says when a text costs several", async () => {
    const t = open();
    await expect(t.run(text, { to: "0612345678", text: "Hello" })).rejects.toThrow(
      "Invalid text message",
    );
    expect(t.outbox.sms).toHaveLength(0);
    await t.run(text, { to: "+33612345678", text: "✔".repeat(71) });
    expect(t.outbox.sms[0]!.content.parts).toBe(2);
    expect(t.logs.some((l) => l.message.includes("billed as 2"))).toBe(true);
  });
});
