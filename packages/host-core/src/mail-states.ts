/** What becomes of a mail, recipient by recipient: the Rust host has the same in `mail_states.rs`. */
import type { MailStatus } from "@stackforge/contracts/host-api";
import type { MailTrigger } from "@stackforge/contracts/manifest";

import type { Start } from "./work.ts";

/** What the provider, or a test, says of a mail that left. */
export interface MailNews {
  status: MailStatus;
  /** The recipient concerned; all of them when absent. */
  email?: string | undefined;
  /** What the recipient's server or the provider said. */
  reason?: string | null | undefined;
}

/**
 * How far along each status is. News come late, twice and out of order: one never takes a mail
 * back. A complaint comes after a delivery; `sent` and `delayed` may follow each other.
 */
const STAGE: Record<MailStatus, number> = {
  queued: 0,
  captured: 0,
  sent: 1,
  delayed: 1,
  delivered: 2,
  failed: 3,
  blocked: 3,
  bounced: 3,
  complained: 4,
};

export const mailMoves = (from: MailStatus, to: MailStatus): boolean =>
  from !== to && STAGE[to] >= STAGE[from] && !(STAGE[from] === 3 && STAGE[to] === 3);

/** What a trigger of `on.mailStatus` is given: one recipient of one mail. */
interface MailMove {
  id: string;
  tag: string | null;
  thread: string | null;
  /** As the app named them: a person of the Organization, or an address. */
  recipient: { email: string } | { person: string };
  status: MailStatus;
  reason: string | null;
  at: string;
}

/** A move not noted yet: `row` is the recipient in the host's own table. */
export interface MailChange {
  row: number;
  /** For the host alone: an app never learns the address of a person it wrote to. */
  email: string;
  move: MailMove;
}

/**
 * The runs these moves start, by the triggers of the app. Started before the moves are noted:
 * a host that stops in between starts them once more, which their keys make the same ones.
 */
export const mailRuns = (
  triggers: Readonly<Record<string, MailTrigger>>,
  changes: readonly MailChange[],
): Start[] =>
  Object.entries(triggers).flatMap(([name, on]) =>
    changes
      .filter(
        ({ move }) =>
          on.on === "status" &&
          (on.status as readonly string[]).includes(move.status) &&
          (on.tag === undefined || on.tag === move.tag),
      )
      .map(({ row, move }) => ({
        id: crypto.randomUUID(),
        kind: "mail" as const,
        name,
        key: `${move.id}:${row}:${move.status}`,
        input: { ...move },
      })),
  );

/** Why a mail does not leave for an address of the Organization's blocked list. */
export const MAIL_BLOCKED =
  "This address refused a mail before, or its owner reported one as spam.";
/** Why it does not leave for the others, when nobody is left in `to`. */
export const MAIL_NOBODY = "None of the addresses in `to` may be written to.";

/** Whether nobody may write to an address again after this: it does not exist, or complained. */
export const mailBlocks = (status: MailStatus): status is "bounced" | "complained" =>
  status === "bounced" || status === "complained";

/** Most in need of attention first: the status shown for a mail of several recipients. */
const ATTENTION: MailStatus[] = [
  "complained",
  "bounced",
  "failed",
  "blocked",
  "delayed",
  "queued",
  "captured",
  "sent",
  "delivered",
];

export const overallStatus = (all: MailStatus[]): MailStatus =>
  ATTENTION.find((status) => all.includes(status)) ?? "queued";
