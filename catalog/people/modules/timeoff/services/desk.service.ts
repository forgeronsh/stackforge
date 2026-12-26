// Books a time off: the same checks whoever asks, and whatever the kind.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { DirectoryApi, PersonRow } from "../../directory/index.ts";
import { costOf, Leave, type KindValue, type LeaveRow } from "../domain/entities/leave.entity.ts";
import type { Left } from "./ledger.service.ts";

interface Wish {
  personId: string;
  kind: KindValue;
  from: string;
  to: string;
  half: boolean;
  note: string | null;
  state: "waiting" | "approved";
}

export const desk = service("desk", ({ leaves, ledger, ids, modules, person }: Context) => {
  const directory = modules.directory as DirectoryApi;
  return {
    /** The person a request is for: who acts, or someone else when HR writes it for them. */
    whose: async (personId?: string): Promise<PersonRow> => {
      const me = await directory.me();
      if (personId !== undefined && personId !== me?.id) {
        if (!person.has("hr"))
          throw domainError("FORBIDDEN", "Only HR writes the time off of someone else.");
        return directory.person(personId);
      }
      if (me === null)
        throw domainError("CONFLICT", "You are not in the directory yet: ask HR to add you.");
      return me;
    },
    book: async (wish: Wish): Promise<LeaveRow> => {
      const { personId, from, to, kind } = wish;
      if (to < from) throw domainError("CONFLICT", "The last day is before the first.");
      const half = wish.half && from === to;
      const { region, counting } = await ledger.rules();
      const days = costOf(from, to, half, region);
      if (days === 0) throw domainError("CONFLICT", "There is no working day in these dates.");
      const [clash]: LeaveRow[] = await leaves.list({
        where: {
          personId,
          state: { in: ["waiting", "approved"] },
          from: { lte: to },
          to: { gte: from },
        },
        limit: 1,
      });
      if (clash !== undefined)
        throw domainError("CONFLICT", `There is already a time off on ${clash.from}.`);
      if (counting && (kind === "paid" || kind === "rtt")) {
        const left: Left = await ledger.left(personId);
        if (left[kind] < days)
          throw domainError("CONFLICT", `Days asked: ${days}. Days left: ${left[kind]}.`);
      }
      return leaves.insert(
        Leave.create({
          id: ids.next("lv"),
          personId,
          kind,
          from,
          to,
          half,
          days,
          state: wish.state,
          note: wish.note,
          decidedBy: null,
          answer: null,
          certificateKey: null,
          before: null,
          cancelledAt: null,
        }),
      );
    },
  };
});
