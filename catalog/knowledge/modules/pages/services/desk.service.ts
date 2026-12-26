// What every action on a page shares: find it and check that it can be changed, save its text
// with its history, and tell the open screens and the people concerned.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { SpaceRow, spacesApi } from "../../spaces/index.ts";
import type { PageRow } from "../domain/entities/page.entity.ts";
import { Version, type VersionRow } from "../domain/entities/version.entity.ts";
import { PageContent, type PageText } from "../domain/value-objects/page-content.vo.ts";

export type Desk = ReturnType<(typeof desk)["create"]>;
type Spaces = ReturnType<(typeof spacesApi)["create"]>;
type Told = "mention" | "shared" | "asked" | "approved" | "returned";

export const desk = service("desk", (ctx: Context) => {
  const { pages, texts, versions, links, person, clock, ids, events, realtime } = ctx;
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
    /**
     * Saves the text of a page, whole. The history keeps one line for each piece of work: what
     * the same person writes without a pause goes into the line they started.
     */
    async write(
      page: PageRow,
      content: PageText,
      { revision, summary }: { revision?: number; summary?: string } = {},
    ): Promise<{ revision: number; editedAt: Date }> {
      const [text] = await texts.list({ where: { pageId: page.id } });
      if (!text) throw domainError("NOT_FOUND", `No text for the page ${page.id}.`);
      if (revision !== undefined && revision !== text.revision)
        throw domainError("CONFLICT", "Someone else changed this page. Read it again first.", {
          revision: text.revision,
        });
      const now = clock.now();
      await texts.update({
        ...text,
        text: PageContent.plain(content),
        content,
        revision: text.revision + 1,
      });
      await self.remember(page.id, text.content, content, now, summary);
      await self.link(page.id, content);
      await pages.patch(page.id, { editedAt: now, editedBy: person.id });
      const known = PageContent.people(text.content);
      const named = PageContent.people(content).filter((id) => !known.includes(id));
      self.tell("mention", page.id, named);
      // The menus do not show the text: only the page itself reads again.
      await realtime.publish("page", "changed", { by: person.id }, { key: page.id });
      return { revision: text.revision + 1, editedAt: now };
    },
    async remember(
      pageId: string,
      before: PageText,
      content: PageText,
      now: Date,
      summary?: string,
    ): Promise<void> {
      const recent = await versions.list({
        where: { pageId },
        orderBy: { number: "desc" },
        limit: 2,
      });
      const [last, earlier] = recent as [VersionRow?, VersionRow?];
      if (summary === undefined && last && earlier && Version.goesOn(last, person.id, now)) {
        await versions.patch(last.id, {
          content,
          savedAt: now,
          summary: PageContent.changeTo(earlier.content, content),
        });
        return;
      }
      await versions.insert({
        id: ids.next("vr"),
        pageId,
        number: (last?.number ?? 0) + 1,
        authorId: person.id,
        startedAt: now,
        savedAt: now,
        summary: summary ?? PageContent.changeTo(before, content),
        name: null,
        content,
      });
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
    tell(kind: Told, pageId: string, personIds: readonly string[], text = ""): void {
      const others = [...new Set(personIds)].filter((id) => id !== person.id);
      if (others.length > 0)
        events.emit("page.told", { kind, pageId, actorId: person.id, personIds: others, text });
    },
    /** The menus and lists read again, and so does this page where it is open. */
    async changed(id: string): Promise<void> {
      await realtime.publish("pages", "changed");
      await realtime.publish("page", "changed", { by: person.id }, { key: id });
    },
  };
  return self;
});
