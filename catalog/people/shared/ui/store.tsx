// What every page of People knows: who asks, the directory, who is away today and what waits.
// The rights are the server's: what is not here, the person may not read.
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { Toaster, useToast } from "@stackforge/ui/overlays";
import { useAction, useQuery, type InputOf, type ResultOf } from "@stackforge/sdk/pages";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

import type { listChanges, overview } from "../../modules/directory/index.ts";
import type { listDocuments } from "../../modules/documents/index.ts";
import type { listJourneys } from "../../modules/journeys/index.ts";
import type { calendar, ofPerson, toDecide } from "../../modules/timeoff/index.ts";
import { dayOf } from "../days.ts";
import { AskDialog, type Wish } from "./ask-dialog.tsx";
import { ChangeDialog, type Planned } from "./change-dialog.tsx";

export type Entry = ResultOf<typeof overview>["people"][number];
export type Team = ResultOf<typeof overview>["teams"][number];
export type Journey = ResultOf<typeof listJourneys>[number];
export type CalendarLeave = ResultOf<typeof calendar>["leaves"][number];
export type OwnLeave = ResultOf<typeof ofPerson>["leaves"][number];

const kept = new Map<string, unknown>();

/** `useQuery` that shows what it last read at once, so that going from a page to another is calm. */
export function useData<D>(name: string, input?: InputOf<D>) {
  const { data, error } = useQuery<D>(name, input);
  const key = `${name} ${JSON.stringify(input ?? {})}`;
  useEffect(() => {
    if (data !== undefined) kept.set(key, data);
  }, [data, key]);
  return { data: data ?? (kept.get(key) as ResultOf<D> | undefined), error };
}

function useStore() {
  const directory = useData<typeof overview>("directory.overview", {});
  const today = directory.data?.today ?? dayOf(new Date());
  const now = useData<typeof calendar>("timeoff.calendar", { from: today, to: today }).data;
  const mine = useData<typeof ofPerson>("timeoff.of", {}).data;
  const waiting = useData<typeof toDecide>("timeoff.toDecide", {}).data ?? [];
  const documents = useData<typeof listDocuments>("documents.list", {}).data;
  const journeys = useData<typeof listJourneys>("journeys.list", {}).data ?? [];
  const changes = useData<typeof listChanges>("directory.changes", {}).data ?? [];
  const [wish, ask] = useState<Wish | null>(null);
  const [planned, change] = useState<Planned | null>(null);
  const toast = useToast();

  const people = useMemo(
    () => new Map((directory.data?.people ?? []).map((p) => [p.id, p])),
    [directory.data],
  );
  const me = people.get(directory.data?.me ?? "") ?? null;
  const hr = directory.data?.hr ?? false;

  /** Whether the person who looks is above someone. */
  const above = (id: string): boolean => {
    const seen = new Set<string>();
    let next = people.get(id)?.managerId ?? null;
    while (next !== null && !seen.has(next)) {
      if (next === me?.id) return true;
      seen.add(next);
      next = people.get(next)?.managerId ?? null;
    }
    return false;
  };

  return {
    error: directory.data === undefined ? directory.error : undefined,
    ready: directory.data !== undefined,
    today,
    me,
    hr,
    people,
    teams: directory.data?.teams ?? [],
    list: directory.data?.people ?? [],
    manager: me !== null && [...people.values()].some((p) => p.managerId === me.id),
    /** Those who work here, those who will start apart. */
    here: (directory.data?.people ?? []).filter((p) => p.startOn <= today),
    team: (id: string | null) => directory.data?.teams.find((t) => t.id === id)?.name ?? "",
    reports: (id: string) => [...people.values()].filter((p) => p.managerId === id),
    above,
    close: (id: string) => id === me?.id || hr || above(id),
    away: (now?.leaves ?? []).filter((l) => l.state === "approved"),
    holidays: now?.holidays ?? {},
    mine,
    waiting,
    documents,
    journeys,
    changes,
    wish,
    ask,
    planned,
    change,
    say: (title: string, description?: string, undo?: () => void) => {
      const id: string = toast.add({
        title,
        ...(description === undefined ? {} : { description }),
        ...(undo === undefined
          ? {}
          : {
              actionProps: {
                children: "Undo",
                onClick: () => {
                  toast.close(id);
                  undo();
                },
              },
            }),
      });
    },
    refused: (error: unknown) =>
      void toast.add({
        type: "danger",
        title: "It did not work",
        description: error instanceof Error ? error.message : String(error),
      }),
  };
}

const StoreContext = createContext<ReturnType<typeof useStore> | null>(null);

export function useApp() {
  const store = useContext(StoreContext);
  if (store === null) throw new Error("A page of People is drawn by inPeople().");
  return store;
}

/** An action that says so when it is refused; `then` runs once it is done. */
export function useRun<D>(name: string) {
  const { run, pending } = useAction<D>(name);
  const { refused } = useApp();
  return {
    pending,
    run: (input: InputOf<D>, then?: (result: ResultOf<D>) => void): void =>
      void run(input).then((result) => then?.(result), refused),
  };
}

function Store({ children }: { children: ReactNode }) {
  const store = useStore();
  if (!store.ready)
    return (
      <div className="pp-wait">
        {store.error ? (
          <p className="pp-error">{store.error.message}</p>
        ) : (
          <PixelLoader label="Loading" />
        )}
      </div>
    );
  return (
    <StoreContext value={store}>
      {children}
      {store.wish ? <AskDialog wish={store.wish} /> : null}
      {store.planned ? <ChangeDialog planned={store.planned} /> : null}
    </StoreContext>
  );
}

/** A page, with around it the toasts, what People knows and the two dialogs opened from anywhere. */
export const inPeople = (Body: ComponentType) =>
  function InPeople() {
    return (
      <Toaster>
        <Store>
          <Body />
        </Store>
      </Toaster>
    );
  };
