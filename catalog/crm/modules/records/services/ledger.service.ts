// What the actions on records share: the rights, the activity, the date of the last exchange,
// and telling the pages on screen that something changed.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { PipelineApi } from "../../pipeline/index.ts";
import { Entry, EXCHANGES, type EntryRow } from "../domain/entities/entry.entity.ts";
import type { DealRow } from "../domain/entities/deal.entity.ts";

type NewEntry = Pick<EntryRow, "kind" | "companyId"> & Partial<EntryRow>;

export interface Ledger {
  pipeline: PipelineApi;
  changed(): Promise<void>;
  /** Refuses who may not import, export and delete. */
  mayManage(): Promise<void>;
  /** The deals, all there and all this person's to change. */
  dealsToChange(ids: readonly string[]): Promise<DealRow[]>;
  /** One line of activity, by the person who acts. An exchange dates the last one. */
  write(entry: NewEntry): Promise<EntryRow>;
  /** Takes lines of activity back. */
  erase(entries: readonly EntryRow[]): Promise<void>;
}

export const ledger = service("ledger", (ctx: Context): Ledger => {
  const { activity, companies, people, deals, ids, clock, person, authorize, realtime } = ctx;
  const pipeline = ctx.modules["pipeline"] as PipelineApi;

  /** The last exchange, read again in the activity. */
  const date = async (companyId: string, personIds: readonly string[]) => {
    const last = async (where: object) =>
      (
        await activity.list({
          where: { companyId, kind: { in: EXCHANGES }, ...where },
          orderBy: { at: "desc" },
          limit: 1,
        })
      )[0]?.at ?? null;
    await companies.patch(companyId, { lastAt: await last({}) });
    for (const id of personIds)
      if (await people.find(id))
        await people.patch(id, { lastAt: await last({ personIds: { has: id } }) });
  };

  return {
    pipeline,
    changed: () => realtime.publish("crm", "changed"),
    async mayManage() {
      authorize("record.manage", (await pipeline.settings()).manage);
    },
    async dealsToChange(wanted) {
      const found = (await deals.list({ where: { id: { in: [...wanted] } } })) as DealRow[];
      if (found.length < new Set(wanted).size)
        throw domainError("NOT_FOUND", "A deal was deleted meanwhile.");
      const { changeDeals: rule } = await pipeline.settings();
      for (const { ownerId } of found) authorize("deal.change", { ownerId, rule });
      return found;
    },
    async write(entry) {
      const row = Entry.create({
        id: ids.next("en"),
        dealId: null,
        personIds: [],
        authorId: person?.id ?? null,
        at: clock.now(),
        title: null,
        body: null,
        fromStage: null,
        toStage: null,
        sender: null,
        unproven: false,
        waiting: false,
        mailId: null,
        mailIssue: null,
        before: null,
        ...entry,
      });
      await activity.insert(row);
      if (Entry.isExchange(row)) await date(row.companyId, row.personIds);
      return row;
    },
    async erase(entries) {
      for (const entry of entries) {
        await activity.delete(entry.id, { forever: true });
        if (Entry.isExchange(entry)) await date(entry.companyId, entry.personIds);
      }
    },
  };
});
