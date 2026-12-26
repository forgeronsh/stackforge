import { entity, z } from "@stackforge/sdk";

export const CommentBody = z.string().trim().min(1).max(5000);

/** Between which letters of the text the words are, as Yjs names a place: it follows them. */
export const Anchor = z.object({ start: z.string().max(300), end: z.string().max(300) });

const CommentSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  /** The comment it answers: a thread is one level deep. */
  threadId: z.string().nullable(),
  authorId: z.string(),
  /** Text, where [Name](person:<id>) names someone. */
  body: CommentBody,
  /** The words it is about: they stay readable once they are gone from the page. */
  quote: z.string().max(500).nullable(),
  letters: Anchor.nullable(),
  at: z.date(),
  editedAt: z.date().nullable(),
  settledAt: z.date().nullable(),
  settledBy: z.string().nullable(),
});

export type CommentRow = Readonly<z.output<typeof CommentSchema>>;

export const Comment = entity("Comment", CommentSchema, {
  /** The people the text names, once each. */
  people(_comment, body: string): string[] {
    return [...new Set([...body.matchAll(/\]\(person:([\w-]+)\)/g)].map((m) => m[1]!))];
  },
  /** The text as it is read, without what a name points at. */
  plain(_comment, body: string): string {
    return body.replaceAll(/\[@?([^\]]+)\]\(person:[\w-]+\)/g, "@$1");
  },
});
