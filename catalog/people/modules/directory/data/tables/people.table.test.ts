import { expect, test } from "vitest";

import { company } from "../../../../test-app.ts";
import { ask } from "../../../timeoff/actions/ask.action.ts";
import { overview } from "../../queries/overview.query.ts";

test("someone erased goes with their file and their time off; their team stays", async () => {
  const { app, as, ids } = await company();
  await as.lea.run(ask, { kind: "unpaid", from: "2027-02-01", to: "2027-02-02" });
  expect(await app.people.erase("lea")).toEqual({
    deleted: { people: 1, profiles: 1, leaves: 1 },
    replaced: { people: 1 },
    kept: {},
  });
  const { people } = await as.julie.run(overview, {});
  expect(people.map((p) => p.id)).not.toContain(ids.lea);
  expect(people.find((p) => p.id === ids.tom)).toMatchObject({ managerId: null });
});
