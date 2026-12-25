// The questions of a request type and the answers to them: what is missing, and how a request
// reads once it is sent (its title, its facts).
import { z } from "@stackforge/sdk";

import { day, period, workdays } from "./dates.ts";
import type { Facts } from "./flow.ts";

export const FormField = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/),
  label: z.string().trim().min(1).max(80),
  kind: z.enum(["text", "long", "money", "date", "period", "choice", "files"]),
  options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  hint: z.string().max(200).default(""),
  placeholder: z.string().max(120).default(""),
  optional: z.boolean().default(false),
  /** Said before the answer when it names the request: "Access to" Tasks. */
  lead: z.string().max(40).default(""),
});
export type FormFieldValue = z.output<typeof FormField>;
export type FieldKind = FormFieldValue["kind"];

/** Answers by question. A period has two: `from` and `to`. */
export const Values = z.record(z.string().max(40), z.string().max(4000));
export type ValuesOf = Readonly<Record<string, string>>;

const amountField = (fields: readonly FormFieldValue[]) => fields.find((f) => f.kind === "money");

export function factsOf(fields: readonly FormFieldValue[], values: ValuesOf): Facts {
  const money = amountField(fields);
  const amount = money ? Number(values[money.id] || Number.NaN) : Number.NaN;
  const dates = fields.some((f) => f.kind === "period") && values.from && values.to;
  return {
    amount: Number.isFinite(amount) ? amount : null,
    days: dates ? workdays(values.from!, values.to!) : null,
  };
}

const isDate = (value: string | undefined): boolean =>
  value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

/** The questions still without a valid answer. Files are never required. */
export function missing(fields: readonly FormFieldValue[], values: ValuesOf): FormFieldValue[] {
  return fields.filter((f) => {
    if (f.kind === "files") return false;
    if (f.kind === "period") {
      if (f.optional && !values.from && !values.to) return false;
      return !isDate(values.from) || !isDate(values.to) || values.to! < values.from!;
    }
    const value = values[f.id]?.trim();
    if (!value) return !f.optional;
    if (f.kind === "money") return !(Number(value) > 0);
    if (f.kind === "date") return !isDate(value);
    return f.kind === "choice" && !f.options.includes(value);
  });
}

/** The name of a request in a list. */
export function titleFrom(
  typeName: string,
  fields: readonly FormFieldValue[],
  values: ValuesOf,
): string {
  const text = fields.find((f) => f.kind === "text" && values[f.id]?.trim());
  if (text) return `${text.lead} ${values[text.id]!}`.trim().slice(0, 200);
  const choices = fields.filter((f) => f.kind === "choice" && values[f.id]);
  const parts = choices.length > 0 ? choices.map((f) => values[f.id]!) : [typeName];
  if (fields.some((f) => f.kind === "period") && isDate(values.from) && isDate(values.to))
    parts.push(period(values.from!, values.to!));
  const date = fields.find((f) => f.kind === "date" && isDate(values[f.id]));
  if (date) parts.push(day(values[date.id]!));
  return parts.join(", ").slice(0, 200);
}

/** The answers as they read on a request: the title and the amount are shown on their own. */
export function shown(fields: readonly FormFieldValue[], values: ValuesOf): [string, string][] {
  const title = fields.find((f) => f.kind === "text" && values[f.id]?.trim());
  const money = amountField(fields);
  return fields.flatMap((f): [string, string][] => {
    if (f.kind === "files" || f === title || f === money) return [];
    if (f.kind === "period") {
      if (!isDate(values.from) || !isDate(values.to)) return [];
      const count = workdays(values.from!, values.to!);
      const days = `${count} working ${count === 1 ? "day" : "days"}`;
      return [[f.label, `${period(values.from!, values.to!)}, ${days}`]];
    }
    const value = values[f.id]?.trim();
    if (!value) return [];
    return [[f.label, f.kind === "date" ? day(value) : value]];
  });
}
