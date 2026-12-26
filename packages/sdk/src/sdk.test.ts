import { describe, expect, it } from "vitest";

import * as crmModule from "./fixtures/crm.ts";
import {
  crm,
  deals,
  listDeals,
  moveCount,
  moveDeal,
  openDeal,
  planFollowUp,
  readSecret,
  readOwnKey,
  remindStale,
  sneakyQuery,
  steps,
} from "./fixtures/crm.ts";
import { DEFINITION, definitionOf, migrationSql, tableSql } from "./index.ts";
import { testApp } from "./testing.ts";

const mount = (options: Partial<Parameters<typeof testApp>[0]> = {}) =>
  testApp({ app: crm, definitions: [crmModule], secrets: { INSEE_API_KEY: "k-123" }, ...options });

describe("definitions carry what the build worker reads", () => {
  it("marks each declaration with the shared symbol", () => {
    expect(DEFINITION).toBe(Symbol.for("stackforge.definition"));
    const info = definitionOf(moveDeal)!;
    expect(info.kind).toBe("action");
    expect(info.name).toBe("deals.move");
    expect(info.module).toBe("deals");
    expect(info.options).toMatchObject({ access: "write", emits: ["deal.moved"] });
    expect(Object.keys(info.schemas).sort()).toEqual(["input", "output"]);
    expect("input" in info.options).toBe(false);
    expect(definitionOf(crm)).toMatchObject({ kind: "app", name: "moreau.crm" });
    expect(definitionOf(crmModule.Deal)).toMatchObject({ kind: "entity", name: "Deal" });
    expect(definitionOf(crmModule.dealStale)?.options).toMatchObject({
      channels: ["email", "in-app"],
    });
    expect(definitionOf({})).toBeUndefined();
  });

  it("keeps the definition out of JSON", () => {
    expect(JSON.stringify(crm)).not.toContain("definition");
  });

  it("value objects stay Zod schemas with their functions", () => {
    expect(crmModule.DealStage.isClosed("won")).toBe(true);
    expect(crmModule.DealStage.optional().parse(undefined)).toBeUndefined();
    const amount = crmModule.Amount.create({ cents: 120, currency: "EUR" });
    expect(Object.isFrozen(amount)).toBe(true);
    expect(() => crmModule.Amount.create({ cents: -1, currency: "EUR" })).toThrow(/>=0|too_small/);
  });

  it("writes the SQL of a table from its row", () => {
    expect(tableSql(deals)).toEqual([
      [
        'CREATE TABLE "deals" (',
        '  "id" TEXT PRIMARY KEY NOT NULL,',
        '  "ownerId" TEXT NOT NULL,',
        '  "title" TEXT NOT NULL,',
        '  "amount" TEXT NOT NULL,',
        '  "stage" TEXT NOT NULL,',
        '  "closedAt" TEXT,',
        '  "archived" INTEGER NOT NULL,',
        '  "createdAt" TEXT NOT NULL,',
        '  "updatedAt" TEXT NOT NULL,',
        '  "createdBy" TEXT',
        ")",
      ].join("\n"),
      'CREATE INDEX "deals_stage" ON "deals" ("stage")',
    ]);
    expect(migrationSql([deals]).endsWith(";\n")).toBe(true);
  });
});

