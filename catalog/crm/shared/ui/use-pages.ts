// How the person looks at the deals, the companies and the people: the view, its filters and the
// layout. Kept while they go to a record and back; the layout, also for the next time.
import type { FilterValues } from "@stackforge/ui/blocks/app-view";
import { useState } from "react";

import type { FilterField, FilterValue } from "../domain/filters.ts";

export type ListPage = "deals" | "companies" | "people";
export interface PageState {
  view: string;
  filters: FilterValues;
}
export interface Pages {
  of(page: ListPage): PageState;
  set(page: ListPage, state: PageState): void;
  layout: "board" | "list";
  hidden: readonly string[];
  /** The layout of the deals and the columns that are left out. */
  setDisplay(layout: "board" | "list", hidden: readonly string[]): void;
}

const KEY = "crm.display";
const DEFAULT = { layout: "board" as "board" | "list", hidden: ["source"] as readonly string[] };

function stored(): typeof DEFAULT {
  try {
    const { layout, hidden } = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      layout: layout === "list" ? "list" : "board",
      hidden: Array.isArray(hidden) ? hidden.map(String) : DEFAULT.hidden,
    };
  } catch {
    return DEFAULT;
  }
}

export function usePages(): Pages {
  const [states, setStates] = useState<Partial<Record<ListPage, PageState>>>({});
  const [display, setDisplay] = useState(stored);
  return {
    ...display,
    of: (page) => states[page] ?? { view: "all", filters: {} },
    set: (page, state) => setStates((all) => ({ ...all, [page]: state })),
    setDisplay: (layout, hidden) => {
      setDisplay({ layout, hidden });
      try {
        localStorage.setItem(KEY, JSON.stringify({ layout, hidden }));
      } catch {
        // A browser that keeps nothing: the choice holds until the page is closed.
      }
    },
  };
}

/** The filters as the queries take them. */
export const toFilters = (values: FilterValues): FilterValue[] =>
  Object.entries(values).flatMap(([field, list]) =>
    list.map((value) => ({ field: field as FilterField, value })),
  );

/** The filters of a view as the page draws them. */
export function toValues(filters: readonly { field: string; value: string }[]): FilterValues {
  const values: Record<string, string[]> = {};
  for (const { field, value } of filters) (values[field] ??= []).push(value);
  return values;
}
