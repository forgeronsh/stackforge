/** What becomes of a mail, recipient by recipient: the Rust host has the same in `mail_states.rs`. */
import type { MailStatus } from "@stackforge/contracts/host-api";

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
