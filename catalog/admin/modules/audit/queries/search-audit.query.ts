import { query, z } from "@stackforge/sdk";

import { isChange } from "../../../shared/audit-reads.ts";
import { AuditEvent, AuditPage } from "../../../shared/views.ts";

/** How far back one call looks for changes among the reads. */
const PAGES = 5;
const PAGE = 200;

export const searchAudit = query(
  {
    name: "audit.search",
    description:
      "The audit log of every app, newest first, filtered by member, app and decision; `changes` leaves out what only reads; before pages back in time.",
    access: "read",
    output: AuditPage,
    input: z.object({
      person: z.string().optional(),
      app: z.string().optional(),
      decision: z.enum(["allow", "deny"]).optional(),
      changes: z.boolean().default(false),
      before: z.string().optional(),
      limit: z.int().min(1).max(200).default(50),
    }),
  },
  async ({ changes, limit, before, ...filter }, { admin }) => {
    const read = async (from: string | undefined, count: number) => {
      const found = await admin.audit.search({
        ...filter,
        ...(from === undefined ? {} : { before: from }),
        limit: count,
      });
      return { events: AuditEvent.array().parse(found.events), more: found.more };
    };
    if (!changes) {
      const { events, more } = await read(before, limit);
      return { events, more, next: more ? (events.at(-1)?.at ?? null) : null };
    }
    const events: z.infer<typeof AuditEvent>[] = [];
    let from = before;
    for (let page = 0; page < PAGES; page += 1) {
      const found = await read(from, PAGE);
      events.push(...found.events.filter(isChange));
      if (events.length > limit) {
        const shown = events.slice(0, limit);
        return { events: shown, more: true, next: shown.at(-1)?.at ?? null };
      }
      from = found.events.at(-1)?.at;
      if (!found.more || from === undefined) return { events, more: false, next: null };
    }
    return { events, more: true, next: from ?? null };
  },
);
