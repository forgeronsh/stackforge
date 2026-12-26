import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { answerTimes } from "../queries/answer-times.query.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { decideRequest } from "./decide-request.action.ts";
import { finishTask } from "./finish-task.action.ts";

test("what follows an approval is done by its people, then it is over", async () => {
  const app = await mount();
  const { id } = await sent(app, 100);
  const ines = app.as(people.ines);
  await expect(ines.run(finishTask, { id })).rejects.toMatchObject({ code: "CONFLICT" });
  await ines.run(decideRequest, { id, approved: true });
  await app.clock.advance("1m");
  expect(await ines.run(finishTask, { id, comment: "Arrives Tuesday" })).toEqual({
    id,
    status: "approved",
  });
  const { request } = await app.run(getRequest, { id });
  expect(request.closedAt).toEqual(app.clock.now());
  await app.clock.advance("1m");
  expect(app.outbox["in-app"].at(-1)!.content).toMatchObject({ title: "Done: Edge bander" });
});

test("three answers give a usual time, two do not", async () => {
  const app = await mount();
  const answered = async (wait: string) => {
    const { id } = await sent(app, 100);
    await app.clock.advance(wait);
    await app.as(people.ines).run(decideRequest, { id, approved: false, comment: "No" });
  };
  await answered("1h");
  await answered("3h");
  expect(await app.run(answerTimes, {})).toEqual({});
  await answered("2h");
  expect(await app.run(answerTimes, {})).toEqual({ purchase: 2 * 3_600_000 });
});
