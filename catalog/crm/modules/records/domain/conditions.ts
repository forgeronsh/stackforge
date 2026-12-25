// The filters of a page as conditions on the tables.
import type { Where } from "@stackforge/sdk";

import { monthStart, plusDays } from "../../../shared/domain/day.ts";
import { byField, NONE, type FilterValue } from "../../../shared/domain/filters.ts";
import type { CompanyRow } from "./entities/company.entity.ts";
import type { ContactRow } from "./entities/contact.entity.ts";
import type { DealRow } from "./entities/deal.entity.ts";

/** What the conditions need to know of a stage. */
interface StageLimit {
  id: string;
  end: "won" | "lost" | null;
  /** A deal in it since then, or before, is not moving. */
  limit: Date;
}

const orNone = (values: readonly string[]): (string | null)[] =>
  values.map((v) => (v === NONE ? null : v));

/** `in` leaves null aside in SQL: a list with "nobody" is two conditions. */
function oneOf(field: string, values: readonly string[]): Record<string, unknown> {
  const wanted = orNone(values);
  const some = wanted.filter((v) => v !== null);
  if (!wanted.includes(null)) return { [field]: { in: some } };
  return some.length === 0
    ? { [field]: null }
    : { OR: [{ [field]: null }, { [field]: { in: some } }] };
}

function closing(value: string, today: string): Where<DealRow> {
  switch (value) {
    case "late":
      return { closeOn: { lt: today } };
    case "month":
      return { closeOn: { gte: monthStart(today), lt: monthStart(today, 1) } };
    case "next":
      return { closeOn: { gte: monthStart(today, 1), lt: monthStart(today, 2) } };
    case "later":
      return { closeOn: { gte: monthStart(today, 2) } };
    default:
      return { closeOn: null };
  }
}

export const stalledWhere = (stages: readonly StageLimit[]): Where<DealRow> => ({
  OR: stages.filter((s) => s.end === null).map((s) => ({ stageId: s.id, since: { lte: s.limit } })),
});

/** How long a closed deal stays on the board. */
const SHOWN_DAYS = 90;

/**
 * The deals that these filters keep. Closed ones are the recent ones, unless the filter asks for
 * a closed stage: then all of them.
 */
export function dealsWhere(
  filters: readonly FilterValue[],
  { stages, today }: { stages: readonly StageLimit[]; today: string },
): Where<DealRow> {
  const fields = byField(filters);
  const and: Where<DealRow>[] = [];
  const open = stages.filter((s) => s.end === null).map((s) => s.id);
  const asked = fields.get("stage") ?? [];
  if (!asked.some((id) => stages.some((s) => s.id === id && s.end !== null)))
    and.push({
      OR: [{ stageId: { in: open } }, { closedOn: { gte: plusDays(today, -SHOWN_DAYS) } }],
    });
  for (const [field, values] of fields) {
    if (field === "stage") and.push({ stageId: { in: values } });
    if (field === "owner") and.push(oneOf("ownerId", values) as Where<DealRow>);
    if (field === "source") and.push(oneOf("source", values) as Where<DealRow>);
    if (field === "company") and.push({ companyId: { in: values } });
    if (field === "close")
      and.push({ stageId: { in: open }, OR: values.map((v) => closing(v, today)) });
    if (field === "activity" && new Set(values).size === 1) {
      const idle = stalledWhere(stages);
      and.push(values[0] === "stalled" ? idle : { stageId: { in: open }, NOT: idle });
    }
  }
  return { AND: and };
}

export function companiesWhere(filters: readonly FilterValue[]): Where<CompanyRow> {
  const and: Where<CompanyRow>[] = [];
  for (const [field, values] of byField(filters)) {
    if (field === "owner") and.push(oneOf("ownerId", values) as Where<CompanyRow>);
    if (field === "type") and.push(oneOf("type", values) as Where<CompanyRow>);
    if (field === "size") and.push(oneOf("size", values) as Where<CompanyRow>);
    if (field === "city") and.push({ city: { in: values } });
  }
  return { AND: and };
}

export function peopleWhere(filters: readonly FilterValue[]): Where<ContactRow> {
  const and: Where<ContactRow>[] = [];
  for (const [field, values] of byField(filters)) {
    if (field === "company") and.push({ companyId: { in: values } });
    if (field === "decides" && new Set(values).size === 1)
      and.push({ decides: values[0] === "yes" });
  }
  return { AND: and };
}
