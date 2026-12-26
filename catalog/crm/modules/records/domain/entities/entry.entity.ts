// One line of the activity: a mail, a call, a meeting, a note, or what happened to a deal.
import { entity, z } from "@stackforge/sdk";

import { Place } from "./deal.entity.ts";

export const EntryKind = z.enum([
  "in",
  "out",
  "call",
  "meeting",
  "note",
  "change",
  "new",
  "won",
  "lost",
]);

export const EntryFields = z.object({
  id: z.string(),
  kind: EntryKind,
  companyId: z.string(),
  dealId: z.string().nullable(),
  /** The people of the company in it; the first one wrote it when `kind` is `in`. */
  personIds: z.array(z.string()).max(50),
  /** The member who did it; null for what came from outside. */
  authorId: z.string().nullable(),
  at: z.date(),
  title: z.string().max(300).nullable(),
  body: z.string().max(100_000).nullable(),
  /** The names of the stages, as they were then. */
  fromStage: z.string().nullable(),
  toStage: z.string().nullable(),
  /** Who wrote from outside, when the CRM does not know them. */
  sender: z.string().max(300).nullable(),
  /** Their mail server did not prove that this email is theirs. */
  unproven: z.boolean(),
  /** Someone outside waits for an answer. */
  waiting: z.boolean(),
  mailId: z.string().nullable(),
  /** Why a mail did not arrive. */
  mailIssue: z.enum(["bounced", "complained", "blocked", "failed"]).nullable(),
  /** Where the deal was before a move: what taking the move back needs. */
  before: Place.nullable(),
});
export type EntryRow = z.output<typeof EntryFields>;

export const Entry = entity("Entry", EntryFields, {
  /** Whether the company was in touch: it dates the last exchange. */
  isExchange: (entry: EntryRow): boolean =>
    entry.kind === "in" ||
    entry.kind === "out" ||
    entry.kind === "call" ||
    entry.kind === "meeting",
});
export const EXCHANGES = ["in", "out", "call", "meeting"] as const;
