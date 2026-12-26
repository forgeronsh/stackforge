import { entity, z } from "@stackforge/sdk";

export const NoticeKind = z.enum([
  "mention",
  "reply",
  "comment",
  "access",
  "shared",
  "approved",
  "returned",
]);
export type NoticeKindValue = z.output<typeof NoticeKind>;

const NoticeSchema = z.object({
  id: z.string(),
  personId: z.string(),
  kind: NoticeKind,
  pageId: z.string(),
  actorId: z.string(),
  /** The first comment of the thread it is about. */
  commentId: z.string().nullable(),
  text: z.string().max(500),
  at: z.date(),
  doneAt: z.date().nullable(),
});

export type NoticeRow = Readonly<z.output<typeof NoticeSchema>>;

const SAYS: Record<NoticeKindValue, string> = {
  mention: "mentions you in",
  reply: "answers you on",
  comment: "comments",
  access: "asks to open",
  shared: "shares with you",
  approved: "said yes to",
  returned: "sends back",
};

export const Notice = entity("Notice", NoticeSchema, {
  /** `Léa mentions you in Returns`. */
  line(_notice, kind: NoticeKindValue, who: string, title: string): string {
    return `${who} ${SAYS[kind]} ${title === "" ? "an untitled page" : title}`;
  },
});
