import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getDesk } from "../queries/get-desk.query.ts";
import { saveTimes } from "./save-times.action.ts";

test("changes one type of customer, keeps the others and the hours", async () => {
  const app = mount();
  const first = (await app.run(getDesk, {})).times;
  await app.run(saveTimes, { reply: { key: "30 minutes" } });
  const { times } = await app.run(getDesk, {});
  expect(times).toEqual({ ...first, reply: { ...first.reply, key: "30 minutes" } });
  await app.run(saveTimes, { hours: null });
  expect((await app.run(getDesk, {})).times.hours).toBeNull();
  await expect(app.run(saveTimes, { reply: { key: "soon" } })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
