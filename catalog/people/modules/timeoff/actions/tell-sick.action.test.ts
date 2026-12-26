import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { tellSick } from "./tell-sick.action.ts";
import { calendar } from "../queries/calendar.query.ts";
import { ofPerson } from "../queries/of-person.query.ts";
import { getTimeOff } from "../queries/get-time-off.query.ts";
import { whoIsAway } from "../queries/who-is-away.query.ts";

const days = { from: "2027-01-04", to: "2027-01-05" };

test("only the person and HR know that it is a sick leave", async () => {
  const { app, as, ids } = await company();
  const { id, state } = await as.tom.run(tellSick, days);
  expect(state).toBe("approved");
  expect(app.outbox["in-app"]).toEqual([]);
  const kind = async (who: keyof typeof as) =>
    (await as[who].run(calendar, days)).leaves.map((l) => l.kind);
  expect(await kind("tom")).toEqual(["sick"]);
  expect(await kind("julie")).toEqual(["sick"]);
  expect(await kind("lea")).toEqual([null]);
  expect(await kind("camille")).toEqual([null]);
  expect((await as.lea.run(ofPerson, { personId: ids.tom })).leaves[0]!.kind).toBeNull();
  // What another app reads never says it, not even to HR.
  expect((await as.julie.run(getTimeOff, { id })).kind).toBeNull();
  expect(await as.lea.run(whoIsAway, { from: days.from })).toEqual([
    { name: "Tom Garnier", ...days, remote: false },
  ]);
});
