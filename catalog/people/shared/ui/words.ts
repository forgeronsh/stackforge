// How People writes days, kinds and contracts.
import { addDays, daysBetween, gap } from "../days.ts";
import type { KindValue } from "../../modules/timeoff/index.ts";
import type { ChangeFieldValue, ContractValue } from "../../modules/directory/index.ts";

const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const style = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
const short = style({ month: "short", day: "numeric" });
const full = style({ month: "short", day: "numeric", year: "numeric" });
const week = style({ weekday: "short", month: "short", day: "numeric" });
const months = style({ month: "long", year: "numeric" });

/** `Dec 24`, with its year when it is not `today`'s and more than six months away. */
export const day = (d: string, today: string): string =>
  (d.slice(0, 4) === today.slice(0, 4) || Math.abs(gap(today, d)) < 180 ? short : full).format(
    at(d),
  );
export const long = (d: string): string => full.format(at(d));
export const weekday = (d: string): string => week.format(at(d));
export const month = (d: string): string => months.format(at(`${d.slice(0, 7)}-01`));
export const span = (from: string, to: string, today: string): string =>
  from === to ? weekday(from) : `${day(from, today)} to ${day(to, today)}`;

export const count = (n: number, word: string): string => `${n} ${word}${n > 1 ? "s" : ""}`;

export function since(start: string, today: string): string {
  const passed = Math.max(0, Math.floor(gap(start, today) / 30.44));
  return passed < 12 ? count(passed, "month") : count(Math.floor(passed / 12), "year");
}

export function inDays(d: string, today: string): string {
  const n = gap(today, d);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return n > 0 ? `in ${n} days` : `${count(-n, "day")} ago`;
}

/** The next time a birthday (`MM-DD`) comes, among the days that follow. */
export const nextBirthday = (birthday: string, today: string, within: number): string | undefined =>
  daysBetween(today, addDays(today, within)).find((d) => d.slice(5) === birthday);

export const KIND: Record<KindValue, string> = {
  paid: "Paid leave",
  rtt: "RTT",
  sick: "Sick leave",
  family: "Family event",
  unpaid: "Unpaid leave",
  home: "Working from home",
  school: "At school",
};

export const CONTRACT: Record<ContractValue, string> = {
  permanent: "Permanent",
  "fixed-term": "Fixed term",
  apprenticeship: "Apprenticeship",
  temporary: "Temporary worker",
  contractor: "Contractor",
  officer: "Corporate officer",
};

export const FIELD: Record<ChangeFieldValue, string> = {
  title: "Job title",
  teamId: "Team",
  managerId: "Manager",
  site: "Place",
  contract: "Contract",
  workTime: "Work time",
};

export const cls = (...names: (string | false | null | undefined)[]): string =>
  names.filter(Boolean).join(" ");

/** `Léa` of `Léa Martin`. */
export const first = (name: string): string => name.split(" ")[0]!;

/** A file a spreadsheet opens: `;` as in a French one, and no cell read as a formula. */
export const csv = (rows: readonly (readonly (string | number)[])[]): string =>
  `\uFEFF${rows
    .map((row) =>
      row
        .map((cell) => {
          const text = typeof cell === "string" && /^[=+\-@]/.test(cell) ? `'${cell}` : `${cell}`;
          return /[";\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
        })
        .join(";"),
    )
    .join("\r\n")}`;

/** The value of a change as people read it: a contract is kept by its key. */
export const said = (field: ChangeFieldValue, label: string): string =>
  field === "contract" ? (CONTRACT[label as ContractValue] ?? label) : label;

/** `Designer, Product`, or what is known of it. */
export const role = (title: string, team: string): string =>
  [title, team].filter(Boolean).join(", ");
