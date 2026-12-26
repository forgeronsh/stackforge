// Who is there on a day, from what the calendar says.
import { daysBetween, isOff, type Region } from "../days.ts";

interface Booked {
  personId: string;
  /** Null for who may only know that the person is away. */
  kind: string | null;
  state: string;
  from: string;
  to: string;
}
interface Colleague {
  id: string;
  startOn: string;
  leaveOn: string | null;
}

const works = (person: Colleague, day: string) =>
  person.startOn <= day && (person.leaveOn === null || person.leaveOn >= day);

/** Whether a time off takes the person away: booked or asked, and not a day at home. */
const takes = (leave: Booked, from: string, to: string) =>
  leave.kind !== "home" && leave.state !== "declined" && leave.from <= to && leave.to >= from;

/** How many of a team are there on a day, the requests counted as if they were approved. */
export function present(team: readonly Colleague[], leaves: readonly Booked[], day: string) {
  const gone = new Set(leaves.filter((l) => takes(l, day, day)).map((l) => l.personId));
  const here = team.filter((person) => works(person, day));
  return { here: here.filter((person) => !gone.has(person.id)).length, of: here.length };
}

/** Those of a team who are away at some point between two days, for sure. */
export const awayBetween = <P extends Colleague>(
  team: readonly P[],
  leaves: readonly Booked[],
  from: string,
  to: string,
): P[] =>
  team.filter((person) =>
    leaves.some((l) => l.personId === person.id && l.state === "approved" && takes(l, from, to)),
  );

/** The first working day when a team, one of them away, would be under its minimum. */
export function shortDay(
  others: readonly Colleague[],
  leaves: readonly Booked[],
  minimum: number,
  from: string,
  to: string,
  region: Region,
): { day: string; here: number } | undefined {
  for (const day of daysBetween(from, to)) {
    if (isOff(day, region)) continue;
    const { here } = present(others, leaves, day);
    if (here < minimum) return { day, here };
  }
  return undefined;
}
