import { one, table } from "@stackforge/sdk";

import { Leave } from "../../domain/entities/leave.entity.ts";

export const leaves = table(
  "leaves",
  {
    description: "Every time off: asked, booked, declined or cancelled.",
    row: Leave,
    people: { decidedBy: "mention" },
    indexes: [["personId", "from"], ["from"], ["state"]],
    relations: { person: one("people", { by: "personId", onDelete: "cascade" }) },
  },
  {
    // Colleagues see what is booked. A request shows to the person, the managers above and HR.
    read: ({ person }) =>
      person.has("hr") || {
        OR: [
          { state: "approved" as const },
          { person: { memberId: person.id } },
          { person: { above: { has: person.id } } },
        ],
      },
    write: ({ person }) =>
      person.has("hr") || {
        OR: [{ person: { memberId: person.id } }, { person: { above: { has: person.id } } }],
      },
    insert: ({ person }) => person.has("hr") || { person: { memberId: person.id } },
    delete: () => false,
    fields: {
      // The others see "Away". That someone is sick, only they and HR read it.
      kind: {
        read: ({ person }) =>
          person.has("hr") || {
            OR: [
              { person: { memberId: person.id } },
              { kind: "home" as const },
              { person: { above: { has: person.id } }, kind: { ne: "sick" as const } },
            ],
          },
      },
      note: {
        read: ({ person }) =>
          person.has("hr") || {
            OR: [{ person: { memberId: person.id } }, { person: { above: { has: person.id } } }],
          },
      },
      answer: {
        read: ({ person }) =>
          person.has("hr") || {
            OR: [{ person: { memberId: person.id } }, { person: { above: { has: person.id } } }],
          },
      },
      certificateKey: {
        read: ({ person }) => person.has("hr") || { person: { memberId: person.id } },
      },
    },
  },
);