describe("actions and queries on the in-memory host", () => {
  it("runs an action, sends its writes and reads them back with Kysely", async () => {
    const app = mount();
    const opened = await app.run(openDeal, { title: "Moreau roofing", cents: 120_000 });
    expect(opened).toMatchObject({ id: "dl_0001", ownerId: "p_test", stage: "lead" });
    const listed = await app.run(listDeals, {});
    expect(listed).toHaveLength(1);
    expect(listed[0]!.amount).toEqual({ cents: 120_000, currency: "EUR" });
    expect(listed[0]!.archived).toBe(false);
    expect(listed[0]!.closedAt).toBeNull();
  });

  it("gives a won deal its close date, emits the event and runs the sync handler", async () => {
    const app = mount();
    app.clock.set("2027-01-10T10:00:00Z");
    const before = moveCount.total;
    const deal = await app.seed(deals, { stage: "proposal" });
    const moved = await app.run(moveDeal, { dealId: deal.id, to: "won" });
    expect(moved.closedAt).toEqual(new Date("2027-01-10T10:00:00Z"));
    expect(app.events.emitted("deal.moved")).toEqual([{ dealId: deal.id, to: "won" }]);
    expect(moveCount.total).toBe(before + 1);
    const [row] = await app.rows(deals);
    expect(row).toMatchObject({ stage: "won", closedAt: new Date("2027-01-10T10:00:00Z") });
  });

  it("refuses a domain rule with its code", async () => {
    const app = mount();
    const deal = await app.seed(deals, { stage: "won" });
    await expect(app.run(moveDeal, { dealId: deal.id, to: "lead" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("applies the policy: a salesperson cannot move someone else's deal", async () => {
    const app = mount();
    const deal = await app.seed(deals, { ownerId: "p_other", stage: "proposal" });
    await expect(
      app.as({ profile: "sales" }).run(moveDeal, { dealId: deal.id, to: "won" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      app.as({ profile: "manager" }).run(moveDeal, { dealId: deal.id, to: "won" }),
    ).resolves.toMatchObject({
      stage: "won",
    });
  });

  it("checks the access level before anything runs", async () => {
    const app = mount();
    await expect(
      app.as({ levels: ["read"] }).run(openDeal, { title: "x", cents: 1 }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses an invalid input with where it failed", async () => {
    const app = mount();
    await expect(app.run(moveDeal, { dealId: "d", to: "nowhere" as never })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      details: { issues: [{ path: ["to"] }] },
    });
  });

  it("sends nothing when the action fails after writing", async () => {
    const app = mount();
    const deal = await app.seed(deals, { stage: "won" });
    // The move fails on the domain rule; the seed alone is in the database.
    await expect(app.run(moveDeal, { dealId: deal.id, to: "lead" })).rejects.toThrow(
      "A closed deal cannot move.",
    );
    expect(await app.rows(deals)).toHaveLength(1);
  });

  it("does not let a query write", async () => {
    const app = mount();
    await expect(app.run(sneakyQuery, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("names what is missing from the context", async () => {
    const { action, z } = await import("./index.ts");
    const broken = action(
      {
        name: "deals.broken",
        description: "Reads a name nobody gives.",
        access: "read",
        input: z.object({}),
      },
      async (_i, { pricing }) => pricing,
    );
    const app = testApp({ app: crm, definitions: [crmModule, broken] });
    await expect(app.run(broken, {})).rejects.toThrow(/`pricing` is not in the context/);
    app.override({ pricing: { rate: 2 } });
    await expect(app.run(broken, {})).resolves.toEqual({ rate: 2 });
  });
});

describe("mail through the host (email.send)", () => {
  const mailing = async () => {
    const { action, query, z } = await import("./index.ts");
    const quote = action(
      {
        name: "deals.sendQuote",
        description: "Mails a quote, then fails when asked to.",
        access: "write",
        input: z.object({ to: z.string(), fail: z.boolean().default(false) }),
      },
      async ({ to, fail }, { email, notify }) => {
        await email.send({
          to,
          cc: { person: "p_boss" },
          subject: "Your quote",
          html: "<p>Here it is.</p>",
          attachments: [{ filename: "quote.txt", content: "120 EUR", contentType: "text/plain" }],
          tag: "quote",
        });
        await notify("p_owner", crmModule.dealStale, { title: "Roof" });
        if (fail) throw new Error("The quote could not be saved.");
        return { sent: true };
      },
    );
    const peek = query(
      {
        name: "deals.peekMail",
        description: "Tries to mail from a query.",
        access: "read",
        input: z.object({}),
      },
      async (_i, { email }) => email.send({ to: "a@exemple.fr", subject: "s", text: "t" }),
    );
    return { quote, peek };
  };

  it("an action's mail is in the testApp outbox once the action succeeded", async () => {
    const { quote, peek } = await mailing();
    const app = testApp({
      app: crm,
      definitions: [crmModule, { quote, peek }],
      people: { p_boss: { email: "boss@moreau.fr", name: "Boss" } },
    });
    await app.run(quote, { to: "client@exemple.fr" });
    await app.clock.advance("5m");
    expect(app.outbox.email.map((m) => [m.to, m.message])).toEqual([
      ["client@exemple.fr", "quote"],
      ["p_owner@people.test", "deal-stale"],
    ]);
    const mail = app.outbox.email[0]!.content as {
      cc: { email: string }[];
      attachments: { size: number }[];
    };
    expect(mail.cc).toEqual([{ email: "boss@moreau.fr", name: "Boss" }]);
    expect(mail.attachments[0]!.size).toBe(7);
    // Each send passed Trust on the host, and the audit names the permission, not the content.
    // The reminder asked twice: it first left its person the time to see the notification.
    const sends = app.audit.filter((e) => e.op === "email.send");
    expect(sends).toHaveLength(3);
    expect(JSON.stringify(app.audit)).not.toContain("client@exemple.fr");
  });

  it("a mail is followed by its id: bounced for one, delivered to the other", async () => {
    const { action, query, z } = await import("./index.ts");
    const send = action(
      { name: "deals.mail", description: "Mails.", access: "write", input: z.object({}) },
      async (_i, { email }) =>
        email.send({
          to: ["Gone@exemple.fr", { person: "p_boss" }],
          subject: "Your quote",
          text: "Here.",
          thread: "deal_1",
        }),
    );
    const read = query(
      {
        name: "deals.mailState",
        description: "Follows a mail.",
        access: "read",
        input: z.object({ id: z.string() }),
      },
      async ({ id }, { email }) => email.get(id),
    );
    const app = testApp({
      app: crm,
      definitions: [crmModule, { send, read }],
      people: { p_boss: { email: "boss@moreau.fr", name: "Boss" } },
    });
    const { id } = (await app.run(send, {})) as { id: string };
    expect(await app.run(read, { id })).toMatchObject({ status: "captured", thread: "deal_1" });
    const mail = app.outbox.email[0]!;
    expect(mail.id).toBe(id);
    await mail.deliver({ to: "boss@moreau.fr" });
    await mail.bounce({ to: "gone@exemple.fr", reason: "550 5.1.1 User unknown" });
    // News that come late take nothing back.
    await mail.deliver({ to: "gone@exemple.fr" });
    expect(await app.run(read, { id })).toMatchObject({
      status: "bounced",
      recipients: [
        { email: "gone@exemple.fr", status: "bounced", reason: "550 5.1.1 User unknown" },
        { person: "p_boss", status: "delivered" },
      ],
    });
    await mail.complain({ to: "boss@moreau.fr" });
    const after = await app.run(read, { id });
    expect(after).toMatchObject({ status: "complained" });
    expect(JSON.stringify(after)).not.toContain("boss@moreau.fr");
    expect(() => mail.bounce({ to: "nobody@exemple.fr" })).toThrow("was not sent to");
    expect(await app.run(read, { id: "eml_unknown" })).toBeNull();
  });

  it("a mail that comes back runs its triggers, and the next one does not leave", async () => {
    const { action, on, trigger, z } = await import("./index.ts");
    const send = action(
      {
        name: "deals.mail",
        description: "Mails.",
        access: "write",
        input: z.object({ tag: z.string() }),
      },
      async ({ tag }, { email }) =>
        email.send({ to: "gone@exemple.fr", subject: "S", text: "T", thread: "deal_1", tag }),
    );
    const told: unknown[] = [];
    const returned = trigger(
      {
        name: "quote-returned",
        on: on.mailStatus({ tag: "quote", status: ["bounced", "blocked"] }),
      },
      async ({ data: { thread, recipient, status } }) => {
        told.push([thread, recipient, status]);
      },
    );
    const app = testApp({ app: crm, definitions: [crmModule, { send, returned }] });
    await app.run(send, { tag: "other" });
    await app.run(send, { tag: "quote" });
    await app.outbox.email[1]!.deliver();
    expect(told).toEqual([]);
    await app.outbox.email[1]!.bounce();
    const gone = { email: "gone@exemple.fr" };
    expect(told).toEqual([["deal_1", gone, "bounced"]]);
    await app.run(send, { tag: "quote" });
    expect(told).toEqual([
      ["deal_1", gone, "bounced"],
      ["deal_1", gone, "blocked"],
    ]);
  });

  it("a failed action sends nothing", async () => {
    const { quote, peek } = await mailing();
    const app = testApp({ app: crm, definitions: [crmModule, { quote, peek }] });
    await expect(app.run(quote, { to: "client@exemple.fr", fail: true })).rejects.toThrow(
      "could not be saved",
    );
    expect(app.outbox.email).toHaveLength(0);
  });

  it("without email.send the call is refused with SF4005, and the refusal is audited", async () => {
    const { quote, peek } = await mailing();
    const app = testApp({
      app: crm,
      definitions: [crmModule, { quote, peek }],
      grants: { except: ["email.send"] },
    });
    await expect(app.run(quote, { to: "client@exemple.fr" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { permission: "email.send", diagnostic: "SF4005" },
    });
    expect(app.outbox.email).toHaveLength(0);
    expect(app.audit.find((e) => e.decision === "deny")).toMatchObject({
      permission: "email.send",
    });
  });

  it("refuses a mail from a query, and a wrong mail in the code that wrote it", async () => {
    const { quote, peek } = await mailing();
    const app = testApp({ app: crm, definitions: [crmModule, { quote, peek }] });
    await expect(app.run(peek, {})).rejects.toThrow("A query cannot send mail");
    await expect(app.run(quote, { to: "not an address" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

describe("people of the organization (ctx.person, ctx.directory)", () => {
  const people = {
    per_camille: {
      email: "camille@moreau.fr",
      name: "Camille Moreau",
      teams: ["sales"],
      locale: "fr-FR",
      time_zone: "Europe/Paris",
    },
    per_lea: { email: "lea@moreau.fr", name: "Léa Martin", teams: ["support"] },
  };
  const directoryApp = async (permissions: Record<string, { level: "sensitive"; why: string }>) => {
    const { action, app, query, z } = await import("./index.ts");
    const team = app({
      id: "moreau.team",
      name: "Team",
      modules: ["team"],
      access: {
        levels: { approve: "Approve" },
        profiles: {
          viewer: { levels: ["read"], default: true },
          sales: { levels: ["read", "write"] },
        },
      },
      permissions,
    });
    const whoami = query(
      { name: "team.whoami", description: "Who am I.", access: "read", input: z.object({}) },
      async (_i, { person }) => ({
        id: person.id,
        name: person.name,
        teams: person.teams,
        levels: person.levels,
        timeZone: person.timeZone,
      }),
    );
    const colleagues = query(
      {
        name: "team.colleagues",
        description: "Finds people.",
        access: "read",
        input: z.object({ q: z.string() }),
      },
      async ({ q }, { directory }) => ({
        found: await directory.search(q),
        one: await directory.find("per_lea"),
        teams: await directory.teams(),
      }),
    );
    const remember = action(
      {
        name: "team.remember",
        description: "Keeps a view.",
        access: "write",
        input: z.object({ view: z.string() }),
      },
      async ({ view }, { person }) => {
        await person.preferences.put({ view });
        return person.preferences.get();
      },
    );
    return { team, whoami, colleagues, remember };
  };

  it("a member's levels come from their teams and what the organization gave the app", async () => {
    const { team, whoami, remember } = await directoryApp({});
    const app = testApp({
      app: team,
      definitions: [{ whoami, remember }],
      people,
      access: {
        everyone: { kind: "profile", profile: "viewer" },
        "team:sales": { kind: "profile", profile: "sales" },
      },
    });
    await expect(app.as({ member: "per_camille" }).run(whoami, {})).resolves.toEqual({
      id: "per_camille",
      name: "Camille Moreau",
      teams: ["sales"],
      levels: ["read", "write"],
      timeZone: "Europe/Paris",
    });
    // Léa's team was given nothing: she reads with everyone, and cannot write.
    const lea = app.as({ member: "per_lea" });
    await expect(lea.run(whoami, {})).resolves.toMatchObject({ levels: ["read"] });
    await expect(lea.run(remember, { view: "board" })).rejects.toThrow(
      /needs the access level `write`/,
    );
    // Without `access`, the grants are those of the install: admins get every level.
    const fresh = testApp({ app: team, definitions: [{ whoami }] });
    await expect(fresh.as({ member: { teams: ["admin"] } }).run(whoami, {})).resolves.toMatchObject(
      {
        levels: ["admin", "approve", "delete", "read", "write"],
      },
    );
  });

  it("keeps a person's preferences on the host, for that person only", async () => {
    const { team, remember } = await directoryApp({});
    const app = testApp({ app: team, definitions: [{ remember }], people });
    await expect(
      app.as({ member: { id: "per_camille", teams: ["admin"] } }).run(remember, { view: "board" }),
    ).resolves.toEqual({ view: "board" });
  });

  it("reads the directory when app.ts asks for it, never an address", async () => {
    const asked = {
      "directory.members.read": { level: "sensitive" as const, why: "Show who owns a deal." },
      "directory.teams.read": { level: "sensitive" as const, why: "Filter by team." },
    };
    const { team, colleagues } = await directoryApp(asked);
    const app = testApp({
      app: team,
      definitions: [{ colleagues }],
      people,
      teams: { sales: { name: "Sales" }, support: { name: "Support" } },
    });
    const result = (await app.run(colleagues, { q: "cam" })) as {
      found: unknown[];
      one: { name: string } | null;
      teams: unknown[];
    };
    expect(result.found).toEqual([
      {
        id: "per_camille",
        kind: "member",
        name: "Camille Moreau",
        avatar: null,
        locale: "fr-FR",
        timeZone: "Europe/Paris",
        teams: ["sales"],
      },
    ]);
    expect(result.one?.name).toBe("Léa Martin");
    expect(result.teams).toEqual([
      { id: "sales", name: "Sales", members: 1 },
      { id: "support", name: "Support", members: 1 },
    ]);
    expect(JSON.stringify(result)).not.toContain("@moreau.fr");
    expect(app.audit.filter((e) => e.op === "people.search")).toHaveLength(1);
  });

  it("refuses the directory when app.ts does not ask for it", async () => {
    const { team, colleagues } = await directoryApp({});
    const app = testApp({ app: team, definitions: [{ colleagues }], people });
    await expect(app.run(colleagues, { q: "" })).rejects.toThrow(
      /does not have the permission `directory.members.read`/,
    );
  });
});

describe("jobs, timers, secrets and Trust permissions", () => {
  it("runs a job with durable steps and sends the message on every permitted channel", async () => {
    const app = mount();
    await app.seed(deals, { stage: "proposal", title: "Roof" });
    steps.length = 0;
    await app.runJob(remindStale, { runId: "r1" });
    expect(steps).toEqual(["find", "remind-id_0001"]);
    expect(app.outbox.email).toHaveLength(0);
    await app.clock.advance("5m");
    expect(app.outbox.email).toHaveLength(1);
    expect(app.outbox["in-app"]).toHaveLength(1);
    // The same firing again: every step already finished, nothing runs twice.
    await app.runJob(remindStale, { runId: "r1" });
    expect(steps).toEqual(["find", "remind-id_0001"]);
  });

  it("without email.send, the reminder job does not mail, and the refusal is audited", async () => {
    const strict = mount({ grants: { except: ["email.send"] } });
    await strict.seed(deals, { stage: "proposal" });
    await strict.runJob(remindStale);
    expect(strict.outbox.email).toHaveLength(0);
    expect(strict.outbox["in-app"]).toHaveLength(1);
    expect(
      strict.audit.find((e) => e.decision === "deny" && e.reason === "permission_denied"),
    ).toMatchObject({
      permission: "email.send",
    });
  });

  it("without jobs.background, a job is refused", async () => {
    const strict = mount({ grants: { except: ["jobs.background"] } });
    await expect(strict.runJob(remindStale)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("arms a timer on the host, one per key", async () => {
    const app = mount();
    const first = await app.run(planFollowUp, { dealId: "d1" });
    const second = await app.run(planFollowUp, { dealId: "d1" });
    expect(first.replaced).toBe(false);
    expect(second.replaced).toBe(true);
  });

  it("reads a declared secret through the host, and audits the read", async () => {
    const app = mount();
    expect(await app.run(readSecret, {})).toBe(5);
    expect(app.audit.some((e) => e.op === "secret.get" && e.decision === "allow")).toBe(true);
  });

  it("reads the person's own secret, and refuses it to a person who gave none", async () => {
    const app = mount({ personSecrets: { per_ana: { ODOO_KEY: "odoo-ana" } } });
    expect(await app.as({ id: "per_ana", levels: ["admin"] }).run(readOwnKey, {})).toBe(8);
    await expect(app.as({ id: "per_leo", levels: ["admin"] }).run(readOwnKey, {})).rejects.toThrow(
      /has not given the secret `ODOO_KEY`/,
    );
  });
});

describe("a view is a page for the conversation", () => {
  it("carries its kind, its words and its params schema for the build", async () => {
    const { view, z } = await import("./index.ts");
    const card = view(
      {
        name: "deal-card",
        kind: "card",
        title: "Deal",
        description: "One deal.",
        access: "read",
        params: z.object({ id: z.string() }),
      },
      () => null,
    );
    const info = definitionOf(card)!;
    expect(info.kind).toBe("view");
    expect(info.name).toBe("deal-card");
    expect(info.options).toMatchObject({ kind: "card", title: "Deal", access: "read" });
    expect(Object.keys(info.schemas)).toEqual(["params"]);
  });
});

describe("realtime (ctx.realtime.publish)", () => {
  const live = async () => {
    const { action, app, query, z } = await import("./index.ts");
    const board = app({
      id: "moreau.board",
      name: "Board",
      modules: ["deals"],
      realtime: { deals: { access: "read", presence: false } },
    });
    const touch = action(
      {
        name: "deals.touch",
        description: "Publishes, then fails when asked to.",
        access: "write",
        input: z.object({ key: z.string(), fail: z.boolean().default(false) }),
      },
      async ({ key, fail }, { realtime }) => {
        await realtime.publish("deals", "changed", { key }, { key });
        if (fail) throw new Error("Not saved.");
        return { ok: true };
      },
    );
    const stray = action(
      {
        name: "deals.stray",
        description: "Publishes on a channel app.ts does not declare.",
        access: "write",
        input: z.object({}),
      },
      async (_i, { realtime }) => realtime.publish("nope", "changed"),
    );
    const peek = query(
      {
        name: "deals.peek",
        description: "Tries to publish from a query.",
        access: "read",
        input: z.object({}),
      },
      async (_i, { realtime }) => realtime.publish("deals", "changed"),
    );
    return {
      app: testApp({ app: board, definitions: [{ touch, stray, peek }] }),
      touch,
      stray,
      peek,
    };
  };

  it("hands the message to the host once the action succeeded", async () => {
    const { app, touch, stray, peek } = await live();
    await app.run(touch, { key: "d1" });
    await expect(app.run(touch, { key: "d2", fail: true })).rejects.toThrow(/Not saved/);
    expect(app.published).toEqual([
      { channel: "deals", key: "d1", event: "changed", data: { key: "d1" } },
    ]);
    await expect(app.run(stray, {})).rejects.toThrow(/not declared in app.ts/);
    await expect(app.run(peek, {})).rejects.toThrow(/A query cannot publish/);
  });
});
