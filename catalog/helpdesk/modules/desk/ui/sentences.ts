// A rule as a sentence, and the opening hours as one: what the settings show in place of forms.
import type { OpeningHours, Weekday } from "@stackforge/app-kit/hours";

import type { RuleRow, RuleStepValue } from "../index.ts";

export type Moment = RuleRow["when"];

export const PRIORITIES = ["No priority", "Urgent", "High", "Medium", "Low"] as const;

const many = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function momentWords(when: Moment): string {
  if (when.on === "opened") return "a ticket is opened";
  if (when.on === "wrote") return "the customer writes";
  if (when.on === "silent") return `the customer is silent for ${many(when.days, "day")}`;
  return when.minutes % 60 === 0
    ? `a reply is due in ${many(when.minutes / 60, "hour")}`
    : `a reply is due in ${many(when.minutes, "minute")}`;
}

export interface Names {
  person: (id: string) => string;
  label: (id: string) => string;
  reply: (id: string) => string;
}

export function stepWords(step: RuleStepValue, names: Names): string {
  switch (step.do) {
    case "priority":
      return step.priority === 0
        ? "remove the priority"
        : `set the priority to ${PRIORITIES[step.priority] ?? "Low"}`;
    case "assign":
      return `assign to ${names.person(step.personId)}`;
    case "label":
      return `add the label ${names.label(step.labelId)}`;
    case "reply":
      return `send “${names.reply(step.replyId)}”`;
    case "solve":
      return "solve the ticket";
    case "tell":
      return "tell its assignee";
  }
}

export const DAYS: ReadonlyArray<{ id: Weekday; name: string }> = [
  { id: "mon", name: "Monday" },
  { id: "tue", name: "Tuesday" },
  { id: "wed", name: "Wednesday" },
  { id: "thu", name: "Thursday" },
  { id: "fri", name: "Friday" },
  { id: "sat", name: "Saturday" },
  { id: "sun", name: "Sunday" },
];

/** "Monday to Friday 09:00 to 18:00, Saturday 09:00 to 12:00": days of the same hours together. */
export function hoursWords(hours: OpeningHours | null): string {
  if (hours === null) return "Day and night, every day";
  const groups: Array<{ first: string; last: string; spans: string }> = [];
  let previous = "";
  for (const { id, name } of DAYS) {
    const spans = (hours.week[id] ?? []).map((s) => `${s.from} to ${s.to}`).join(" and ");
    const group = groups.at(-1);
    if (spans !== "" && group && spans === previous) group.last = name;
    else if (spans !== "") groups.push({ first: name, last: name, spans });
    previous = spans;
  }
  return groups
    .map((g) => `${g.first === g.last ? g.first : `${g.first} to ${g.last}`} ${g.spans}`)
    .join(", ");
}

/** "Europe/Paris" as a person says it. */
export const zoneWords = (zone: string): string =>
  zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone;
