import { entity, z } from "@stackforge/sdk";

import { DAY_PATTERN } from "../../../../shared/days.ts";
import { Contract, type PersonRow } from "./person.entity.ts";

export const ChangeField = z.enum(["title", "teamId", "managerId", "site", "contract", "workTime"]);
export type ChangeFieldValue = z.output<typeof ChangeField>;

/** A change of a person's file that has a day. Until then nothing moves. */
export const Change = entity(
  "Change",
  z.object({
    id: z.string(),
    personId: z.string(),
    field: ChangeField,
    /** The value it takes: a text, or the id of a team or of a manager. Null takes it off. */
    to: z.string().nullable(),
    /** Both values as people read them, as they were when it was planned. */
    fromLabel: z.string(),
    toLabel: z.string(),
    on: z.string().regex(DAY_PATTERN),
    state: z.enum(["planned", "applied", "cancelled"]),
  }),
  {
    isDue: (change, day: string): boolean => change.state === "planned" && change.on <= day,
    /** What it writes in the person's file. */
    patch: (change): Partial<PersonRow> => {
      if (change.field === "contract")
        return {
          contract: change.to === null ? null : Contract.parse(change.to),
          // The end belonged to the contract that this one replaces.
          contractEndOn: null,
        };
      if (change.field === "title" || change.field === "site")
        return { [change.field]: change.to ?? "" };
      return { [change.field]: change.to };
    },
  },
);
export type ChangeRow = Readonly<z.output<typeof Change>>;
