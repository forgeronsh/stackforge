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

describe("jobs, timers, secrets and Trust permissions", () => {
  it("runs a job with durable steps and sends the message on every permitted channel", async () => {
    const app = mount();
    await app.seed(deals, { stage: "proposal", title: "Roof" });
    steps.length = 0;
    await app.runJob(remindStale, { runId: "r1" });
    expect(steps).toEqual(["find", "remind-id_0001"]);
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
});
