import { query, z } from "@stackforge/sdk";

import { Setup } from "../domain/entities/setup.entity.ts";
import { PersonView, type PersonValue } from "../services/directory-book.service.ts";

export const getSetup = query(
  {
    name: "types.setup",
    description:
      "The settings of Requests, for an admin: who holds each role, the manager of each team, the time to answer, with the teams and the people to choose from.",
    access: "admin",
    input: z.object({}),
    output: z.object({
      setup: Setup,
      teams: z.array(z.object({ id: z.string(), name: z.string(), members: z.int() })),
      people: z.array(PersonView),
    }),
  },
  async (_, { approvers, book, directory }) => {
    const [setup, teams] = await Promise.all([approvers.setup(), directory.teams()]);
    // The directory gives 50 people at a time: by team, a bigger Organization comes whole.
    const lists = await Promise.all([
      directory.search("", { limit: 50 }),
      ...teams.map((t) => directory.search("", { team: t.id, limit: 50 })),
    ]);
    const chosen = [
      ...Object.values(setup.managers as Record<string, string>),
      ...Object.values(setup.roles as Record<string, { people: string[] }>).flatMap(
        (r) => r.people,
      ),
    ];
    const people: PersonValue[] = await book.people([...lists.flat().map((p) => p.id), ...chosen]);
    return { setup, teams, people: people.sort((a, b) => a.name.localeCompare(b.name)) };
  },
);
