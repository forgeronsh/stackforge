import { entity, z } from "@stackforge/sdk";

import { DAY_PATTERN } from "../../../../shared/days.ts";

export const Contract = z.enum([
  "permanent",
  "fixed-term",
  "apprenticeship",
  "temporary",
  "contractor",
  "officer",
]);
export type ContractValue = z.output<typeof Contract>;

const Day = z.string().regex(DAY_PATTERN, "A day is written YYYY-MM-DD.");

export const PersonFields = z.object({
  name: z.string().trim().min(1).max(120),
  title: z.string().trim().max(120),
  teamId: z.string().nullable(),
  managerId: z.string().nullable(),
  site: z.string().trim().max(80),
  startOn: Day,
  contract: Contract.nullable(),
  contractEndOn: Day.nullable(),
  workTime: z.string().trim().max(60).nullable(),
});

const PersonSchema = z.object({
  id: z.string(),
  /** Their account in the Organization; null before it is opened. */
  memberId: z.string().nullable(),
  ...PersonFields.shape,
  /** The accounts of every manager above, nearest first: the rights of the tables read it. */
  above: z.array(z.string()),
  /** Their last day, once a departure is prepared. */
  leaveOn: Day.nullable(),
  /** They left: out of the directory, kept for the history. */
  gone: z.boolean(),
});

export type PersonRow = Readonly<z.output<typeof PersonSchema>>;

export const Person = entity("Person", PersonSchema, {
  /** Whether they work here that day. */
  isHere: (person, day: string): boolean =>
    !person.gone && person.startOn <= day && (person.leaveOn === null || person.leaveOn >= day),
  /** Whether their contract earns days of leave with the company. */
  earns: (person): boolean =>
    ["permanent", "fixed-term", "apprenticeship"].includes(person.contract ?? "permanent"),
});

/**
 * The managers above someone, nearest first. Someone who would be above themselves (a loop) stops
 * the climb, so nobody is ever their own manager.
 */
export function chainOf(id: string, managers: ReadonlyMap<string, string | null>): string[] {
  const chain: string[] = [];
  let next = managers.get(id) ?? null;
  while (next !== null && next !== id && !chain.includes(next)) {
    chain.push(next);
    next = managers.get(next) ?? null;
  }
  return chain;
}
