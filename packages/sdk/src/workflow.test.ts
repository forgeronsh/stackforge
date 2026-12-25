// Workflows on the real store of the runs, with a clock the test moves and a process that dies.
import { hostError, type HostReply } from "@stackforge/contracts/host-api";
import { AppDatabase, Failure, WorkStore } from "@stackforge/host-core";
import { memorySqlite } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import { action, app, domainError, event, table, tableSql, workflow, z } from "./index.ts";
import type { Branded } from "./definition.ts";
import { Engine } from "./runtime/engine.ts";
import { milliseconds } from "./runtime/workflow.ts";

const T = Date.parse("2026-12-17T09:00:00Z");
const DAY = 86_400_000;

const crm = app({
  id: "moreau.crm",
  name: "CRM",
  permissions: { "jobs.background": {}, "email.send": {} },
} as never);
const orders = table("orders", {
  row: z.object({ id: z.string(), what: z.string() }),
});
const paid = event({ name: "invoice.paid", payload: z.object({ id: z.string(), at: z.date() }) });

class Crash extends Error {}

/** One app on one database. `dies`: at which call to the host the process stops, and when. */
function serve(definitions: Branded[]) {
  let now = T;
  const sql = memorySqlite();
  AppDatabase.migrate(sql, tableSql(orders));
  const db = new AppDatabase(sql);
  const runs = new WorkStore(sql);
  const state = {
    calls: 0,
    dies: undefined as { at: number; saved: boolean } | undefined,
    /** What left for the outside, and how many times the outside refuses first. */
    sent: [] as unknown[],
    down: 0,
    /** Who the ticket of the calls stands for. */
    who: { person: "ada", teams: [] as string[] },
  };
  const call = async (op: string, args: never): Promise<HostReply> => {
    state.calls += 1;
    const dies = state.dies?.at === state.calls ? state.dies : undefined;
    if (dies?.saved === false) throw new Crash();
    let reply: HostReply;
    try {
      if (op === "email.send" || op === "notification.send") {
        if ((state.down -= 1) >= 0) throw new Failure(hostError("unavailable", "Down."));
        state.sent.push(args);
        return { ok: true, result: {} } as never;
      }
      const result =
        op === "database.batch"
          ? db.batch(args, now, state.who.person)
          : op === "database.query"
            ? db.query(args)
            : op === "approval.list"
              ? db.approvals(state.who)
              : op === "approval.answer"
                ? db.answer(args, state.who, now)
                : db.run(args);
      reply = { ok: true, result } as never;
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      reply = { ok: false, error: error.error } as never;
    }
    if (dies !== undefined) throw new Crash();
    return reply;
  };
  let ids = 0;
  const nothing = () => {};
  const engine = new Engine({
    sources: [crm, orders, paid, ...definitions],
    transport: { call: async ({ op, args }) => call(op, args as never) },
    sinks: new Proxy({}, { get: () => nothing }) as never,
    now: () => new Date(now),
    newId: (prefix) => `${prefix}_${(ids += 1)}`,
    queued: "host",
  });
  const ada = {
    person: { kind: "user" as const, id: "ada", levels: ["read", "write"] },
    requestId: "r",
  };
  return {
    state,
    run: (name: string, input: unknown = {}) => engine.run(name, input, ada),
    rows: () => sql.exec("SELECT what FROM orders ORDER BY rowid").rows.map(([what]) => what),
    find: (name: string, id: string) => runs.find({ name, id }).run,
    at: (ms: number) => {
      now = ms;
    },
    /** Does everything that is due, as the host would; a process that dies starts again. */
    async drain(): Promise<void> {
      for (;;) {
        const due = runs.lease(now);
        if (due.length === 0) return;
        for (const leased of due) {
          const { id, attempt } = leased.run;
          try {
            await engine.advance(leased as never, {
              person: { kind: "job", id: leased.run.name, levels: [] },
              requestId: id,
            });
            runs.finish({ id, attempt }, { ok: true }, now);
          } catch (error) {
            if (error instanceof Crash || state.dies?.at === state.calls) {
              state.dies = undefined;
              runs.reclaim([], now);
            } else runs.finish({ id, attempt }, { ok: false, error: String(error) }, now);
          }
        }
      }
    },
    /** The clock goes on, from one wake to the next, until `end`. */
    async until(end: number): Promise<void> {
      await this.drain();
      for (;;) {
        const wake = runs.nextWake();
        if (wake === null || wake > end) break;
        now = Math.max(now, wake);
        await this.drain();
      }
      now = end;
    },
  };
}

const add = (what: string) => ({ id: what, what });

