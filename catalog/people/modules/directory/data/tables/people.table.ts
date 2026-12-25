import { one, table } from "@stackforge/sdk";

import { Person } from "../../domain/entities/person.entity.ts";

export const people = table(
  "people",
  {
    description: "Everyone who works here, will, or did.",
    row: Person,
    people: { memberId: "about", above: "mention" },
    unique: [["memberId"]],
    relations: {
      team: one("teams", { by: "teamId", onDelete: "setNull" }),
      manager: one("people", { by: "managerId", onDelete: "setNull" }),
    },
    history: true,
  },
  {
    read: () => true,
    write: ({ person }) => person.has("hr"),
    // The contract and a departure: the person, the managers above them and HR.
    fields: {
      contract: {
        read: ({ person }) =>
          person.has("hr") || { OR: [{ memberId: person.id }, { above: { has: person.id } }] },
      },
      contractEndOn: {
        read: ({ person }) =>
          person.has("hr") || { OR: [{ memberId: person.id }, { above: { has: person.id } }] },
      },
      workTime: {
        read: ({ person }) =>
          person.has("hr") || { OR: [{ memberId: person.id }, { above: { has: person.id } }] },
      },
      leaveOn: {
        read: ({ person }) =>
          person.has("hr") || { OR: [{ memberId: person.id }, { above: { has: person.id } }] },
      },
    },
  },
);
