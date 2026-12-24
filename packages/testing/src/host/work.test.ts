// The runs of an app, as host-core keeps them: sf-host's database.rs plays the same scenes.
import { AppDatabase, PARALLEL_RUNS, WorkStore } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

const T = Date.parse("2026-12-17T09:00:00Z");
const event = (id: string) => ({ id, kind: "event" as const, name: "greet", input: { n: 1 } });
const attemptOf = ({ run }: ReturnType<WorkStore["lease"]>[number]) => ({
  id: run.id,
  attempt: run.attempt,
});

describe("the runs of an app", () => {
  it("save a step with its rows, or not at all", () => {
    const sql = memorySqlite();
    sql.exec("CREATE TABLE t (v TEXT)");
    const db = new AppDatabase(sql);
    const runs = new WorkStore(sql);
    db.batch({ statements: [], work: { start: [event("evt_1")] } }, T);
    const first = attemptOf(runs.lease(T)[0]!);
    const step = (value: string, run = first) =>
      db.batch(
        {
          statements: [{ sql: "INSERT INTO t (v) VALUES (?)", params: [value] }],
          work: { run, step: { name: "one", value } },
        },
        T,
      );
    step("a");
    expect(() => step("b")).toThrow("already saved");
    runs.reclaim([], T + 1000);
    const again = runs.lease(T + 1000)[0]!;
    expect(again.run.attempt).toBeGreaterThan(first.attempt);
    expect(again.steps).toEqual([{ name: "one", value: "a" }]);
    expect(() => step("c")).toThrow("another one took its place");
    expect(sql.exec("SELECT v FROM t").rows).toEqual([["a"]]);

    db.batch({ statements: [], work: { run: attemptOf(again), end: true } }, T);
    expect(runs.finish(attemptOf(again), { ok: false, error: "late" }, T)).toEqual({ wake: null });
    expect(runs.find({ name: "greet", id: "evt_1" }).run?.state).toBe("done");
  });

  it("are tried again, then given up: a cron sooner", () => {
    const runs = new WorkStore(memorySqlite());
    const cron = { id: "digest@now", kind: "cron" as const, name: "digest", input: null };
    for (const [run, tries] of [[event("evt_1"), 9] as const, [cron, 4] as const]) {
      runs.start([run], T);
      const waits: number[] = [];
      for (let now = T; ;) {
        const { wake } = runs.finish(
          attemptOf(runs.lease(now)[0]!),
          { ok: false, error: "no" },
          now,
        );
        if (wake === null) break;
        waits.push((wake - now) / 1000);
        now = wake;
      }
      expect(waits).toHaveLength(tries - 1);
      expect(waits.slice(0, 3)).toEqual([10, 30, 120]);
    }
  });

  it("are handed over ten at a time", () => {
    const runs = new WorkStore(memorySqlite());
    runs.start(
      Array.from({ length: 12 }, (_, n) => event(`evt_${n}`)),
      T,
    );
    const first = runs.lease(T).map(attemptOf);
    expect(first).toHaveLength(PARALLEL_RUNS);
    expect(runs.lease(T)).toEqual([]);
    runs.finish(first[0]!, { ok: true }, T);
    // One that could not be handed over keeps its tries, and gives its place too.
    runs.release([first[1]!], T + 60_000);
    expect(runs.lease(T).map(({ run }) => run.id)).toEqual(["evt_10", "evt_11"]);
    expect(runs.nextWake()).toBe(T + 60_000);
  });
});