const purchase = workflow(
  {
    name: "purchase",
    input: z.object({ invoice: z.string() }),
    output: z.object({ status: z.string(), paidAt: z.date().nullable() }),
    waitsFor: ["invoice.paid"],
  },
  async ({ invoice }, { step }) => {
    const [one] = await Promise.all([
      step.run("reserve", async ({ orders: rows }) => {
        await rows.insert(add("reserved"));
        return { n: 1, when: new Date(T) };
      }),
      step.run("tell", ({ orders: rows }) => rows.insert(add("told"))),
      step.sleep("pause", "1d"),
    ]);
    const answer = await step.waitFor("paid", {
      event: paid,
      match: { id: invoice },
      within: "2d",
    });
    if (answer === null) return { status: "late", paidAt: null };
    for (const n of [1, 2])
      await step.run("order", ({ orders: rows }) => rows.insert(add(`order ${one.n} ${n}`)));
    return { status: "paid", paidAt: answer.at };
  },
);
const buy = action(
  { name: "deals.buy", description: "Buys.", access: "write", input: z.object({}) },
  async (_, { workflows }) => workflows.start(purchase, { invoice: "i1" }, { key: "k" }),
);
const pay = action(
  {
    name: "deals.pay",
    description: "Pays.",
    access: "write",
    input: z.object({ id: z.string() }),
    emits: ["invoice.paid"],
  },
  async ({ id }, { events, clock }) => events.emit("invoice.paid", { id, at: clock.now() }),
);

