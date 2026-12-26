import { entity, z } from "@stackforge/sdk";

import type { Role } from "../../../../shared/flow/flow.ts";

/** Who holds a role: a team of the Organization, people, or both. */
export const RoleHolders = z.object({
  teamId: z.string().nullable(),
  people: z.array(z.string()).max(50),
});

export const ANSWER_IN = ["4h", "1d", "2d", "5d"] as const;

export const SetupFields = z.object({
  roles: z.object({
    direction: RoleHolders,
    finance: RoleHolders,
    it: RoleHolders,
    hr: RoleHolders,
    office: RoleHolders,
  }),
  /** The manager of each team, by team id. */
  managers: z.record(z.string(), z.string()),
  /** After it, a request is late and the people it waits for are reminded. */
  answerIn: z.enum(ANSWER_IN),
});

const SetupSchema = z.object({ id: z.string(), ...SetupFields.shape });
export type SetupRow = Readonly<z.output<typeof SetupSchema>>;

const nobody = { teamId: null, people: [] };
const FIRST: z.input<typeof SetupSchema> = {
  id: "main",
  roles: { direction: nobody, finance: nobody, it: nobody, hr: nobody, office: nobody },
  managers: {},
  answerIn: "1d",
};

export const Setup = entity("Setup", SetupSchema, {
  edit(row, changes: Partial<z.input<typeof SetupFields>>): SetupRow {
    return SetupSchema.parse({ ...row, ...changes });
  },
  holds(row, role: Role): boolean {
    return row.roles[role].teamId !== null || row.roles[role].people.length > 0;
  },
});

/** The settings of an app that was just installed. */
export const firstSetup = (): SetupRow => SetupSchema.parse(FIRST);

const SPANS = { "4h": { hours: 4 }, "1d": { days: 1 }, "2d": { days: 2 }, "5d": { days: 5 } };
export const spanOf = (row: SetupRow): { hours: number } | { days: number } => SPANS[row.answerIn];
