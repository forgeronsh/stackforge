// Puts what someone did in the Inbox of those it concerns, and in the bell of Stackforge. One
// line per person, the most telling kept, and only to those who open the page.
import { service, type Context } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { Notice, type NoticeKindValue } from "../domain/entities/notice.entity.ts";
import { pageNews } from "../messages/page-news.message.ts";

export type Deliver = ReturnType<(typeof deliver)["create"]>;

interface Happening {
  pageId: string;
  actorId: string;
  text: string;
  commentId?: string;
}

export const deliver = service("deliver", (ctx: Context) => {
  const { notices, directory, notify, ids, clock } = ctx;
  return async (
    { pageId, actorId, text, commentId }: Happening,
    lines: readonly (readonly [personId: string, kind: NoticeKindValue])[],
  ): Promise<void> => {
    const kinds = new Map<string, NoticeKindValue>();
    for (const [personId, kind] of lines)
      if (personId !== actorId && !kinds.has(personId)) kinds.set(personId, kind);
    if (kinds.size === 0) return;
    const pages = ctx.modules.pages as ReturnType<(typeof pagesApi)["create"]>;
    const people = await directory.get([...kinds.keys()].slice(0, 99).concat(actorId));
    const told = await pages.readers(
      pageId,
      people.filter((p) => kinds.has(p.id)).map(({ id, teams }) => ({ id, teams: teams ?? [] })),
    );
    const { title } = await pages.page(pageId);
    const actor = people.find((p) => p.id === actorId);
    const who = actor && actor.name !== actorId ? actor.name : "Someone";
    for (const personId of told) {
      const kind = kinds.get(personId)!;
      const notice = await notices.insert(
        Notice.create({
          id: ids.next("nt"),
          personId,
          kind,
          pageId,
          actorId,
          commentId: commentId ?? null,
          text: text.slice(0, 500),
          at: clock.now(),
          doneAt: null,
        }),
      );
      await notify(personId, pageNews, {
        line: Notice.line(notice, kind, who, title),
        text,
        page: pageId,
      });
    }
  };
});
