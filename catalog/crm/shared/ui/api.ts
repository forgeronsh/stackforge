// The queries and the actions that the pages call, by name, with their types.
import { useAction, useQuery, type InputOf, type ResultOf } from "@stackforge/sdk/pages";
import { useEffect, useRef } from "react";

import type * as Lists from "../../modules/lists/index.ts";
import type * as Pipeline from "../../modules/pipeline/index.ts";
import type * as Records from "../../modules/records/index.ts";

/** Every action of the app, by the name it is called with. */
export interface Actions {
  "lists.add": typeof Lists.addToList;
  "lists.move": typeof Lists.moveListed;
  "lists.note": typeof Lists.noteListed;
  "lists.remove": typeof Lists.removeFromList;
  "lists.removeView": typeof Lists.removeView;
  "lists.save": typeof Lists.saveList;
  "lists.saveView": typeof Lists.saveView;
  "lists.trash": typeof Lists.trashList;
  "pipeline.orderStages": typeof Pipeline.orderStages;
  "pipeline.saveSettings": typeof Pipeline.saveSettings;
  "pipeline.saveStage": typeof Pipeline.saveStage;
  "pipeline.setTarget": typeof Pipeline.setTarget;
  "records.addStep": typeof Records.addStep;
  "records.createCompany": typeof Records.createCompany;
  "records.createDeal": typeof Records.createDeal;
  "records.createIssue": typeof Records.createIssue;
  "records.createPerson": typeof Records.createPerson;
  "records.defineField": typeof Records.defineField;
  "records.editCompanies": typeof Records.editCompanies;
  "records.editDeals": typeof Records.editDeals;
  "records.editField": typeof Records.editField;
  "records.editPerson": typeof Records.editPerson;
  "records.editStep": typeof Records.editStep;
  "records.finishStep": typeof Records.finishStep;
  "records.importCompanies": typeof Records.importCompanies;
  "records.moveDeals": typeof Records.moveDeals;
  "records.removeField": typeof Records.removeField;
  "records.removeStage": typeof Records.removeStage;
  "records.restore": typeof Records.restoreRecords;
  "records.restoreStage": typeof Records.restoreStage;
  "records.trash": typeof Records.trashRecords;
  "records.undoMove": typeof Records.undoMove;
  "records.write": typeof Records.writeEntry;
}
export type ActionName = keyof Actions;
export type Call = <N extends ActionName>(
  name: N,
  input: InputOf<Actions[N]>,
) => Promise<ResultOf<Actions[N]>>;

const NAMES = [
  "lists.add",
  "lists.move",
  "lists.note",
  "lists.remove",
  "lists.removeView",
  "lists.save",
  "lists.saveView",
  "lists.trash",
  "pipeline.orderStages",
  "pipeline.saveSettings",
  "pipeline.saveStage",
  "pipeline.setTarget",
  "records.addStep",
  "records.createCompany",
  "records.createDeal",
  "records.createIssue",
  "records.createPerson",
  "records.defineField",
  "records.editCompanies",
  "records.editDeals",
  "records.editField",
  "records.editPerson",
  "records.editStep",
  "records.finishStep",
  "records.importCompanies",
  "records.moveDeals",
  "records.removeField",
  "records.removeStage",
  "records.restore",
  "records.restoreStage",
  "records.trash",
  "records.undoMove",
  "records.write",
] as const satisfies readonly ActionName[];

/** Calls any action; the queries on screen read again after it. */
export function useCall(): Call {
  // A fixed list: the same hooks, in the same order, at every render.
  const runs = new Map<string, (input: never) => Promise<unknown>>(
    NAMES.map((name) => [name, useAction<Actions[typeof name]>(name).run]),
  );
  const latest = useRef(runs);
  useEffect(() => {
    latest.current = runs;
  });
  const call = useRef((name: string, input: never) => latest.current.get(name)!(input));
  return call.current as Call;
}

/** The last answers: a page opened again shows what it knew while it reads. */
const known = new Map<string, unknown>();
const MOST_KNOWN = 200;

export interface Cached<T> {
  data: T | undefined;
  /** The answer is for another input: the one asked for is on its way. */
  stale: boolean;
  error: Error | undefined;
}

/** A query of the CRM, read again when anyone changes something. */
export function useCached<D>(name: string, input: InputOf<D>): Cached<ResultOf<D>> {
  const query = useQuery<D>(name, input, { live: "crm" });
  const key = `${name} ${JSON.stringify(input)}`;
  const held = useRef<{ key: string; data: ResultOf<D> } | null>(null);
  // An answer that just came is the one of the input asked last: the others were dropped.
  if (query.data !== undefined && query.data !== held.current?.data) {
    held.current = { key, data: query.data };
    if (known.size >= MOST_KNOWN) known.clear();
    known.set(key, query.data);
  }
  const fresh = held.current?.key === key ? held.current.data : known.get(key);
  return {
    data: (fresh ?? held.current?.data) as ResultOf<D> | undefined,
    stale: fresh === undefined,
    error: query.error,
  };
}

export type Setup = ResultOf<typeof Pipeline.getSetup>;
export type Stage = Setup["stages"][number];
export type Fields = ResultOf<typeof Records.listFields>;
export type Field = Fields["deals"][number];
export type Deal = ResultOf<typeof Records.listDeals>["rows"][number];
export type Company = ResultOf<typeof Records.listCompanies>["rows"][number];
export type Person = ResultOf<typeof Records.listPeople>["rows"][number];
export type RecordData = NonNullable<ResultOf<typeof Records.getRecord>>;
export type Entry = RecordData["entries"][number];
export type Step = RecordData["steps"][number];
export type Today = ResultOf<typeof Records.getToday>;
export type ListsData = ResultOf<typeof Lists.getLists>;
export type CompanyList = ListsData["lists"][number];
export type View = ListsData["views"][number];

/** What a page is about: a deal, a company or a person. */
export type Kind = "deal" | "company" | "person";
export interface Target {
  kind: Kind;
  id: string;
}
