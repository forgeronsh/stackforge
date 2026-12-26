import { StackforgeError } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { withDeal } from "../../../test-app.ts";
import { listIssues } from "../queries/list-issues.query.ts";
import { createIssue } from "./create-issue.action.ts";

/** Tasks as the bridges show it: one team, and issues that can be closed. */
function tasks() {
  const filed: { team: string; title: string; description: string; from: object }[] = [];
  const closed = new Set<string>();
  const providers = {
    "forgeron.tasks": {
      "list-teams": () => [{ key: "OPS", name: "Operations" }],
      "file-issue": (input: unknown) => {
        filed.push(input as (typeof filed)[number]);
        const n = filed.length;
        return { id: `is_${n}`, key: `OPS-${n}`, title: filed[n - 1]!.title };
      },
      "issue-states": (input: unknown) =>
        (input as { issues: string[] }).issues.map((id) => ({
          id,
          key: id.replace("is_", "OPS-"),
          title: "Book two trucks",
          status: closed.has(id) ? "Done" : "Triage",
          closed: closed.has(id),
        })),
    },
  };
  return { filed, closed, providers };
}

test("an issue is filed with a link back, and the record shows how it is doing", async () => {
  const { filed, closed, providers } = tasks();
  const { app, company, deal } = await withDeal({ providers });
  const on = { kind: "deal" as const, id: deal.id };
  const input = { on, team: "OPS", title: "Book trucks", text: "For March." };
  expect(await app.run(createIssue, input)).toMatchObject({ key: "OPS-1", dealId: deal.id });
  expect(filed).toMatchObject([
    { team: "OPS", title: "Book trucks", from: { label: "CRM, Alps route", ref: deal.id } },
  ]);
  expect(filed[0]!.description).toMatch(/^For March\.\n\nAlps route, in the CRM: .*\/deals\//);

  const seen = await app.run(listIssues, { on });
  expect(seen).toEqual({
    teams: [{ key: "OPS", name: "Operations" }],
    issues: [
      { id: "is_1", key: "OPS-1", title: "Book two trucks", status: "Triage", closed: false },
    ],
  });
  closed.add("is_1");
  const whole = await app.run(listIssues, { on: { kind: "company", id: company.id } });
  expect(whole.issues).toMatchObject([{ key: "OPS-1", status: "Done", closed: true }]);
});

test("without Tasks, or with an older one, nothing is offered and nothing breaks", async () => {
  const { app, deal } = await withDeal();
  const on = { kind: "deal" as const, id: deal.id };
  expect(await app.run(listIssues, { on })).toEqual({ teams: [], issues: [] });
  await expect(app.run(createIssue, { on, team: "OPS", title: "x" })).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
  const old = tasks();
  const refuse = () => {
    throw new StackforgeError("PRECONDITION_FAILED", "Tasks is too old.");
  };
  Object.assign(old.providers["forgeron.tasks"], { "list-teams": refuse, "issue-states": refuse });
  const mounted = await withDeal({ providers: old.providers });
  const there = { kind: "deal" as const, id: mounted.deal.id };
  await mounted.app.run(createIssue, { on: there, team: "OPS", title: "Book trucks" });
  expect(await mounted.app.run(listIssues, { on: there })).toEqual({
    teams: [],
    issues: [{ id: "is_1", key: "OPS-1", title: "Book trucks", status: null, closed: false }],
  });
});
