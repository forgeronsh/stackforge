import type { Person } from "@stackforge/ui/pickers";

import type { PersonValue } from "../services/directory-book.service.ts";

/** People as the kit's picker lists them. */
export const peopleOptions = (people: readonly PersonValue[]): Person[] =>
  people.map((p) => ({
    id: p.id,
    name: p.name,
    ...(p.team ? { hint: p.team } : {}),
    ...(p.avatar ? { src: p.avatar } : {}),
  }));
