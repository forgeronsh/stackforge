import { domainError, entity, z } from "@stackforge/sdk";

import {
  advance,
  After,
  answer,
  Rule,
  statusOf,
  Step,
  turnOf,
  waitingOn,
  type Answer,
  type StepValue,
} from "../../../../shared/flow/flow.ts";
import {
  factsOf,
  FormField,
  titleFrom,
  Values,
  type ValuesOf,
} from "../../../../shared/flow/form.ts";

export const STATUSES = [
  "draft",
  "waiting",
  "sent-back",
  "doing",
  "approved",
  "declined",
  "withdrawn",
] as const;
export type Status = (typeof STATUSES)[number];

/** Over for good. */
export const CLOSED: readonly Status[] = ["approved", "declined", "withdrawn"];

export const FileRef = z.object({
  key: z.string().max(300),
  name: z.string().trim().min(1).max(200),
  size: z.int().min(0),
});
export type FileValue = z.output<typeof FileRef>;

const RequestSchema = z.object({
  id: z.string(),
  /** PUR-142; null until it is sent. */
  num: z.string().nullable(),
  typeId: z.string(),
  typeName: z.string(),
  icon: z.string(),
  title: z.string(),
  byId: z.string(),
  /** The owner of the type when it was sent. */
  ownerId: z.string().nullable(),
  status: z.enum(STATUSES),
  amount: z.number().nullable(),
  days: z.int().nullable(),
  values: Values,
  files: z.array(FileRef).max(20),
  /** The questions and the rules it was sent with: a later change of the type leaves it alone. */
  fields: z.array(FormField),
  rules: z.array(Rule),
  after: z.array(After),
  steps: z.array(Step),
  /** Who it waits for now. */
  waitingIds: z.array(z.string()),
  /** Everyone it was sent to: they keep it in sight. */
  askedIds: z.array(z.string()),
  /** One more each time it is sent: it names its run. */
  round: z.int().min(0),
  sentAt: z.date().nullable(),
  dueAt: z.date().nullable(),
  remindedAt: z.date().nullable(),
  closedAt: z.date().nullable(),
  /** Who asked for a change, while it waits for one. */
  backById: z.string().nullable(),
});
export type RequestRow = Readonly<z.output<typeof RequestSchema>>;

const make = (values: z.input<typeof RequestSchema>): RequestRow =>
  Object.freeze(RequestSchema.parse(values));

/** What a request takes from its type. */
export interface TypeOf {
  id: string;
  name: string;
  icon: string;
  ownerId: string | null;
  fields: RequestRow["fields"];
  rules: RequestRow["rules"];
  after: RequestRow["after"];
}

const same = (a: ValuesOf, b: ValuesOf): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => (a[k] ?? "") === (b[k] ?? ""));

/** The steps as they are now, and all that follows from them. */
function withSteps(row: RequestRow, steps: StepValue[], now: Date): RequestRow {
  const status = statusOf(steps);
  const waitingIds = waitingOn(steps);
  return make({
    ...row,
    steps,
    status,
    waitingIds,
    askedIds: [...new Set([...row.askedIds, ...waitingIds])],
    closedAt: CLOSED.includes(status) ? (row.closedAt ?? now) : null,
    backById: null,
  });
}

export const Request = entity("Request", RequestSchema, {
  /** Whether it can still be written: before it is sent, or once a change was asked. */
  canEdit(row): boolean {
    return row.status === "draft" || row.status === "sent-back";
  },
  /** The answers of the form. */
  write(row, values: ValuesOf, files: readonly FileValue[]): RequestRow {
    if (!Request.canEdit(row))
      throw domainError("CONFLICT", "This request was sent: it can no longer be changed.");
    const facts = factsOf(row.fields, values);
    const title = titleFrom(row.typeName, row.fields, values);
    return make({ ...row, values: { ...values }, files: [...files], title, ...facts });
  },
  /**
   * Sends it on its way: `steps` are those of its rules. After a change, the approvals already
   * given count when no answer of the form changed; otherwise everyone is asked again.
   */
  send(row, sent: { num: string; steps: StepValue[]; before: ValuesOf; now: Date }): RequestRow {
    const keep = row.round > 0 && same(sent.before, row.values);
    const given = new Map(row.steps.map((s) => [s.id, s]));
    const steps = sent.steps.map((s) => {
      const old = given.get(s.id);
      return keep && old?.state === "done" ? old : s;
    });
    const open = { ...row, num: sent.num, round: row.round + 1, sentAt: row.sentAt ?? sent.now };
    return withSteps(make({ ...open, remindedAt: null }), advance(steps), sent.now);
  },
  /** An answer, then the next step. Unchanged when it was already written. */
  answer(row, lane: string, given: z.output<typeof Answer>, now: Date): RequestRow {
    if (row.status !== "waiting" && row.status !== "doing") return row;
    const steps = answer(row.steps, lane, given);
    if (JSON.stringify(steps) === JSON.stringify(row.steps)) return row;
    return withSteps(row, advance(steps), now);
  },
  /** The approver asks for a change: it goes back to the person, at the same step. */
  sendBack(row, byId: string): RequestRow {
    if (row.status !== "waiting") throw domainError("CONFLICT", "This request no longer waits.");
    return make({ ...row, status: "sent-back", waitingIds: [], backById: byId, dueAt: null });
  },
  withdraw(row, now: Date): RequestRow {
    if (row.status !== "waiting" && row.status !== "sent-back")
      throw domainError("CONFLICT", "This request is over: it cannot be withdrawn.");
    return make({ ...row, status: "withdrawn", waitingIds: [], dueAt: null, closedAt: now });
  },
  /** What this person has to answer or to do, if anything. */
  turn(row, personId: string) {
    return row.status === "waiting" || row.status === "doing"
      ? turnOf(row.steps, personId)
      : undefined;
  },
});

export function draftOf(type: TypeOf, by: { id: string; personId: string }): RequestRow {
  return make({
    id: by.id,
    num: null,
    typeId: type.id,
    typeName: type.name,
    icon: type.icon,
    title: type.name,
    byId: by.personId,
    ownerId: type.ownerId,
    status: "draft",
    amount: null,
    days: null,
    values: {},
    files: [],
    fields: type.fields,
    rules: type.rules,
    after: type.after,
    steps: [],
    waitingIds: [],
    askedIds: [],
    round: 0,
    sentAt: null,
    dueAt: null,
    remindedAt: null,
    closedAt: null,
    backById: null,
  });
}
