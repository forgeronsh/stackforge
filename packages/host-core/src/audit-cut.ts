/**
 * The audit log is kept without end, unless an admin gives it a time. Its oldest events then go, and
 * the log says so itself: an `audit.cut` event, chained like the others, names where it starts now.
 * A reader so tells a cut from an event taken away unseen. `crates/sf-host/src/audit.rs` cuts and
 * reads the same: `fixtures/audit/cut.json` holds what both give.
 */
import type { AuditEvent } from "@stackforge/contracts/host-api";

import { canonicalJson } from "./canonical.ts";
import { sha256 } from "./digest.ts";
import { scalar, type SqlDriver } from "./driver.ts";

/** The days an audit log may be kept for: less would hide a mistake before anyone looks. */
export const AUDIT_DAYS = { min: 30, max: 36_500 } as const;

const DAY_MS = 86_400_000;

/**
 * Takes from the log `table` (`seq`, `hash`, `event`) the events of more than `days` days, the last
 * one never, and gives how many; `count` alone takes nothing. A cut waits until a day of events is due,
 * for it is an event too. Inside a transaction of the caller.
 */
export function cutAudit(
  driver: SqlDriver,
  table: string,
  { days, now, count = false }: { days: number; now: string; count?: boolean },
): number {
  const read = (rest: string, params: string[] = []): AuditEvent | null => {
    const text = scalar(driver.exec(`SELECT event FROM "${table}" ${rest} LIMIT 1`, params));
    return text === null ? null : (JSON.parse(String(text)) as AuditEvent);
  };
  const before = (ago: number) => new Date(Date.parse(now) - ago * DAY_MS).toISOString();
  const first = read("ORDER BY seq");
  const last = read("ORDER BY seq DESC");
  // Nothing is a day late yet.
  if (first === null || last === null || first.at >= before(count ? days : days + 1)) return 0;
  const start = read("WHERE json_extract(event, '$.at') >= ? ORDER BY seq", [before(days)]) ?? last;
  if (count || start.seq === first.seq) return start.seq - first.seq;
  const body = {
    seq: last.seq + 1,
    at: now,
    app_id: last.app_id,
    app_version: last.app_version,
    op: "audit.cut",
    resource: null,
    decision: "allow",
    reason: null,
    actor: { kind: "job", id: "_sf.audit" },
    request_id: null,
    data_domain: null,
    permission: null,
    details: canonicalJson({ days, prev_hash: start.prev_hash, start: start.seq }),
    prev_hash: last.hash,
  };
  const hash = sha256(canonicalJson(body));
  driver.exec(`DELETE FROM "${table}" WHERE seq < ?`, [start.seq]);
  driver.exec(`INSERT INTO "${table}" (seq, hash, event) VALUES (?, ?, ?)`, [
    body.seq,
    hash,
    JSON.stringify({ ...body, hash }),
  ]);
  return start.seq - first.seq;
}
