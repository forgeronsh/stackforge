// What every action on a page shares: find it and check that it can be changed, save its text
// with its history, and tell the open screens and the people concerned.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { SpaceRow, spacesApi } from "../../spaces/index.ts";
import type { PageRow } from "../domain/entities/page.entity.ts";
import { Version, type VersionRow } from "../domain/entities/version.entity.ts";
import {
  PageContent,
  asRich,
  withLastLine,
  type PageText,
} from "../domain/value-objects/page-content.vo.ts";
import { pageBody } from "../texts/page-body.ts";

export type Desk = ReturnType<(typeof desk)["create"]>;
type Spaces = ReturnType<(typeof spacesApi)["create"]>;
type TextRow = { id: string; content: PageText; revision: number };
type Told = "mention" | "shared" | "asked" | "approved" | "returned";

/** A page may stay open on a screen this long. */
const OPEN_DAYS = 3;
/** One run holds a thousand writes. */
const MOST_OPEN = 900;

export const desk = service("desk", (ctx: Context) => {
  const { pages, texts, versions, links, visits, person, clock, ids, events, realtime, logger } =
    ctx;
  const spaces = (): Spaces => ctx.modules.spaces as Spaces;

  const self = {
    spaces,
    /** A page this person writes; `NOT_FOUND` when they do not open it. */
    async writable(id: string): Promise<PageRow> {
      const page = await pages.get(id);
      const rights = await pages.rights([id]);
      if (rights[id]?.write !== true)
        throw domainError("FORBIDDEN", "You can read this page, not change it.");
      return page;
    },
    /** The same, for what a page is to others: someone it is only shared with does not decide it. */
    async governed(id: string): Promise<PageRow> {
      const page = await self.writable(id);
      const rights = await pages.rights([id]);
      if (rights[id]?.delete !== true)
        throw domainError("FORBIDDEN", "Only those who write in its space decide this.");
      return page;
    },
    /** The same, for what a lock holds back: the text, the title. */
    async unlocked(id: string): Promise<PageRow> {
      const page = await self.writable(id);
      if (page.locked)
        throw domainError("CONFLICT", "This page is locked. Unlock it to change it.");
      return page;
    },
    async spaceOf(page: PageRow): Promise<SpaceRow | null> {
      return page.spaceId === null ? null : spaces().space(page.spaceId);
    },
    async textOf(id: string): Promise<TextRow> {
      const [text] = await texts.list({ where: { pageId: id } });
      if (!text) throw domainError("NOT_FOUND", `No text for the page ${id}.`);
      return text;
    },
    /** What the page says where it is open; null when nobody opened it since it was made. */
    async live(id: string): Promise<PageText | null> {
      const found = PageContent.safeParse(await pageBody.json(ctx, id));
      return found.success ? found.data : null;
    },
    /** Replaces the text of a page, whole, also where it is open. */
    async write(
      page: PageRow,
      content: PageText,
      { revision, summary }: { revision?: number; summary?: string } = {},
    ): Promise<{ revision: number; editedAt: Date }> {
      let text = await self.textOf(page.id);
      if (revision !== undefined && revision !== text.revision)
        throw domainError("CONFLICT", "Someone else changed this page. Read it again first.", {
          revision: text.revision,
        });
      const live = await self.live(page.id);
      // Nobody opened it yet: the text starts from what is kept.
      if ((await pageBody.json(ctx, page.id)) === null)
        return self.keep(page.id, text, content, [person.id], { summary });
      if (live !== null && !PageContent.isSame(live, text.content)) {
        if (revision !== undefined)
          throw domainError(
            "CONFLICT",
            "Someone is writing this page right now. Read it again in a few seconds.",
            { revision: text.revision },
          );
        // The last words written stay in the history.
        await self.keep(page.id, text, live, [person.id], { open: true });
        text = await self.textOf(page.id);
      }
      await pageBody.write(ctx, page.id, asRich(withLastLine(content)));
      const written = (await self.live(page.id)) ?? content;
      return self.keep(page.id, text, written, [person.id], { summary });
    },
    /** Keeps what these people wrote together in the page since the last time. */
    async follow(id: string, people: readonly string[]): Promise<void> {
      const text = await self.textOf(id);
      const live = await self.live(id);
      if (live === null)
        logger.warn("The text of a page is not one its editor writes: it is not kept.", { id });
      else if (people.length > 0 && !PageContent.isSame(live, text.content))
        await self.keep(id, text, live, people, { open: true });
    },
    /** Saves a text with its history, for the search and for those who read it later. */
    async keep(
      id: string,
      text: TextRow,
      content: PageText,
      people: readonly string[],
      { summary, open = false }: { summary?: string | undefined; open?: boolean } = {},
    ): Promise<{ revision: number; editedAt: Date }> {
      const now = clock.now();
      const revision = text.revision + 1;
      await texts.patch(text.id, { text: PageContent.plain(content), content, revision });
      await self.remember(id, text.content, content, people, now, { summary, open });
      await self.link(id, content);
      await pages.patch(id, { editedAt: now, editedBy: people.at(-1)! });
      const known = PageContent.people(text.content);
      const named = PageContent.people(content).filter((one) => !known.includes(one));
      self.tell("mention", id, named, "", people);
      // The menus do not show the text: only the page itself reads again.
      await realtime.publish("page", "changed", { by: people.at(-1)! }, { key: id });
      return { revision, editedAt: now };
    },
    /**
     * The history keeps one line for each piece of work: what the same people write without a
     * pause, or together, goes into the line they started.
     */
    async remember(
      pageId: string,
      before: PageText,
      content: PageText,
      people: readonly string[],
      now: Date,
      { summary, open }: { summary: string | undefined; open: boolean },
    ): Promise<void> {
      const recent = await versions.list({
        where: { pageId },
        orderBy: { number: "desc" },
        limit: 2,
      });
      const [last, earlier] = recent as [VersionRow?, VersionRow?];
      if (summary === undefined && last && earlier && Version.goesOn(last, people, now, open)) {
        await versions.patch(last.id, {
          content,
          savedAt: now,
          withIds: Version.joinedBy(last, people),
          summary: PageContent.changeTo(earlier.content, content),
        });
        return;
      }
      await versions.insert({
        id: ids.next("vr"),
        pageId,
        number: (last?.number ?? 0) + 1,
        authorId: people[0]!,
        withIds: people.slice(1),
        startedAt: now,
        savedAt: now,
        summary: summary ?? PageContent.changeTo(before, content),
        name: null,
        content,
      });
    },
    /**
     * Those who have the text of a page open are asked again whether they may. `where` finds the
     * pages by their visits: the ones nobody opened lately are on no screen.
     */
    async recheck(
      where: { pageId: string } | { pageId: { in: string[] } } | { page: { spaceId: string } },
    ): Promise<void> {
      const since = clock.daysAgo(OPEN_DAYS);
      const seen = await visits.list({
        where: { AND: [where, { lastAt: { gte: since } }] },
        orderBy: { lastAt: "desc" },
        limit: 5000,
      });
      const open = [...new Set(seen.map((visit) => visit.pageId))].slice(0, MOST_OPEN);
      for (const id of open) await pageBody.recheck(ctx, id);
    },
    /** Keeps what the page names. A page its author does not open stays named, never added. */
    async link(fromId: string, content: PageText): Promise<void> {
      const named = PageContent.pages(content).filter((id) => id !== fromId);
      const kept = await links.list({ where: { fromId } });
      const gone = kept.filter((l) => !named.includes(l.toId)).map((l) => l.id);
      if (gone.length > 0) await links.deleteMany({ where: { id: { in: gone } } });
      const fresh = named.filter((id) => !kept.some((l) => l.toId === id));
      if (fresh.length === 0) return;
      const there = await pages.list({ where: { id: { in: fresh } }, limit: fresh.length });
      await links.insertMany(there.map(({ id }) => ({ id: ids.next("ln"), fromId, toId: id })));
    },
    tell(
      kind: Told,
      pageId: string,
      personIds: readonly string[],
      text = "",
      by: readonly string[] = [person.id],
    ): void {
      const others = [...new Set(personIds)].filter((id) => !by.includes(id));
      if (others.length > 0)
        events.emit("page.told", { kind, pageId, actorId: by.at(-1)!, personIds: others, text });
    },
    /** The menus and lists read again, and so does this page where it is open. */
    async changed(id: string): Promise<void> {
      await realtime.publish("pages", "changed");
      await realtime.publish("page", "changed", { by: person.id }, { key: id });
    },
  };
  return self;
});
