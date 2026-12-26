import { entity, z } from "@stackforge/sdk";

export const MessageText = z.string().trim().min(1).max(50_000);

/** A file of a conversation; the bytes are in the app's files, under `key`. */
export const MessageFile = z.object({
  key: z.string().max(500),
  name: z.string().min(1).max(200),
  size: z.int().min(0),
  type: z.string().max(200),
});
export type MessageFileValue = z.output<typeof MessageFile>;

const MessageSchema = z.object({
  id: z.string(),
  ticketId: z.string(),
  /** in: the customer. out: us, to them. note: the team only. side: someone else. event: a fact. */
  kind: z.enum(["in", "out", "note", "side", "event"]),
  /** A person of the Organization; null for the customer and for the desk itself. */
  authorId: z.string().nullable(),
  text: MessageText,
  files: z.array(MessageFile).max(10),
  at: z.date(),
  /** A mail leaves at this time; until then it can be called back. */
  sendAt: z.date().nullable(),
  sentAt: z.date().nullable(),
  /** The mail it left or came in. */
  mailId: z.string().nullable(),
  /** Who a side chat is with: an address, or a person of the Organization. */
  side: z
    .object({
      id: z.string(),
      name: z.string().max(200),
      email: z.email().nullable(),
      personId: z.string().nullable(),
    })
    .nullable(),
  /** People called in with @. */
  mentionIds: z.array(z.string()).max(20),
  /** For an answer: the working minutes the customer waited, whether it was in time. */
  waited: z.number().nullable(),
  onTime: z.boolean().nullable(),
  first: z.boolean(),
  /** The customer it answered, for the figures. */
  customerId: z.string().nullable(),
});

export type MessageRow = Readonly<z.output<typeof MessageSchema>>;

/** Whether these files are more than one mail can carry, 10 MB together. */
export const tooHeavy = (files: readonly MessageFileValue[]): boolean =>
  files.reduce((sum, f) => sum + f.size, 0) > 10 * 1024 * 1024;

export const Message = entity("Message", MessageSchema, {
  /** Whether it is on its way: written, not gone yet. */
  pending: (message): boolean => message.sendAt !== null && message.sentAt === null,
});

/** What most messages leave empty. */
export const PLAIN = {
  authorId: null,
  files: [],
  sendAt: null,
  sentAt: null,
  mailId: null,
  side: null,
  mentionIds: [],
  waited: null,
  onTime: null,
  first: false,
  customerId: null,
};
