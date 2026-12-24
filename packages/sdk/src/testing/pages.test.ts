import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, domainError, query } from "../index.ts";
import { testApp } from "../testing.ts";

const desk = app({
  id: "moreau.desk",
  name: "Desk",
  modules: ["tickets"],
  secrets: ["DESK_KEY"],
  personSecrets: { MY_KEY: { label: "Phone key", why: "Call the phone system as you." } },
  realtime: {
    ticket: { access: "read", send: "write", presence: true, authorize: "tickets.mayJoin" },
    news: { access: "admin", presence: false },
  },
});

const mayJoin = query(
  {
    name: "tickets.mayJoin",
    description: "Whether a person may follow a ticket.",
    access: "read",
    input: z.object({ channel: z.string(), key: z.string().nullable() }),
  },
  async ({ key }, { person }) => {
    if (key === "gone") throw domainError("NOT_FOUND", "No such ticket.");
    if (key === "broken") throw new Error("bug");
    return { allow: key !== "secret" || person.id === "alice" };
  },
);

const answer = action(
  {
    name: "tickets.answer",
    description: "Answer a ticket.",
    access: "write",
    input: z.object({ key: z.string(), text: z.string() }),
  },
  async ({ key, text }, { realtime }) => {
    await realtime.publish("ticket", "answered", { text }, { key });
    return {};
  },
);

const keys = query(
  { name: "tickets.keys", description: "Read the keys.", access: "read", input: z.object({}) },
  async (_, { secrets }) => ({
    app: await secrets.get("DESK_KEY"),
    mine: await secrets.get("MY_KEY"),
  }),
);

const mount = () =>
  testApp({ app: desk, definitions: [mayJoin, answer, keys], secrets: { DESK_KEY: "one" } });

describe("app.join", () => {
  it("receives what the app publishes on its own instance of the channel", async () => {
    const t = mount();
    const page = await t.as({ id: "alice", levels: ["read"] }).join("ticket", { key: "t1" });
    await t.run(answer, { key: "t2", text: "no" });
    await t.run(answer, { key: "t1", text: "yes" });
    expect(page.messages).toEqual([{ event: "answered", data: { text: "yes" }, from: null }]);
    page.close();
    await t.run(answer, { key: "t1", text: "late" });
    expect(page.messages).toHaveLength(1);
    expect(t.published).toHaveLength(3);
  });

  it("shows who is present, and lets people talk to each other", async () => {
    const t = mount();
    const alice = await t
      .as({ id: "alice", levels: ["read", "write"] })
      .join("ticket", { key: "t1", presence: { typing: false } });
    const bob = await t.as({ id: "bob", levels: ["read"] }).join("ticket", { key: "t1" });
    await alice.presence({ typing: true });
    expect(bob.members).toEqual([
      { id: "alice", name: null, state: { typing: true } },
      { id: "bob", name: null, state: {} },
    ]);
    await alice.send("wave", { hand: 1 });
    expect(bob.messages).toEqual([
      { event: "wave", data: { hand: 1 }, from: { id: "alice", name: null } },
    ]);
    expect(alice.messages).toEqual([]);
    await expect(bob.send("wave")).rejects.toMatchObject({ code: "FORBIDDEN" });
    bob.close();
    expect(alice.members).toHaveLength(1);
  });

  it("is refused as a real page is", async () => {
    const t = mount();
    const bob = t.as({ id: "bob", levels: ["read"] });
    const codeOf = (channel: string, key?: string) =>
      bob.join(channel, key === undefined ? {} : { key }).then(
        () => "joined",
        (error: { code: string }) => error.code,
      );
    expect(await codeOf("ticket", "secret")).toBe("FORBIDDEN");
    expect(await codeOf("ticket", "gone")).toBe("FORBIDDEN");
    expect(await codeOf("ticket", "broken")).toBe("UNAVAILABLE");
    expect(await codeOf("news")).toBe("FORBIDDEN");
    expect(await codeOf("nothing")).toBe("NOT_FOUND");
    const page = await t.as({ id: "alice", levels: ["read"] }).join("ticket", { key: "secret" });
    expect(page.members.map((m) => m.id)).toEqual(["alice"]);
  });
});

describe("app.secrets", () => {
  it("changes and removes a secret while the app runs", async () => {
    const t = mount();
    const alice = t.as({ id: "alice", levels: ["read"] });
    await expect(alice.run(keys, {})).rejects.toMatchObject({ code: "UNAVAILABLE" });
    t.secrets.set("MY_KEY", "hers", { person: "alice" });
    expect(await alice.run(keys, {})).toEqual({ app: "one", mine: "hers" });
    t.secrets.set("DESK_KEY", "two");
    expect(await alice.run(keys, {})).toEqual({ app: "two", mine: "hers" });
    t.secrets.unset("DESK_KEY");
    await expect(alice.run(keys, {})).rejects.toThrow("DESK_KEY");
    expect(() => t.secrets.set("MY_KEY", "x")).toThrow("declares no secret `MY_KEY`");
  });
});
