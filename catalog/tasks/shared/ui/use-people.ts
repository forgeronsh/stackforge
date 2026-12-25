// The people a page needs: the first of the Organization, and whoever its issues name.
import { useLauncher, useQuery } from "@stackforge/sdk/pages";

import type { listPeople } from "../../modules/teams/index.ts";
import { peopleOf, type People } from "./people.tsx";

export function usePeople(ids: readonly (string | null | undefined)[] = []): People {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
  const found = useQuery<typeof listPeople>("teams.people", { ids: wanted });
  const me = useLauncher()?.person;
  return peopleOf(found.data, me ? { id: me.id, name: me.name ?? me.email ?? "You" } : null);
}