describe("a workflow", () => {
  it("does its steps, waits, and goes on when the event comes", async () => {
    const it = serve([purchase, buy, pay]);
    expect(await it.run("deals.buy")).toEqual({ id: "purchase/k", started: true });
    expect(await it.run("deals.buy")).toEqual({ id: "purchase/k", started: false });
    await it.drain();
    expect(it.rows().toSorted()).toEqual(["reserved", "told"]);
    expect(it.find("purchase", "purchase/k")).toMatchObject({
      state: "waiting",
      at: "2026-12-18T09:00:00Z",
    });
    await it.until(T + 1.5 * DAY);
    await it.run("deals.pay", { id: "another" });
    await it.drain();
    expect(it.find("purchase", "purchase/k")?.state).toBe("waiting");
    await it.run("deals.pay", { id: "i1" });
    await it.drain();
    expect(it.rows().slice(2)).toEqual(["order 1 1", "order 1 2"]);
    expect(it.find("purchase", "purchase/k")).toMatchObject({
      state: "done",
      output: { status: "paid", paidAt: new Date(T + 1.5 * DAY).toISOString() },
    });
  });

  it("sees an event that came before the wait, and gives up when none comes", async () => {
    const early = serve([purchase, buy, pay]);
    await early.run("deals.buy");
    await early.run("deals.pay", { id: "i1" });
    await early.until(T + DAY);
    expect(early.find("purchase", "purchase/k")?.output).toMatchObject({ status: "paid" });
    const never = serve([purchase, buy, pay]);
    await never.run("deals.buy");
    await never.until(T + 10 * DAY);
    expect(never.find("purchase", "purchase/k")?.output).toEqual({ status: "late", paidAt: null });
  });

  it("ends the same wherever the process dies", async () => {
    const play = async (dies?: { at: number; saved: boolean }) => {
      const it = serve([purchase, buy, pay]);
      await it.run("deals.buy");
      it.state.calls = 0;
      it.state.dies = dies;
      await it.until(T + 1.5 * DAY);
      await it.run("deals.pay", { id: "i1" }).catch(() => it.run("deals.pay", { id: "i1" }));
      await it.until(T + 2 * DAY);
      return { calls: it.state.calls, rows: it.rows(), end: it.find("purchase", "purchase/k") };
    };
    const { calls, end } = await play();
    expect(end?.state).toBe("done");
    // Two steps, two waits, the event, two steps, the end: each is a place to die.
    expect(calls).toBe(8);
    for (let at = 1; at <= calls; at += 1)
      for (const saved of [false, true]) {
        const died = await play({ at, saved });
        expect([at, saved, died.rows.toSorted(), died.end?.output]).toEqual([
          at,
          saved,
          ["order 1 1", "order 1 2", "reserved", "told"],
          end?.output,
        ]);
      }
  });

  it("takes the same path again when two things race", async () => {
    const race = workflow(
      { name: "race", input: z.object({}), waitsFor: ["invoice.paid"] },
      async (_, { step }) => {
        const first = await Promise.race([
          step.sleep("limit", "1d").then(() => "limit"),
          step.waitFor("paid", { event: paid }).then(() => "paid"),
        ]);
        await step.run(`after ${first}`, ({ orders: rows }) => rows.insert(add(first)));
        // Both are over when this ends: the first one is still the first.
        await step.sleep("later", "3d");
        await step.run("last", ({ orders: rows }) => rows.insert(add(`last ${first}`)));
      },
    );
    const start = action(
      { name: "deals.race", description: "Races.", access: "write", input: z.object({}) },
      async (_, { workflows }) => workflows.start(race, {}),
    );
    const it = serve([race, start, pay]);
    await it.run("deals.race");
    await it.until(T + DAY / 2);
    await it.run("deals.pay", { id: "x" });
    await it.until(T + 10 * DAY);
    expect(it.rows()).toEqual(["paid", "last paid"]);
  });

  it("tries a step again, then lets the workflow undo what it did", async () => {
    let tries = 0;
    const undo = workflow({ name: "undo", input: z.object({}) }, async (_, { step }) => {
      await step.run("flaky", () => {
        tries += 1;
        if (tries < 3) throw new Error("the network is down");
      });
      try {
        await step.run("refused", ({ orders: rows }) => {
          rows.insert(add("never saved"));
          throw domainError("CONFLICT", "No budget left.");
        });
      } catch (error) {
        await step.run("undo", ({ orders: rows }) =>
          rows.insert(add(`undone: ${(error as Error).message}`)),
        );
      }
      await step.run("down", () => Promise.reject(new Error("still down")), { retries: 1 });
    });
    const start = action(
      { name: "deals.undo", description: "Starts.", access: "write", input: z.object({}) },
      async (_, { workflows }) => workflows.start(undo, {}, { key: "u" }),
    );
    const it = serve([undo, start]);
    await it.run("deals.undo");
    await it.until(T + DAY);
    expect(tries).toBe(3);
    expect(it.rows()).toEqual(["undone: No budget left."]);
    expect(it.find("undo", "undo/u")).toMatchObject({
      state: "failed",
      error: "INTERNAL: still down",
    });
  });

  it("goes one by one in an order, and stops when it is cancelled", async () => {
    const turn = workflow(
      { name: "turn", input: z.object({ n: z.number() }) },
      async ({ n }, { step }) => {
        await step.run("in", ({ orders: rows }) => rows.insert(add(`in ${n}`)));
        await step.sleep("work", "1h");
        await step.run("out", ({ orders: rows }) => rows.insert(add(`out ${n}`)));
      },
    );
    const start = action(
      { name: "deals.turns", description: "Starts.", access: "write", input: z.object({}) },
      async (_, { workflows }) => {
        for (const n of [1, 2, 3])
          await workflows.start(turn, { n }, { key: String(n), order: "one conversation" });
      },
    );
    const stop = action(
      { name: "deals.stop", description: "Stops.", access: "write", input: z.object({}) },
      async (_, { workflows }) => [
        await workflows.cancel(turn, { key: "2" }),
        await workflows.cancel(turn, { key: "1" }),
        (await workflows.get(turn, { key: "1" }))?.state,
        await workflows.get(turn, { key: "none" }),
      ],
    );
    const it = serve([turn, start, stop]);
    await it.run("deals.turns");
    await it.until(T + 1.5 * 3_600_000);
    expect(it.rows()).toEqual(["in 1", "out 1", "in 2"]);
    expect(await it.run("deals.stop")).toEqual([true, false, "done", null]);
    await it.until(T + DAY);
    expect(it.rows()).toEqual(["in 1", "out 1", "in 2", "in 3", "out 3"]);
  });

  it("reads a duration", () => {
    expect(["90s", "10m", "2w", 5].map((d) => milliseconds(d as "1s"))).toEqual([
      90_000, 600_000, 1_209_600_000, 5,
    ]);
    expect(() => milliseconds("3 days" as "3d")).toThrow("A duration is");
  });
});

