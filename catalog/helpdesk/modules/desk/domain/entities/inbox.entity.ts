import { entity, z } from "@stackforge/sdk";

const InboxSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  /** Where the customers answer: put as the reply address of every mail. */
  address: z.email().max(254),
  /** Added under each reply. */
  signature: z.string().trim().max(2_000),
  position: z.int().min(0),
});

export type InboxRow = Readonly<z.output<typeof InboxSchema>>;

export const Inbox = entity("Inbox", InboxSchema, {
  /** What the customer receives: the reply, then the signature. */
  signed: (inbox, text: string): string =>
    inbox.signature === "" ? text : `${text}\n\n${inbox.signature}`,
});
