import { query, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import { Person, type PersonRow } from "../domain/entities/person.entity.ts";
import { Profile, type ProfileRow } from "../domain/entities/profile.entity.ts";
import { Team } from "../domain/entities/team.entity.ts";

const Entry = Person.omit({ above: true, gone: true }).extend(
  Profile.omit({ id: true, personId: true }).shape,
);

export const overview = query(
  {
    name: "directory.overview",
    description:
      "The directory: the teams, everyone who works here or will, with their job, manager and how to reach them, and who is asking (me). Contracts and departures show for oneself, one's reports and HR only.",
    access: "read",
    input: z.object({}),
    output: z.object({
      today: z.string(),
      /** The file of who asks; null while HR has not linked their account. */
      me: z.string().nullable(),
      hr: z.boolean(),
      teams: z.array(Team),
      people: z.array(Entry),
    }),
  },
  async (_input, { org, teams, profiles, person, clock }) => {
    const rows: PersonRow[] = (await org.all()).filter((p: PersonRow) => !p.gone);
    const said = new Map<string, ProfileRow>();
    for await (const profile of profiles.each({})) said.set(profile.personId, profile);
    return {
      today: dayOf(clock.now()),
      me: rows.find((p) => p.memberId === person.id)?.id ?? null,
      hr: person.has("hr"),
      teams: await teams.list({ orderBy: { position: "asc" } }),
      people: rows
        .map(({ above: _above, gone: _gone, ...row }) => {
          const { id: _id, personId: _personId, ...profile } = said.get(row.id)!;
          return { ...row, ...profile };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
);
