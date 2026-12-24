// The delivery side of host-core's timers and crons (what an App Host's alarm runs), on SQLite.
import { HostState, LEASE_SECONDS, MAX_TIMER_ATTEMPTS } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

function state() {
  let n = 0;
  return new HostState(memorySqlite(), {
    now: () => "2027-01-10T10:00:00Z",
    nextId: (prefix) => `${prefix}_${String((n += 1)).padStart(4, "0")}`,
  });
}

describe("timers, as the host delivers them", () => {
  it("hands over what is due, in time order, and hides it until done", () => {
    const s = state();
    s.scheduleAt("reminders", { run_at: "2027-01-10T10:00:30.500Z", payload: { input: 2 } });
    s.scheduleAt("reminders", { run_at: "2027-01-10T10:00:10Z", payload: { input: 1 } });
    s.scheduleAt("reminders", { run_at: "2027-01-10T11:00:00Z" });
    expect(s.nextWake()).toBe("2027-01-10T10:00:10Z");
    expect(s.dueTimers("2027-01-10T10:00:00Z")).toEqual([]);

    const due = s.dueTimers("2027-01-10T10:01:00Z");
    expect(due.map((t) => t.payload)).toEqual([{ input: 1 }, { input: 2 }]);
    expect(due[0]).toMatchObject({ schedule: "reminders", id: "tmr_0002", attempts: 0 });
    // Hidden while the app handles them.
    expect(s.dueTimers("2027-01-10T10:01:00Z")).toEqual([]);
    s.timerDone("tmr_0002");
    // The other one failed: it comes back after its delay.
    expect(s.dueTimers("2027-01-10T10:01:10Z").map((t) => [t.id, t.attempts])).toEqual([
      ["tmr_0001", 1],
    ]);
  });

  it("gives a timer up after the last attempt", () => {
    const s = state();
    s.scheduleAt("reminders", { run_at: "2027-01-10T10:00:00Z", key: "k" });
    let at = Date.parse("2027-01-10T10:00:00Z");
    for (let i = 0; i < MAX_TIMER_ATTEMPTS; i += 1) {
      expect(s.dueTimers(new Date(at).toISOString())).toHaveLength(1);
      at += 3_600_000;
    }
    expect(s.dueTimers(new Date(at).toISOString())).toEqual([]);
    expect(s.nextWake()).toBeNull();
  });
});

describe("messages, as the host delivers them", () => {
  const bodies = (s: HostState, now: string, limit?: number) =>
    [...s.leaseMessages(now, limit).batches].map(([q, m]) => [
      q,
      m.map((x) => [x.body, x.attempts]),
    ]);

  it("hands over what is due by queue, and hides it for its lease", () => {
    const s = state();
    s.send("main", { body: 1 });
    s.send("main", { body: 2, delay_seconds: 5 });
    s.send("other", { body: 3 });
    expect(s.nextWake()).toBe("2027-01-10T10:00:00Z");
    expect(bodies(s, "2027-01-10T10:00:00Z", 1)).toEqual([["main", [[1, 1]]]]);
    expect(bodies(s, "2027-01-10T10:00:00Z")).toEqual([["other", [[3, 1]]]]);
    expect(bodies(s, "2027-01-10T10:00:05Z")).toEqual([["main", [[2, 1]]]]);
    s.messageDone("msg_0001");
    s.messageRetry("msg_0002", "2027-01-10T10:00:05Z", 60);
    // The third was neither done nor retried: it comes back with its lease over.
    expect(LEASE_SECONDS).toBe(30);
    expect(bodies(s, "2027-01-10T10:00:30Z")).toEqual([["other", [[3, 2]]]]);
    expect(bodies(s, "2027-01-10T10:01:05Z")).toEqual([
      ["other", [[3, 3]]],
      ["main", [[2, 2]]],
    ]);
  });

  it("gives a message up after the last attempt, and forgets a dedup key after a day", () => {
    const s = state();
    expect(s.send("main", { body: 1, dedup_key: "k" }).deduplicated).toBe(false);
    let at = Date.parse("2027-01-10T10:00:00Z");
    for (let i = 0; i < MAX_TIMER_ATTEMPTS; i += 1) {
      expect(bodies(s, new Date(at).toISOString())).toHaveLength(1);
      at += 3_600_000;
    }
    expect(s.leaseMessages(new Date(at).toISOString())).toEqual({
      batches: new Map(),
      dropped: [{ id: "msg_0001", queue: "main" }],
    });
    expect(s.nextWake()).toBeNull();
    // Known for a day, handled or not.
    expect(s.send("main", { body: 1, dedup_key: "k" })).toEqual({
      message_id: "msg_0001",
      deduplicated: true,
    });
  });
});

