// What the actions and the workflow do to a request: find it, write an answer on it, tell the
// people concerned. The run and the actions may write the same answer: the second changes nothing.
import { domainError, service, type Context, type z } from "@stackforge/sdk";

import { euro, type Answer, type Approvers } from "../../../shared/flow/flow.ts";
import type { PersonValue, RequestTypeRow } from "../../types/index.ts";
import { Request, type RequestRow } from "../domain/entities/request.entity.ts";
import { requestAsk } from "../messages/request-ask.message.ts";
import { requestNews } from "../messages/request-news.message.ts";

export interface TypesApi {
  get(id: string): Promise<RequestTypeRow>;
  all(): Promise<RequestTypeRow[]>;
  approvers(requesterId: string, ownerId: string | null): Promise<Approvers>;
  dueFrom(at: Date): Promise<Date>;
  people(ids: readonly string[]): Promise<PersonValue[]>;
}

export const runKey = (row: Pick<RequestRow, "id" | "round">): string => `${row.id}.${row.round}`;

export const desk = service("desk", (ctx: Context) => {
  const { authorize, clock, ids, modules, notes, notify, realtime, requests } = ctx;
  const types = modules.types as TypesApi;

  const nameOf = async (id: string): Promise<string> => (await types.people([id]))[0]!.name;
  const line = (row: RequestRow): string =>
    [row.num, row.title, row.amount === null ? null : euro(row.amount)].filter(Boolean).join(", ");
  const tell = async (to: readonly string[], row: RequestRow, title: string, body?: string) => {
    for (const id of new Set(to))
      await notify(id, requestNews, {
        id: row.id,
        title: title.slice(0, 200),
        body: (body ?? line(row)).slice(0, 1000),
      });
  };

  /** Tells those a request now waits for, and the person who asked how it goes. */
  const news = async (before: RequestRow | null, row: RequestRow): Promise<void> => {
    const already = before?.status === "sent-back" ? [] : (before?.waitingIds ?? []);
    const fresh = row.waitingIds.filter((id) => !already.includes(id));
    if (fresh.length > 0) {
      if (row.status === "doing") await tell(fresh, row, `Yours to do: ${row.title}`);
      else {
        const title = `${await nameOf(row.byId)} asks for your approval`.slice(0, 200);
        for (const id of new Set(fresh))
          await notify(id, requestAsk, { title, body: line(row).slice(0, 1000) });
      }
    }
    const wasWaiting = before?.status === "waiting";
    if (row.status === "declined" && wasWaiting) {
      const no = row.steps.flatMap((s) => s.lanes).find((l) => l.state === "declined");
      const said = no?.answers.find((a) => !a.ok);
      const by = said ? await nameOf(said.by) : "Someone";
      const why = said?.note ? `${line(row)}\n${by}: ${said.note}` : line(row);
      await tell([row.byId], row, `Declined: ${row.title}`, why);
    }
    if ((row.status === "approved" || row.status === "doing") && wasWaiting) {
      await tell([row.byId], row, `Approved: ${row.title}`);
      const who = await types.approvers(row.byId, row.ownerId);
      for (const after of row.after)
        if (after.kind === "tell") await tell(who[after.who], row, `${after.text}: ${row.title}`);
    }
    if (row.status === "approved" && before?.status === "doing")
      await tell([row.byId], row, `Done: ${row.title}`);
  };

  return {
    types,
    tell,
    nameOf,
    news,
    /** The request, or NOT_FOUND: who may not see it does not learn that it exists. */
    async readable(id: string): Promise<RequestRow> {
      const row = (await requests.find(id)) as RequestRow | null;
      try {
        if (row) authorize("request.read", row);
      } catch {
        throw domainError("NOT_FOUND", "This request does not exist.");
      }
      if (!row) throw domainError("NOT_FOUND", "This request does not exist.");
      return row;
    },
    async owned(id: string): Promise<RequestRow> {
      const row = await this.readable(id);
      authorize("request.own", row);
      return row;
    },
    /** Saves a request that moved, tells who must know, and refreshes the pages. */
    async move(before: RequestRow | null, next: RequestRow): Promise<RequestRow> {
      const waits = next.status === "waiting" || next.status === "doing";
      const asked = next.waitingIds.some((id) => !before?.waitingIds.includes(id));
      const dueAt = waits ? (asked ? await types.dueFrom(clock.now()) : next.dueAt) : null;
      const saved: RequestRow = await requests.save({ ...next, dueAt });
      await news(before, saved);
      await realtime.publish("requests", "moved", {});
      return saved;
    },
    /** Writes an answer; the same one again changes nothing. */
    async record(id: string, lane: string, given: z.output<typeof Answer>): Promise<RequestRow> {
      const row: RequestRow = await requests.get(id);
      const next = Request.answer(row, lane, given, clock.now());
      return next === row ? row : this.move(row, next);
    },
    async note(row: RequestRow, text: string, kind: "comment" | "event"): Promise<void> {
      const byId = ctx.person.id;
      await notes.insert({
        id: ids.next("nt"),
        requestId: row.id,
        byId,
        text,
        kind,
        at: clock.now(),
      });
    },
  };
});
