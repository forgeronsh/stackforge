/**
 * The audit events of several apps in one list. A host writes a time without its milliseconds when
 * there are none (`09:00:05Z`), so times are compared as times: as text, that one comes after
 * `09:00:05.900Z`. `crates/sf-serve/src/admin.rs` sorts the same.
 */
import type { AuditEvent } from "@stackforge/contracts/host-api";

/** The events before `before`, the newest first. */
export function newestFirst(events: readonly AuditEvent[], before?: string): AuditEvent[] {
  const until = before === undefined ? Infinity : Date.parse(before);
  const timed = events.map((event) => ({ event, at: Date.parse(event.at) }));
  return timed
    .filter(({ at }) => at < until)
    .sort((a, b) => b.at - a.at || b.event.seq - a.event.seq)
    .map(({ event }) => event);
}
