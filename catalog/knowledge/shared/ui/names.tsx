// Who is who: a mark asks for a person by id, the ids of one drawing travel together, and a name
// known once stays known. Never an id on the screen.
import { query, useLauncher } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { useSyncExternalStore } from "react";

import type { searchPeople } from "../../modules/people/index.ts";

export interface PersonName {
  id: string;
  name: string;
  avatar: string | null;
}
interface Found {
  id: string;
  name: string | null;
  avatar: string | null;
}

const known = new Map<string, PersonName>();
const asked = new Set<string>();
let next: string[] = [];
let version = 0;
const listeners = new Set<() => void>();

export function keepNames(found: readonly Found[]): PersonName[] {
  const named = found.map((p) => ({ ...p, name: p.name ?? "Unnamed member" }));
  for (const person of named) known.set(person.id, person);
  version += 1;
  for (const listener of listeners) listener();
  return named;
}

async function ask(): Promise<void> {
  const ids = next.splice(0, 100);
  if (next.length > 0) void ask();
  try {
    keepNames(await query<typeof searchPeople>("people.search", { ids }));
  } catch {
    // Asked again by the next page that shows them.
    for (const id of ids) asked.delete(id);
  }
}

function find(id: string): PersonName | undefined {
  if (!known.has(id) && !asked.has(id)) {
    asked.add(id);
    next.push(id);
    if (next.length === 1) queueMicrotask(() => void ask());
  }
  return known.get(id);
}

export interface Names {
  me: string | null;
  find: (id: string) => PersonName | undefined;
  /** Their name, or `Someone` for who left or is still being asked for. */
  name: (id: string | null) => string;
  /** The first word of it. */
  first: (id: string | null) => string;
}

export function useNames(): Names {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  const person = useLauncher()?.person;
  const name = (id: string | null): string => {
    if (id === null) return "Someone";
    const found = find(id);
    // Someone who gave no name knows their own address.
    if (id === person?.id) return person.name ?? person.email ?? "You";
    return found?.name ?? "Someone";
  };
  return { me: person?.id ?? null, find, name, first: (id) => name(id).split(" ")[0]! };
}

/** A person's face. */
export function Face({ id, size = 20 }: { id: string; size?: number }) {
  const names = useNames();
  const name = names.name(id);
  const src = names.find(id)?.avatar;
  return <Avatar name={name} size={size} title={name} {...(src ? { src } : {})} />;
}
