// What the activity keeps of an email received: who wrote, and what they wrote.

/** The parts of a mail received that the activity reads. */
export interface Incoming {
  from: { email: string; name?: string };
  text: string;
  reply: string;
  attachments: readonly { filename: string; inlineId?: string }[];
}

/** Someone the CRM does not know: their name with the address, to add them from it. */
export const senderOf = ({ from }: Pick<Incoming, "from">): string =>
  (from.name?.trim() ? `${from.name.trim()} (${from.email})` : from.email).slice(0, 300);

/** The words without the conversation quoted under them, and the names of the files left out. */
export function wordsOf({ reply, text, attachments }: Incoming): string {
  const files = attachments.filter((file) => file.inlineId === undefined).map((f) => f.filename);
  const note = files.length === 0 ? "" : `Files not kept in the CRM: ${files.join(", ")}`;
  const words = (reply.trim() || text.trim()).slice(0, 90_000);
  return [words, note.slice(0, 9_000)].filter(Boolean).join("\n\n") || "(An empty email)";
}
