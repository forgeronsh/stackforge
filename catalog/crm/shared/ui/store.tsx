// What every page of the CRM shares: the setup, the lists, who is who, what the person may do,
// and one way to change something: drawn at once, said in a toast, undone from it.
import { navigate, useLauncher, type InputOf, type ResultOf } from "@stackforge/sdk/pages";
import { useToast } from "@stackforge/ui/overlays";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { getLists } from "../../modules/lists/index.ts";
import type { getSetup } from "../../modules/pipeline/index.ts";
import type { getToday, listFields, listTeam } from "../../modules/records/index.ts";
import { mayChangeDeal, mayManage } from "../domain/rights.ts";
import {
  useCached,
  useCall,
  type ActionName,
  type Actions,
  type Deal,
  type Fields,
  type ListsData,
  type Setup,
  type Stage,
} from "./api.ts";
import { money } from "./format.ts";
import { patched, type Patch } from "./patches.ts";
import { usePages, type Pages } from "./use-pages.ts";

export type Creating =
  | { kind: "deal"; stageId?: string; company?: { id: string; name: string } }
  | { kind: "company" }
  | {
      kind: "person";
      company?: { id: string; name: string };
      deal?: { id: string; personIds: readonly string[] };
    }
  | { kind: "list" };

export interface Colleague {
  id: string;
  name: string;
  src?: string;
}

export interface Crm {
  setup: Setup;
  fields: Fields;
  lists: ListsData["lists"];
  views: ListsData["views"];
  team: readonly Colleague[];
  /** What the nav counts beside Today. */
  waiting: number;
  /** The address of the person, when the front door knows it. */
  email: string | null;
  who(id: string | null): Colleague | null;
  stage(id: string): Stage | undefined;
  money(amount: number): string;
  can: { write: boolean; manage: boolean; settings: boolean; deal(deal: Deal): boolean };
  /** Runs an action; what `patch` says shows at once. Undefined when it was refused. */
  act<N extends ActionName>(
    name: N,
    input: InputOf<Actions[N]>,
    patch?: Omit<Patch, "ids"> & { ids: readonly string[] },
  ): Promise<ResultOf<Actions[N]> | undefined>;
  /** Says what was done; `undo` takes it back. */
  say(title: string, undo?: () => unknown): void;
  /** The rows with what the person just changed. */
  live<T extends { id: string }>(rows: readonly T[]): T[];
  creating: Creating | null;
  setCreating(what: Creating | null): void;
  /** The deals being marked as lost, while the reason is asked. */
  losing: { deals: readonly Deal[]; stageId: string } | null;
  setLosing(what: Crm["losing"]): void;
  /** The records of the list a page was opened from: what Previous and Next follow. */
  trail: readonly string[];
  setTrail(ids: readonly string[]): void;
  pages: Pages;
}

const Context = createContext<Crm | null>(null);
export const useCrm = (): Crm => {
  const crm = useContext(Context);
  if (crm === null) throw new Error("useCrm is called outside of Store.");
  return crm;
};

/** An answer lands after the action: what it says replaces the patch by then. */
const SETTLED_MS = 1500;

function useChanges() {
  const call = useCall();
  const toast = useToast();
  const [patches, setPatches] = useState<readonly Patch[]>([]);
  const drop = (patch: Patch) => setPatches((all) => all.filter((p) => p !== patch));
  const act: Crm["act"] = async (name, input, change) => {
    const patch = change ? { ...change, ids: new Set(change.ids) } : undefined;
    if (patch) setPatches((all) => [...all, patch]);
    try {
      const result = await call(name, input);
      if (patch) setTimeout(() => drop(patch), SETTLED_MS);
      return result;
    } catch (error) {
      if (patch) drop(patch);
      const title = error instanceof Error ? error.message : "This could not be saved.";
      toast.add({ title, type: "danger" });
      return undefined;
    }
  };
  const say: Crm["say"] = (title, undo) => {
    const onClick = () => {
      setPatches([]);
      toast.close(id);
      void undo?.();
    };
    const id: string = toast.add({
      title,
      type: "success",
      ...(undo ? { actionProps: { children: "Undo", onClick } } : {}),
    });
  };
  return {
    act,
    say,
    live: <T extends { id: string }>(rows: readonly T[]) => patched(rows, patches),
  };
}

/** The colleagues, with those that a record names and the first list leaves out. */
function useTeam(me: { id: string; name: string | null } | null) {
  const [ids, setIds] = useState<string[]>([]);
  const found = useCached<typeof listTeam>("records.team", { ids });
  const missing = useRef(new Set<string>());
  return useMemo(() => {
    const team = (found.data ?? []).map(({ id, name, avatar }) => ({
      id,
      name: name ?? (id === me?.id ? me.name : null) ?? "Unnamed member",
      ...(avatar === null ? {} : { src: avatar }),
    }));
    const byId = new Map<string, Colleague>(team.map((p) => [p.id, p]));
    const who = (id: string | null): Colleague | null => {
      if (id === null) return null;
      const person = byId.get(id);
      if (person) return person;
      if (found.data && !ids.includes(id) && !missing.current.has(id)) {
        missing.current.add(id);
        setTimeout(() => setIds([...missing.current]), 0);
      }
      return { id, name: "Someone" };
    };
    return { team, who };
  }, [found.data, ids, me?.id, me?.name]);
}

export function Store({ children, wait }: { children: ReactNode; wait: (e?: Error) => ReactNode }) {
  const launcher = useLauncher();
  const setup = useCached<typeof getSetup>("pipeline.setup", {});
  const fields = useCached<typeof listFields>("records.fields", {});
  const lists = useCached<typeof getLists>("lists.all", {});
  const today = useCached<typeof getToday>("records.today", {});
  const changes = useChanges();
  const [creating, setCreating] = useState<Creating | null>(null);
  const [losing, setLosing] = useState<Crm["losing"]>(null);
  const [trail, setTrail] = useState<readonly string[]>([]);
  const pages = usePages();
  const me = setup.data?.me;
  const people = useTeam(me ? { id: me.id, name: launcher?.person.name ?? null } : null);

  if (!setup.data || !fields.data || !lists.data)
    return wait(setup.error ?? fields.error ?? lists.error);
  const { stages, settings } = setup.data;
  const { id, writes, manager } = setup.data.me;
  const due = (today.data?.steps ?? []).filter(
    (s) => s.dueOn !== null && s.dueOn <= setup.data!.today,
  );
  const crm: Crm = {
    ...changes,
    ...people,
    setup: { ...setup.data, stages: changes.live(stages) },
    fields: fields.data,
    lists: lists.data.lists,
    views: lists.data.views,
    waiting: due.length + (today.data?.waiting.length ?? 0),
    email: launcher?.person.email ?? null,
    stage: (id) => stages.find((s) => s.id === id),
    money: (amount) => money(amount, settings.currency),
    can: {
      write: writes,
      manage: writes && mayManage({ id, manager }, settings.manage),
      settings: manager,
      deal: (deal) => writes && mayChangeDeal({ id, manager }, settings.changeDeals, deal.ownerId),
    },
    creating,
    setCreating,
    losing,
    setLosing,
    trail,
    setTrail,
    pages,
  };
  return <Context value={crm}>{children}</Context>;
}

export const BASE = { deal: "/deals", company: "/companies", person: "/people" } as const;
export const go = (to: string): void => navigate(to);
