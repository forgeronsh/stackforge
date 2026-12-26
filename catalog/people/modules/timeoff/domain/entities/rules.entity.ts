import { entity, z } from "@stackforge/sdk";

/** The rules of the company. One row, `org`; until HR saves it, the defaults below. */
export const Rules = entity(
  "Rules",
  z.object({
    id: z.literal("org"),
    /** Whether the days left are counted: off until HR has set everyone's balance. */
    counting: z.boolean(),
    paidPerMonth: z.number().min(0).max(5),
    rttPerYear: z.number().int().min(0).max(30),
    /** Whether the RTT not taken on December 31 are lost. */
    rttLost: z.boolean(),
    region: z.enum(["france", "alsace"]),
    decide: z.enum(["manager", "hr"]),
  }),
  {},
);
export type RulesRow = Readonly<z.output<typeof Rules>>;

export const DEFAULT_RULES: RulesRow = {
  id: "org",
  counting: false,
  paidPerMonth: 2.08,
  rttPerYear: 10,
  rttLost: true,
  region: "france",
  decide: "manager",
};
