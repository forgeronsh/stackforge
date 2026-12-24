import { readFileSync, writeFileSync } from "node:fs";

import {
  ErrorGroup,
  MetricsFilter,
  MetricsView,
  RunDetail,
  RunFilter,
  RunPage,
  TelemetryBatch,
} from "@stackforge/contracts/host-api";
import {
  TELEMETRY_KEEP,
  Telemetry,
  runOfPath,
  type RunEnd,
  type RunStart,
} from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

const START = Date.parse("2026-12-24T10:00:00Z");

function store(later?: (flush: () => void) => void) {
  const clock = { now: START };
  const telemetry = new Telemetry({
    sql: memorySqlite(),
    now: () => clock.now,
    version: () => "1.2.0",
    ...(later === undefined ? {} : { later }),
  });
  return { clock, telemetry };
}

interface Step {
  now: number;
  open?: RunStart;
  call?: { run: string; op: string; target: string; ms: number; error: string; detail: string };
  hide?: string;
  close?: { run: RunStart; end: RunEnd; ms: number };
  write?: { run: string | null; batch: unknown };
  dropped?: number;
}
interface Read {
  read: "search" | "run" | "metrics" | "errors";
  args?: unknown;
  gives: unknown;
}

function read(telemetry: Telemetry, { read: what, args }: Read): unknown {
  if (what === "search") return RunPage.parse(telemetry.search(RunFilter.parse(args ?? {})));
  if (what === "run") return RunDetail.nullable().parse(telemetry.run(String(args)));
  if (what === "metrics")
    return MetricsView.parse(telemetry.metrics(MetricsFilter.parse(args ?? {})));
  return ErrorGroup.array().parse(telemetry.errors());
}

describe("what the host keeps of an app", () => {
  it("answers as the shared fixture says, as sf-host does", () => {
    const path = new URL("../../../../fixtures/telemetry/store.json", import.meta.url);
    const fixture = JSON.parse(readFileSync(path, "utf8")) as {
      start: string;
      steps: Step[];
      reads: Read[];
    };
    const { clock, telemetry } = store();
    const dropped: { given: number; wanted: unknown }[] = [];
    for (const step of fixture.steps) {
      clock.now = START + step.now;
      if (step.open) telemetry.open(step.open);
      if (step.hide) telemetry.hide(step.hide);
      if (step.call) telemetry.call(step.call.run, { ...step.call, at: clock.now - step.call.ms });
      if (step.close) telemetry.close(step.close.run, step.close.end, step.close.ms);
      if (step.write)
        dropped.push({
          given: telemetry.write(
            step.write.run ?? undefined,
            TelemetryBatch.parse(step.write.batch),
          ),
          wanted: step.dropped,
        });
    }
    expect(dropped.map((one) => one.given)).toEqual(dropped.map((one) => one.wanted));
    // `SF_REGENERATE=1` writes the answers again, to be read before they are committed.
    if (process.env["SF_REGENERATE"] === "1") {
      for (const one of fixture.reads) one.gives = read(telemetry, one);
      writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`);
    }
    expect(fixture.reads.length).toBeGreaterThan(5);
    for (const one of fixture.reads)
      expect({ read: one.read, gives: read(telemetry, one) }).toEqual({
        read: one.read,
        gives: one.gives,
      });
  });

  it("drops what is past the limits, and says how much", () => {
    const { telemetry } = store();
    telemetry.open({ id: "r", kind: "request", name: "page" });
    const line = { level: "info" as const, message: "x".repeat(8000), at: "2026-12-24T10:00:00Z" };
    const lines = Array.from({ length: 40 }, () => line);
    const dropped = telemetry.write("r", TelemetryBatch.parse({ lines }));
    expect(dropped).toBeGreaterThan(0);
    telemetry.close({ id: "r", kind: "request", name: "page" }, { status: 200 }, 5);
    const run = telemetry.run("r")?.run;
    expect(run?.lines.length).toBe(40 - dropped);
    expect(run?.dropped).toBe(dropped);
  });

  it("keeps the fields of a line only when they fit", () => {
    const { telemetry } = store();
    const fields = { big: "x".repeat(9000) };
    telemetry.close({ id: "r", kind: "request", name: "page" }, {}, 1);
    telemetry.write(
      "r",
      TelemetryBatch.parse({
        lines: [{ level: "info", message: "m", at: "2026-12-24T10:00:00Z", fields }],
      }),
    );
    expect(telemetry.run("r")?.run.lines[0]?.fields).toEqual({ truncated: true });
  });

  it("writes the counters later, once, and before it reads them", () => {
    const waiting: (() => void)[] = [];
    const { telemetry } = store((flush) => waiting.push(flush));
    const end = (id: string) => telemetry.close({ id, kind: "api", name: "a.b" }, {}, 1);
    end("1");
    end("2");
    expect(waiting).toHaveLength(1);
    expect(telemetry.metrics({ step: "minute" }).total.runs).toBe(2);
    waiting[0]?.();
    end("3");
    expect(waiting).toHaveLength(2);
    expect(telemetry.metrics({ step: "minute" }).total.runs).toBe(3);
  });

  it("holds few names, however many an app makes up", () => {
    const { telemetry } = store();
    for (let i = 0; i < 300; i += 1)
      telemetry.close({ id: `r${i}`, kind: "api", name: `op${i}` }, {}, 1);
    const { names, total } = telemetry.metrics({ step: "hour" });
    expect(total.runs).toBe(300);
    expect(names).toHaveLength(201);
    expect(names[0]).toMatchObject({ name: "other", runs: 100 });
  });

  it("writes a run it can no longer hold, and finds it again at its end", () => {
    const { telemetry, clock } = store();
    for (let i = 0; i < 100; i += 1)
      telemetry.open({ id: `r${i}`, kind: "request", name: "page", person: "per_1" });
    clock.now += 50;
    telemetry.close({ id: "r0", kind: "request", name: "page", person: "per_1" }, {}, 50);
    expect(telemetry.run("r0")?.run).toMatchObject({ ms: 50, person: "per_1" });
    expect(telemetry.run("r1")?.run.ms).toBeNull();
  });

  it("forgets what is too old", () => {
    const { telemetry, clock } = store();
    const fail = { ok: false, error: { type: "E", message: "m" } };
    telemetry.close({ id: "old", kind: "cron", name: "digest" }, fail, 1);
    telemetry.flush();
    clock.now += TELEMETRY_KEEP.errors_ms + 3_600_000;
    telemetry.close({ id: "new", kind: "cron", name: "digest" }, {}, 1);
    expect(telemetry.search({ limit: 10 }).runs.map((r) => r.id)).toEqual(["new"]);
    expect(telemetry.errors()).toEqual([]);
    const since = "2026-12-01T00:00:00Z";
    expect(telemetry.metrics({ step: "hour", since }).total.runs).toBe(1);
  });

  it("names a request by what it is, never by what a client typed", () => {
    expect(runOfPath("/api/deals.move")).toEqual({ kind: "api", name: "deals.move" });
    expect(runOfPath("/api/%2e%2e/x y")).toEqual({ kind: "api", name: "unknown" });
    expect(runOfPath("/mcp")).toEqual({ kind: "mcp", name: "mcp" });
    expect(runOfPath("/deals/42")).toEqual({ kind: "request", name: "page" });
  });
});
