import { query, z } from "@stackforge/sdk";

import { Target } from "../domain/target.ts";
import { CompanyLine, DealLine, EntryLine, PersonLine } from "../domain/shapes.ts";
import { NextStep } from "../domain/entities/next-step.entity.ts";
import type { Reader } from "../services/reader.service.ts";

export const getRecord = query(
  {
    name: "records.get",
    description:
      "One deal, company or person with all around it: its company, the people who take part, the deals, the next steps not done, and the last lines of its activity (entries says how many, more that there are others). Null when it was deleted.",
    access: "read",
    input: z.object({
      on: Target,
      entries: z.int().min(1).max(1000).default(50),
      only: z.enum(["all", "mail", "talk", "note"]).default("all"),
    }),
    output: z
      .object({
        deal: DealLine.nullable(),
        person: PersonLine.nullable(),
        company: CompanyLine,
        /** Everyone in the company. */
        people: z.array(PersonLine),
        deals: z.array(DealLine),
        steps: z.array(NextStep),
        entries: z.array(EntryLine),
        more: z.boolean(),
        won: z.number(),
      })
      .nullable(),
  },
  async ({ on, entries: limit, only }, ctx) => {
    const { companies, people, deals, steps } = ctx;
    const reader = ctx.reader as Reader;
    const [deal] = on.kind === "deal" ? await reader.deals({ where: { id: on.id } }) : [];
    const person = on.kind === "person" ? await people.find(on.id) : null;
    const company = await companies.find((deal ?? person)?.companyId ?? on.id);
    if (company === null || (on.kind !== "company" && !deal && !person)) return null;

    const stages = await reader.stages();
    const ids = (end: "won" | null) => stages.filter((s) => s.end === end).map((s) => s.id);
    const value = async (end: "won" | null) => {
      const where = { companyId: company.id, stageId: { in: ids(end) } };
      return Number((await deals.aggregate({ where, sum: ["value"] }))[0]?.sum.value ?? 0);
    };
    const mine =
      on.kind === "deal"
        ? { dealId: on.id }
        : on.kind === "person"
          ? { personIds: { has: on.id } }
          : { companyId: on.id };
    const kinds = {
      all: {},
      mail: { kind: { in: ["in", "out"] as const } },
      talk: { kind: { in: ["call", "meeting"] as const } },
      note: { kind: "note" as const },
    }[only];
    const named = { id: company.id, name: company.name };
    const [all, line, next, found, won, open] = await Promise.all([
      people.list({ where: { companyId: company.id }, orderBy: { name: "a-z" }, limit: 200 }),
      on.kind === "deal"
        ? []
        : reader.deals({
            where: on.kind === "person" ? { personIds: { has: on.id } } : { companyId: company.id },
            orderBy: { closedOn: "desc", position: "asc" },
            limit: 100,
          }),
      steps.list({
        where: {
          doneAt: null,
          ...(on.kind === "deal"
            ? { dealId: on.id }
            : on.kind === "person"
              ? { personId: on.id }
              : { companyId: on.id, dealId: null, personId: null }),
        },
        orderBy: { dueOn: "asc" },
        limit: 100,
      }),
      reader.entries({ ...mine, ...kinds }, limit + 1),
      value("won"),
      value(null),
    ]);
    const order = new Map(stages.map((s, i) => [s.id, s.end === null ? i : i + 100]));
    return {
      deal: deal ?? null,
      person: person === null ? null : { ...person, company: named },
      company: { ...company, open },
      people: all.map((p) => ({ ...p, company: named })),
      deals: line.sort((a, b) => (order.get(a.stageId) ?? 0) - (order.get(b.stageId) ?? 0)),
      steps: next,
      entries: found.slice(0, limit),
      more: found.length > limit,
      won,
    };
  },
);
