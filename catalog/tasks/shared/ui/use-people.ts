// The people a page needs: the first of the Organization, and whoever its issues name. Those met
// once stay known, so a name never blinks from one page to the next.
import { useLauncher } from "@stackforge/sdk/pages";

import type { listPeople } from "../../modules/teams/index.ts";
import { peopleOf, type Found, type People } from "./people.tsx";
import { useRead } from "./read.ts";

const known = new Map<string, Found>();

export function usePeople(ids: readonly (string | null | undefined)[] = []): People {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
  const found = useRead<typeof listPeople>("teams.people", { ids: wanted });
  for (const person of found.data ?? []) known.set(person.id, person);
  const me = useLauncher()?.person;
  return peopleOf(
    [...known.values()],
    me ? { id: me.id, name: me.name ?? me.email ?? "You" } : null,
  );
}
