// The structure of the company: who is above whom, and what writes in a person's file.
import { domainError, service, type Context, type z } from "@stackforge/sdk";

import { Change, type ChangeRow } from "../domain/entities/change.entity.ts";
import {
  chainOf,
  Person,
  type PersonFields,
  type PersonRow,
} from "../domain/entities/person.entity.ts";
import { emptyProfile } from "../domain/entities/profile.entity.ts";

export type NewPerson = z.input<typeof PersonFields> & { memberId?: string | null };

export const org = service("org", ({ people, profiles, changes, ids }: Context) => {
  const all = async (): Promise<PersonRow[]> => {
    const rows: PersonRow[] = [];
    for await (const row of people.each({})) rows.push(row);
    return rows;
  };

  /** Writes again the managers above each person, after a manager or an account changed. */
  const rebuild = async (): Promise<void> => {
    const rows = await all();
    const managers = new Map(rows.map((p) => [p.id, p.managerId]));
    const accounts = new Map(rows.map((p) => [p.id, p.memberId]));
    for (const person of rows) {
      const above = chainOf(person.id, managers)
        .map((id) => accounts.get(id) ?? null)
        .filter((id): id is string => id !== null);
      if (above.join() !== person.above.join()) await people.patch(person.id, { above });
    }
  };

  return {
    all,
    rebuild,
    /** Someone new, with an empty profile. */
    add: async (values: NewPerson): Promise<PersonRow> => {
      const person = Person.create({
        memberId: null,
        ...values,
        id: ids.next("pe"),
        above: [],
        leaveOn: null,
        gone: false,
      });
      await people.insert(person);
      await profiles.insert(emptyProfile(person.id));
      await rebuild();
      return people.get(person.id);
    },
    /** Nobody is above themselves, even through others. */
    checkManager: async (personId: string, managerId: string | null): Promise<void> => {
      if (managerId === null) return;
      const rows = await all();
      const managers = new Map(rows.map((p) => [p.id, p.managerId]));
      if (!managers.has(managerId)) throw domainError("NOT_FOUND", "This manager does not exist.");
      if (managerId === personId || chainOf(managerId, managers).includes(personId))
        throw domainError(
          "CONFLICT",
          "Someone cannot be above themselves: choose another manager.",
        );
    },
    /** Writes a change in the file, today. */
    apply: async (change: ChangeRow): Promise<void> => {
      await people.patch(change.personId, Change.patch(change));
      await changes.save({ ...change, state: "applied" });
      if (change.field === "managerId") await rebuild();
    },
  };
});
