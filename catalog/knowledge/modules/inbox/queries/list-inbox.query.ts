import { query, z } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import type { readingsApi } from "../../readings/index.ts";
import { NoticeKind } from "../domain/entities/notice.entity.ts";

const Line = z.object({
  /** That of the notice; `read:`, `verify:` or `approve:` and an id for what is still to do. */
  id: z.string(),
  kind: z.union([NoticeKind, z.enum(["read", "verify", "approve"])]),
  page: z.object({ id: z.string(), title: z.string(), spaceId: z.string().nullable() }),
  /** Null when the page itself asks. */
  actorId: z.string().nullable(),
  commentId: z.string().nullable(),
  text: z.string(),
  at: z.date(),
  dueOn: z.string().nullable(),
  done: z.boolean(),
});
type LineRow = z.output<typeof Line>;

export const listInbox = query(
  {
    name: "inbox.list",
    description:
      "What waits for the person: pages to read, to approve or to check again, then mentions, answers and shares. `all` also gives what is done.",
    access: "read",
    input: z.object({ all: z.boolean().default(false) }),
    output: z.array(Line),
  },
  async ({ all }, { notices, modules }) => {
    const pages = modules.pages as ReturnType<(typeof pagesApi)["create"]>;
    const readings = modules.readings as ReturnType<(typeof readingsApi)["create"]>;
    const [asked, late, waiting, told] = [
      await readings.mine(),
      await pages.late(),
      await pages.waiting(),
      await notices.list({
        ...(all ? {} : { where: { doneAt: null } }),
        orderBy: { at: "desc" },
        limit: 200,
      }),
    ];
    // What is said in one thread is one line, its latest words: the reader shows the whole of it.
    const latest = told.filter(
      (n, i) => n.commentId === null || told.findIndex((x) => x.commentId === n.commentId) === i,
    );
    const ids = [...asked, ...latest].map((x) => x.pageId);
    const known = new Map((await pages.some([...new Set(ids)])).map((p) => [p.id, p]));
    const line = (page: { id: string; title: string; spaceId: string | null } | undefined) =>
      page && {
        page: { id: page.id, title: page.title, spaceId: page.spaceId },
        ...{ commentId: null, text: "", dueOn: null, done: false },
      };
    const lines: (LineRow | undefined)[] = [
      ...asked.map((r) => {
        const base = line(known.get(r.pageId));
        const { askedBy: actorId, askedAt: at, dueOn } = r;
        return base && { ...base, id: `read:${r.id}`, kind: "read" as const, actorId, at, dueOn };
      }),
      ...waiting.map((p) => ({
        ...line(p)!,
        ...{ id: `approve:${p.id}`, kind: "approve" as const },
        ...{ actorId: p.requestedBy, at: p.editedAt },
      })),
      ...late.map((p) => ({
        ...line(p)!,
        ...{ id: `verify:${p.id}`, kind: "verify" as const, actorId: null, at: p.verifiedUntil! },
      })),
      ...latest.map(({ id, kind, actorId, commentId, text, at, doneAt, pageId }) => {
        const base = line(known.get(pageId));
        return base && { ...base, id, kind, actorId, commentId, text, at, done: doneAt !== null };
      }),
    ];
    return lines.filter((l) => l !== undefined).sort((a, b) => b.at.getTime() - a.at.getTime());
  },
);
