import { domainError, entity, z } from "@stackforge/sdk";

export const CommentBody = z.string().trim().min(1).max(50_000);

const CommentSchema = z.object({
  id: z.string(),
  issueId: z.string(),
  authorId: z.string(),
  body: CommentBody,
  /** A reply joins the thread of its parent; threads are one level deep. */
  parentId: z.string().nullable(),
  editedAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
});

export type CommentRow = Readonly<z.output<typeof CommentSchema>>;

const make = (values: z.input<typeof CommentSchema>): CommentRow =>
  Object.freeze(CommentSchema.parse(values));

/** A mention in Markdown: `[Ada](person:p_ada)`. */
const MENTION = /\]\(person:([A-Za-z0-9_-]+)\)/g;

export const Comment = entity("Comment", CommentSchema, {
  edit(comment, body: string, now: Date): CommentRow {
    if (comment.deletedAt) throw domainError("CONFLICT", "A deleted comment cannot change.");
    return make({ ...comment, body, editedAt: now });
  },
  /** Deleted, the comment keeps its place in the thread with no text. */
  remove(comment, now: Date): CommentRow {
    return comment.deletedAt ? comment : make({ ...comment, body: "(deleted)", deletedAt: now });
  },
  mentions(_comment, text: string): string[] {
    return [...new Set([...text.matchAll(MENTION)].map((m) => m[1]!))];
  },
});
