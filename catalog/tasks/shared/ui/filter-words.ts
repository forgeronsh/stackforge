// A filter said in a few words, for the list of views: "Urgent or High, Ada, OPS".
import type { IssueConditionsValue } from "../../modules/views/index.ts";
import type { Catalog } from "./catalog.ts";
import { NONE, PRIORITIES, shortDay } from "./model.ts";
import type { People } from "./people.tsx";

const FAMILIES: Record<string, string> = {
  triage: "Triage",
  backlog: "Backlog",
  unstarted: "To do",
  started: "In progress",
  completed: "Done",
  canceled: "Canceled",
  duplicate: "Duplicate",
};

export function filterWords(
  filter: IssueConditionsValue & { any?: readonly unknown[] | undefined },
  catalog: Pick<Catalog, "teams" | "statuses" | "labels" | "projects">,
  people: Pick<People, "name">,
  teamId: string | null,
): string {
  const named = (all: readonly { id: string; name: string }[], none: string) => (id: string) =>
    id === NONE ? none : (all.find((x) => x.id === id)?.name ?? "Removed");
  const person = (id: string) => (id === "me" ? "Me" : id === NONE ? "Nobody" : people.name(id));
  const either = <T>(values: readonly T[] | undefined, say: (value: T) => string) =>
    values ? [[...new Set(values.map(say))].join(" or ")] : [];
  // Every status that is open, or nearly all of them, says nothing: only a choice is told.
  const families = filter.families && filter.families.length < 4 ? filter.families : undefined;
  const words = [
    ...either(
      teamId ? [teamId] : filter.teamIds,
      (id) => catalog.teams.find((t) => t.id === id)?.name ?? "Another team",
    ),
    ...either(filter.priorities, (p) => PRIORITIES[p] ?? ""),
    ...either(filter.statusIds, named(catalog.statuses, "")),
    ...either(families, (f) => FAMILIES[f] ?? f),
    ...either(filter.assigneeIds, person),
    ...either(filter.creatorIds, (id) => `Created by ${person(id)}`),
    ...(filter.subscriberId ? [`Followed by ${person(filter.subscriberId)}`] : []),
    ...either(filter.labelIds ?? filter.allLabelIds, named(catalog.labels, "No label")),
    ...either(filter.projectIds, named(catalog.projects, "No project")),
    ...(filter.cycleIds?.includes("current") ? ["Current cycle"] : []),
    ...(filter.dueBefore ? [`Due before ${shortDay(filter.dueBefore)}`] : []),
    ...(filter.dueAfter ? [`Due after ${shortDay(filter.dueAfter)}`] : []),
    ...(filter.staleDays ? [`Quiet for ${filter.staleDays} days`] : []),
    ...(filter.search ? [`"${filter.search}"`] : []),
    ...(filter.any?.length ? ["more conditions"] : []),
  ];
  return words.length > 0 ? words.join(", ") : "Every issue";
}
