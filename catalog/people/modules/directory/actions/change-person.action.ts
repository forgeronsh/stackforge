import { action, domainError, z } from "@stackforge/sdk";

import { DAY_PATTERN, dayOf } from "../../../shared/days.ts";
import { Change, ChangeField, type ChangeRow } from "../domain/entities/change.entity.ts";
import { Contract, PersonFields } from "../domain/entities/person.entity.ts";

export const changePerson = action(
  {
    name: "directory.changePerson",
    description:
      "Change the job title, team, manager, place, contract or work time of someone, today or on a day to come. Until that day nothing moves.",
    access: "hr",
    input: z.object({
      personId: z.string(),
      field: ChangeField,
      to: z.string().trim().max(120).nullable(),
      on: z.string().regex(DAY_PATTERN),
    }),
    output: Change,
  },
  async ({ personId, field, to, on }, { people, teams, changes, org, ids, clock }) => {
    const person = await people.get(personId, { with: { team: true, manager: true } });
    const today = dayOf(clock.now());
    if (on < today)
      throw domainError("CONFLICT", "A change is for today or a day to come, not for the past.");
    const label = async (value: string | null): Promise<string> => {
      if (value === null || value === "") return "None";
      if (field === "teamId") return (await teams.get(value)).name;
      if (field === "managerId") return (await people.get(value)).name;
      return value;
    };
    if (field === "managerId") await org.checkManager(personId, to);
    if (field === "contract") Contract.nullable().parse(to);
    if (field === "title") PersonFields.shape.title.min(1).parse(to);
    const change: ChangeRow = Change.create({
      id: ids.next("ch"),
      personId,
      field,
      to,
      fromLabel: await label(person[field]),
      toLabel: await label(to),
      on,
      state: "planned",
    });
    await changes.insert(change);
    if (Change.isDue(change, today)) await org.apply(change);
    return changes.get(change.id);
  },
);
