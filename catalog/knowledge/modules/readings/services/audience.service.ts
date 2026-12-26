// The people a reading is for. The directory gives 50 of a team at once: past that, the page and
// the Inbox still ask everyone, only the messages stop there.
import { service, type Context } from "@stackforge/sdk";

import type { pagesApi } from "../../pages/index.ts";
import { readingAsked } from "../messages/reading-asked.message.ts";
import type { ReadingRow } from "../domain/entities/reading.entity.ts";

export type Audience = ReturnType<(typeof audience)["create"]>;

const MOST = 50;

export const audience = service("audience", (ctx: Context) => {
  const { directory, notify, person, receipts } = ctx;
  const self = {
    pages: () => ctx.modules.pages as ReturnType<(typeof pagesApi)["create"]>,
    /** How many people are asked; null for everyone, whom the directory does not count. */
    async size(subject: string): Promise<number | null> {
      if (subject === "everyone") return null;
      if (!subject.startsWith("team:")) return 1;
      const team = (await directory.teams()).find(({ id }) => `team:${id}` === subject);
      return team?.members ?? 0;
    },
    /** Those who have not read it, 50 at most, among those who open the page. */
    async left(reading: ReadingRow): Promise<string[]> {
      const { subject } = reading;
      const asked =
        subject === "everyone"
          ? await directory.search("", { limit: MOST })
          : subject.startsWith("team:")
            ? await directory.search("", { team: subject.slice(5), limit: MOST })
            : await directory.get([subject]);
      const done = await receipts.list({ where: { readingId: reading.id }, limit: 20_000 });
      const read = new Set(done.map((r) => r.personId));
      const rest = asked.filter((p) => !read.has(p.id));
      return self.pages().readers(
        reading.pageId,
        rest.map(({ id, teams }) => ({ id, teams: withTeam(teams ?? [], subject) })),
      );
    },
    async tell(reading: ReadingRow, title: string, again: boolean): Promise<number> {
      const people = (await self.left(reading)).filter((id) => id !== person.id);
      const by = person.name ?? "Someone";
      for (const id of people)
        await notify(id, readingAsked, {
          page: reading.pageId,
          title: title || "Untitled",
          by,
          again,
        });
      return people.length;
    },
  };
  return self;
});

/** Someone found through a team is in it, whatever the directory says of their teams. */
const withTeam = (teams: readonly string[], subject: string): string[] =>
  subject.startsWith("team:") ? [...new Set([...teams, subject.slice(5)])] : [...teams];