describe("crons, as the host fires them", () => {
  const jobs = [{ name: "morning", cron: "0 8 * * *", timezone: "Europe/Paris" }];

  it("starts from now, fires once, then moves to the next time", () => {
    const s = state();
    const fired = [{ name: "morning", scheduledAt: "2026-12-17T07:00:00Z" }];
    // 17 Dec, 06:00 UTC: the first time is 08:00 Paris, 07:00 UTC.
    expect(s.dueCrons("2026-12-17T06:00:00Z", jobs)).toEqual([]);
    expect(s.nextWake()).toBe("2026-12-17T07:00:00Z");
    expect(s.dueCrons("2026-12-17T07:00:00Z", jobs)).toEqual(fired);
    // Until the app has it: a host that stopped in between loses no firing.
    expect(s.dueCrons("2026-12-17T07:00:00Z", jobs)).toEqual(fired);
    s.cronsFired(fired, "2026-12-17T07:00:00Z", jobs);
    expect(s.dueCrons("2026-12-17T07:00:00Z", jobs)).toEqual([]);
    expect(s.nextWake()).toBe("2026-12-18T07:00:00Z");
  });

  it("collapses firings missed while asleep, and forgets a cron that left the manifest", () => {
    const s = state();
    s.dueCrons("2026-12-17T06:00:00Z", jobs);
    const missed = [{ name: "morning", scheduledAt: "2026-12-17T07:00:00Z" }];
    expect(s.dueCrons("2026-12-20T12:00:00Z", jobs)).toEqual(missed);
    s.cronsFired(missed, "2026-12-20T12:00:00Z", jobs);
    expect(s.nextWake()).toBe("2026-12-21T07:00:00Z");
    expect(s.dueCrons("2026-12-20T12:00:00Z", [])).toEqual([]);
    expect(s.nextWake()).toBeNull();
  });

  it("starts again from now when a cron changes", () => {
    const s = state();
    s.dueCrons("2026-12-17T06:00:00Z", jobs);
    const evening = [{ name: "morning", cron: "0 20 * * *", timezone: "Europe/Paris" }];
    expect(s.dueCrons("2026-12-17T08:00:00Z", evening)).toEqual([]);
    expect(s.nextWake()).toBe("2026-12-17T19:00:00Z");
  });
});

describe("the keys of a kv store", () => {
  it("go for good after they expire, as others are written", () => {
    let now = "2027-01-10T10:00:00Z";
    const sql = memorySqlite();
    const s = new HostState(sql, { now: () => now, nextId: (prefix) => prefix });
    const put = (key: string, args: Record<string, unknown> = {}) =>
      s.kv("kv.put", "cache", { key, value: "v", encoding: "utf8", ...args });
    const kept = () => Array.from(sql.exec("SELECT key FROM sf_kv ORDER BY key").rows, ([k]) => k);
    put("forever");
    put("minute", { ttl_seconds: 60 });
    put("hour", { ttl_seconds: 3600 });
    expect(kept()).toEqual(["forever", "hour", "minute"]);
    now = "2027-01-10T10:01:00Z";
    put("new");
    expect(kept()).toEqual(["forever", "hour", "new"]);
  });
});
