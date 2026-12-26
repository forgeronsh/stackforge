import { domainError, entity, z } from "@stackforge/sdk";

export const TICKET_STATES = ["open", "waiting", "snoozed", "solved"] as const;
export const CHANNELS = ["email", "phone", "form", "person", "app"] as const;

const TicketSchema = z.object({
  id: z.string(),
  /** What people say out loud: #2291. */
  number: z.int().min(1),
  subject: z.string().trim().min(1).max(300),
  inboxId: z.string(),
  contactId: z.string(),
  customerId: z.string().nullable(),
  /** open: ours to answer. waiting: the customer's turn. snoozed: back later. solved: done. */
  state: z.enum(TICKET_STATES),
  assigneeId: z.string().nullable(),
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: z.int().min(0).max(4),
  labelIds: z.array(z.string()).max(20),
  channel: z.enum(CHANNELS),
  openedAt: z.date(),
  /** The last message, theirs or ours. */
  lastAt: z.date(),
  /** Their last message: what a person has read is compared with it. */
  lastInAt: z.date().nullable(),
  /** Their oldest message without an answer, and when it must have one. */
  askedAt: z.date().nullable(),
  replyDue: z.date().nullable(),
  firstReplyAt: z.date().nullable(),
  /** Since when we wait for them. */
  waitingSince: z.date().nullable(),
  /** Null while snoozed: until they write. */
  snoozedUntil: z.date().nullable(),
  solvedAt: z.date().nullable(),
  spam: z.boolean(),
  mergedIntoId: z.string().nullable(),
  issue: z.object({ key: z.string().max(40), title: z.string().max(500) }).nullable(),
  /** Rules about time that already ran since the last message: each runs once. */
  ruled: z.array(z.string()),
  /** Goes up with every change: an undo only follows its own change. */
  rev: z.int().min(0),
});

export type TicketRow = Readonly<z.output<typeof TicketSchema>>;
export type TicketState = TicketRow["state"];

const make = (values: z.input<typeof TicketSchema>): TicketRow =>
  Object.freeze(TicketSchema.parse(values));

export type NewTicket = Pick<
  TicketRow,
  | "id"
  | "number"
  | "subject"
  | "inboxId"
  | "contactId"
  | "customerId"
  | "assigneeId"
  | "channel"
  | "openedAt"
>;

/** A ticket as it starts: open, nothing said yet. */
export const newTicket = (given: NewTicket): TicketRow =>
  make({
    ...given,
    state: "open",
    priority: 0,
    labelIds: [],
    lastAt: given.openedAt,
    lastInAt: null,
    askedAt: null,
    replyDue: null,
    firstReplyAt: null,
    waitingSince: null,
    snoozedUntil: null,
    solvedAt: null,
    spam: false,
    mergedIntoId: null,
    issue: null,
    ruled: [],
    rev: 0,
  });

const living = (ticket: TicketRow): TicketRow => {
  if (ticket.mergedIntoId !== null)
    throw domainError("CONFLICT", `#${ticket.number} was merged into another ticket.`);
  return ticket;
};

export const Ticket = entity("Ticket", TicketSchema, {
  /** The customer wrote: the ticket is open, whatever it was. The oldest question keeps its hour. */
  asked: (ticket, at: Date, due: Date): TicketRow =>
    make({
      ...living(ticket),
      state: "open",
      spam: false,
      askedAt: ticket.askedAt ?? at,
      replyDue: ticket.replyDue ?? due,
      lastAt: at,
      lastInAt: at,
      waitingSince: null,
      snoozedUntil: null,
      solvedAt: null,
      ruled: [],
    }),
  /** We answered: it is the customer's turn. */
  answered: (ticket, at: Date): TicketRow =>
    make({
      ...living(ticket),
      state: "waiting",
      askedAt: null,
      replyDue: null,
      firstReplyAt: ticket.firstReplyAt ?? at,
      lastAt: at,
      waitingSince: at,
      snoozedUntil: null,
      solvedAt: null,
      ruled: [],
    }),
  /** The answer did not leave after all: their question waits again, with the hour it had. */
  unanswered: (ticket, due: Date | null, wasFirst: boolean): TicketRow =>
    make({
      ...ticket,
      state: "open",
      askedAt: ticket.lastInAt,
      replyDue: ticket.lastInAt === null ? null : due,
      firstReplyAt: wasFirst ? null : ticket.firstReplyAt,
      waitingSince: null,
      solvedAt: null,
    }),
  snooze(ticket, until: Date | null, now: Date): TicketRow {
    if (until !== null && until <= now)
      throw domainError("INVALID_INPUT", "Snooze a ticket until a moment to come.");
    return make({ ...living(ticket), state: "snoozed", snoozedUntil: until, solvedAt: null });
  },
  solve: (ticket, at: Date): TicketRow =>
    make({
      ...living(ticket),
      state: "solved",
      askedAt: null,
      replyDue: null,
      waitingSince: null,
      snoozedUntil: null,
      solvedAt: at,
    }),
  /** Back to the queue, by a person or because the snooze ended. */
  reopen: (ticket): TicketRow =>
    make({
      ...living(ticket),
      state: "open",
      spam: false,
      snoozedUntil: null,
      solvedAt: null,
      waitingSince: null,
    }),
  /** Takes in another ticket: the older question decides when the reply is due. */
  absorb(ticket, other: TicketRow): TicketRow {
    const older = <K extends "askedAt" | "replyDue">(key: K): Date | null => {
      const [a, b] = [living(ticket)[key], living(other)[key]];
      return a === null || (b !== null && b < a) ? b : a;
    };
    const lastInAt = [ticket.lastInAt, other.lastInAt].reduce((a, b) =>
      a === null || (b !== null && b > a) ? b : a,
    );
    const asks = other.askedAt !== null && ticket.state !== "open";
    return make({
      ...ticket,
      ...(asks ? { state: "open", waitingSince: null, snoozedUntil: null, solvedAt: null } : {}),
      askedAt: older("askedAt"),
      replyDue: older("replyDue"),
      lastInAt,
      lastAt: other.lastAt > ticket.lastAt ? other.lastAt : ticket.lastAt,
      labelIds: [...new Set([...ticket.labelIds, ...other.labelIds])].slice(0, 20),
    });
  },
  /** How long the customer waited for this answer, and whether it came in time. */
  waited(
    ticket,
    at: Date,
    minutes: (from: Date, to: Date) => number,
  ): { waited: number | null; onTime: boolean | null; first: boolean } {
    if (ticket.askedAt === null) return { waited: null, onTime: null, first: false };
    return {
      waited: Math.round(minutes(ticket.askedAt, at)),
      onTime: ticket.replyDue === null || at <= ticket.replyDue,
      first: ticket.firstReplyAt === null,
    };
  },
});
