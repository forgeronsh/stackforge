// What the pages do to records, with its toast and the way back.
import { plural } from "./format.ts";
import { go, useCrm, BASE } from "./store.tsx";
import type { Deal, Kind } from "./api.ts";
import type { InputOf } from "@stackforge/sdk/pages";

import type { editCompanies, editDeals, editPerson } from "../../modules/records/index.ts";

const TABLE = { deal: "deals", company: "companies", person: "people" } as const;
type DealSet = InputOf<typeof editDeals>["set"];
type CompanySet = InputOf<typeof editCompanies>["set"];
type PersonSet = InputOf<typeof editPerson>["set"];

export function useChanges() {
  const { act, say, stage, setup, setLosing } = useCrm();

  /** Into a stage, above `beforeId`. A deal that is lost asks why first. */
  const move = async (
    deals: readonly Deal[],
    stageId: string,
    beforeId: string | null = null,
    reason?: string,
  ) => {
    const to = stage(stageId);
    const entering = deals.filter((deal) => deal.stageId !== stageId);
    if (!to || deals.length === 0) return;
    if (to.end === "lost" && !reason && entering.length > 0) return setLosing({ deals, stageId });
    const ids = deals.map((deal) => deal.id);
    const set = {
      stageId,
      ...(entering.length > 0
        ? {
            days: 0,
            stalled: false,
            reason: reason ?? null,
            closedOn: to.end === null ? null : setup.today,
          }
        : {}),
    };
    const input = { ids, stageId, beforeId, ...(reason ? { reason } : {}) };
    const done = await act("records.moveDeals", input, { ids, set, before: beforeId });
    if (!done || entering.length === 0) return;
    const what = entering.length === 1 ? entering[0]!.name : plural(entering.length, "deal");
    const { entryIds } = done;
    say(
      to.end === null ? `${what} moved to ${to.name}` : `${what} ${to.end}`,
      entryIds.length ? () => act("records.undoMove", { entryIds }) : undefined,
    );
  };

  const trash = async (kind: Kind, records: readonly { id: string; name: string }[]) => {
    const ids = records.map((record) => record.id);
    const what =
      records.length === 1
        ? records[0]!.name
        : plural(ids.length, kind, kind === "deal" ? "deals" : TABLE[kind]);
    const input = { kind: TABLE[kind], ids };
    if (!(await act("records.trash", input, { ids, gone: true }))) return false;
    say(`${what} moved to the trash`, () => act("records.restore", input));
    return true;
  };

  /** From the page of a record: back to its list. */
  const trashHere = async (kind: Kind, record: { id: string; name: string }) => {
    if (await trash(kind, [record])) go(BASE[kind]);
  };

  return {
    move,
    trash,
    trashHere,
    editDeals: (ids: readonly string[], set: DealSet) =>
      act("records.editDeals", { ids: [...ids], set }, { ids, set }),
    editCompanies: (ids: readonly string[], set: CompanySet) =>
      act("records.editCompanies", { ids: [...ids], set }, { ids, set }),
    editPerson: (id: string, set: PersonSet) =>
      act("records.editPerson", { personId: id, set }, { ids: [id], set }),
    /** The owner of several records at once, from the bar of a selection. */
    give: async (kind: "deal" | "company", ids: readonly string[], ownerId: string, to: string) => {
      const name = kind === "deal" ? "records.editDeals" : "records.editCompanies";
      const set = { ownerId };
      const done = await act(name, { ids: [...ids], set }, { ids, set });
      if (done) say(`${plural(ids.length, kind, TABLE[kind])} given to ${to}`);
    },
  };
}