describe("an approval", () => {
  const spend = workflow(
    { name: "spend", input: z.object({ need: z.number(), self: z.boolean().optional() }) },
    async ({ need, self }, { step }) => {
      const { status, answers } = await step.approval("chief", {
        to: [{ person: "ada" }, { person: "bob" }, { team: "finance" }],
        title: "Buy a press",
        show: { amount: 5000 },
        within: "3d",
        need,
        ...(self === undefined ? {} : { self }),
      });
      await step.run("note", ({ orders: rows }) => rows.insert(add(status)));
      return { status, by: answers.map((a) => a.person) };
    },
  );
  const ask = action(
    {
      name: "deals.ask",
      description: "Asks.",
      access: "write",
      input: z.object({ need: z.number(), self: z.boolean().optional() }),
    },
    async (input, { workflows }) => workflows.start(spend, input, { key: "k" }),
  );
  const mine = action(
    { name: "deals.mine", description: "Lists.", access: "read", input: z.object({}) },
    async (_, { approvals }) => approvals.list(),
  );
  const say = action(
    {
      name: "deals.say",
      description: "Answers.",
      access: "write",
      input: z.object({ approved: z.boolean() }),
    },
    async (input, { approvals }) => approvals.answer({ run: "spend/k", step: "chief" }, input),
  );
  const open = async (input: { need: number; self?: boolean }) => {
    const it = serve([spend, ask, mine, say]);
    await it.run("deals.ask", input);
    await it.drain();
    return {
      ...it,
      as: (person: string, teams: string[] = []) => {
        it.state.who = { person, teams };
        return {
          list: () => it.run("deals.mine") as Promise<unknown[]>,
          say: (approved: boolean) => it.run("deals.say", { approved }),
        };
      },
      end: () => it.find("spend", "spend/k"),
    };
  };

  it("waits for as many yes as it needs, from those asked, never from who started it", async () => {
    const it = await open({ need: 2 });
    expect(await it.as("ada").list()).toEqual([]);
    await expect(it.as("ada").say(true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(it.as("eve", ["sales"]).say(true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await it.as("bob").list()).toMatchObject([
      {
        run: "spend/k",
        step: "chief",
        workflow: "spend",
        title: "Buy a press",
        show: { amount: 5000 },
        until: new Date(T + 3 * DAY),
        answers: [],
      },
    ]);
    expect(await it.as("bob").say(true)).toEqual({ status: "open", missing: 1 });
    await expect(it.as("bob").say(true)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await it.as("bob").list()).toEqual([]);
    await it.drain();
    expect(it.end()?.state).toBe("waiting");
    expect(await it.as("cy", ["finance"]).say(true)).toEqual({ status: "approved", missing: 0 });
    await it.drain();
    expect(it.end()?.output).toEqual({ status: "approved", by: ["bob", "cy"] });
    expect(it.rows()).toEqual(["approved"]);
  });

  it("is declined by one no, and over after that", async () => {
    const it = await open({ need: 2 });
    expect(await it.as("bob").say(false)).toMatchObject({ status: "declined" });
    await expect(it.as("cy", ["finance"]).say(true)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    await it.drain();
    expect(it.end()?.output).toEqual({ status: "declined", by: ["bob"] });
  });

  it("expires with the answers it got, and lets who started it answer when it says so", async () => {
    const it = await open({ need: 2, self: true });
    expect(await it.as("ada").say(true)).toMatchObject({ status: "open" });
    it.at(T + 3 * DAY);
    await expect(it.as("bob").say(true)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await it.drain();
    expect(it.end()?.output).toEqual({ status: "expired", by: ["ada"] });
  });
});

describe("what an action or a step sends", () => {
  const told = action(
    { name: "deals.tell", description: "Tells.", access: "write", input: z.object({}) },
    async (_, { orders: rows, email }) => {
      await rows.insert(add("told"));
      await email.send({ to: "a@example.com", subject: "s", text: "t" });
    },
  );
  const mail = { to: [{ email: "a@example.com" }], subject: "s", text: "t" };

  it("is saved with its writes, leaves once, and is tried again when it fails", async () => {
    const it = serve([told]);
    it.state.down = 1;
    await it.run("deals.tell");
    // The process may stop here: the mail is in the database, with the row.
    expect(it.state.sent).toEqual([]);
    await it.drain();
    expect(it.state.sent).toEqual([]);
    await it.until(T + DAY);
    expect(it.state.sent).toEqual([{ ...mail, idempotency_key: "evt_1" }]);
  });

  it("does not leave when the writes are not saved", async () => {
    const it = serve([told]);
    it.state.dies = { at: 1, saved: false };
    await expect(it.run("deals.tell")).rejects.toThrow(Crash);
    await it.until(T + DAY);
    expect(it.state.sent).toEqual([]);
  });

  it("leaves right after the writes when it is too big to be kept", async () => {
    const heavy = action(
      { name: "deals.heavy", description: "Tells.", access: "write", input: z.object({}) },
      (_, { email }) =>
        email.send({ to: "a@example.com", subject: "s", text: "t".repeat(200_000) }),
    );
    const it = serve([heavy]);
    await it.run("deals.heavy");
    expect(it.state.sent).toHaveLength(1);
  });
});
