import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { overview } from "../queries/overview.query.ts";
import { addPerson } from "./add-person.action.ts";

test("HR adds someone who works here, and nobody else does", async () => {
  const { as, ids } = await company();
  const zoe = { name: "Zoe Marchand", startOn: "2026-07-01", managerId: ids.lea };
  await expect(as.lea.run(addPerson, zoe)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const added = await as.julie.run(addPerson, zoe);
  expect(added.above).toEqual(["lea", "camille"]);
  const { people } = await as.tom.run(overview, {});
  expect(people.map((p) => p.name)).toContain("Zoe Marchand");
});

test("a manager must exist", async () => {
  const { as } = await company();
  const lost = { name: "Zoe", startOn: "2026-07-01", managerId: "pe_nobody" };
  await expect(as.julie.run(addPerson, lost)).rejects.toMatchObject({ code: "NOT_FOUND" });
});
