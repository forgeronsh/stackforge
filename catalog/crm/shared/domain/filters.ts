// The filters of a list, as a page sends them and as a view keeps them. Values of one field are
// alternatives; fields add up.
import { z } from "@stackforge/sdk";

export const FILTER_FIELDS = [
  "owner",
  "stage",
  "close",
  "source",
  "activity",
  "type",
  "city",
  "size",
  "company",
  "decides",
] as const;

export const Filter = z.object({
  field: z.enum(FILTER_FIELDS),
  value: z.string().min(1).max(200),
});
export type FilterValue = z.output<typeof Filter>;
export type FilterField = FilterValue["field"];

export const Filters = z.array(Filter).max(100);

/** The value of `owner` that says nobody, and of `close` that says no date. */
export const NONE = "none";
/** When a deal should close, from today. */
export const CLOSE_VALUES = ["late", "month", "next", "later", NONE] as const;

/** The values of each field, in the order the fields came. */
export function byField(filters: readonly FilterValue[]): Map<FilterField, string[]> {
  const fields = new Map<FilterField, string[]>();
  for (const { field, value } of filters) fields.set(field, [...(fields.get(field) ?? []), value]);
  return fields;
}
