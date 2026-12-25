// What an address given out by the app is about, written in its `thread`: an inbox (`in_1`), a
// ticket (`tk_1`), a side chat of a ticket (`tk_1/sd_1`).

/** The mailbox of the app that every address leads to: the one of the trigger `mail-came-in`. */
export const MAILBOX = "support";

export const ticketThread = (ticketId: string, sideId?: string): string =>
  sideId === undefined ? ticketId : `${ticketId}/${sideId}`;

export interface MailSubject {
  inboxId?: string;
  ticketId?: string;
  sideId?: string;
}

export function readThread(thread: string | undefined): MailSubject {
  if (thread === undefined) return {};
  if (thread.startsWith("in_")) return { inboxId: thread };
  const [ticketId = thread, sideId] = thread.split("/");
  return sideId === undefined ? { ticketId } : { ticketId, sideId };
}
