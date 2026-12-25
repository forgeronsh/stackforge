import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { countDays } from "./count-days.job.ts";
import { correct } from "../actions/correct.action.ts";
import { saveRules } from "../actions/save-rules.action.ts";
import { ofPerson } from "../queries/of-person.query.ts";
import { ask } from "../actions/ask.action.ts";

test("nothing is counted before HR says so", async () => {
  const { app, as } = await company();
  await app.runJob(countDays);
  expect(await app.rows("entries")).toEqual([]);
  expect((await as.tom.run(ofPerson, {})).left).toBeNull();
});

test("each month adds its days once, and January takes the RTT not used", async () => {
  const { app, as, ids } = await company();
  await as.julie.run(saveRules, { counting: true });
  app.clock.set("2027-11-30T09:00:00Z");
  await as.julie.run(correct, { personId: ids.tom, kind: "rtt", left: 4 });
  await as.tom.run(ask, { kind: "rtt", from: "2027-12-06", to: "2027-12-06" });
  // Counted by hand: the year's RTT are in the four days left.
  await app.clock.advance("2 days");
  const left = async () => (await as.tom.run(ofPerson, {})).left;
  expect(await left()).toEqual({ paid: 2.08, rtt: 13 });
  await app.runJob(countDays);
  expect(await left()).toEqual({ paid: 2.08, rtt: 13 });
  await app.clock.advance("31 days");
  expect(await left()).toEqual({ paid: 4.16, rtt: 10 });
});
