import { expect, test } from "vitest";

import { mount, people } from "../../../test-app.ts";
import { listRequests } from "../queries/list-requests.query.ts";
import { saveDraft } from "./save-draft.action.ts";
import { sendRequest } from "./send-request.action.ts";

test("keeps what is written, and leaves with it", async () => {
  const lea = (await mount()).as(people.lea);
  const { id } = await lea.run(saveDraft, { type: "purchase", values: { title: "Lights" } });
  await lea.run(saveDraft, { id, type: "purchase", values: { title: "New lights" } });
  const { requests } = await lea.run(listRequests, {});
  expect(requests).toMatchObject([{ id, title: "New lights", status: "draft", num: null }]);
  const values = { title: "New lights", amount: "300", why: "Too dark" };
  expect(await lea.run(sendRequest, { id, type: "purchase", values })).toEqual({
    id,
    num: "PUR-1",
  });
});

test("nobody writes in someone else's draft", async () => {
  const app = await mount();
  const { id } = await app.as(people.lea).run(saveDraft, { type: "other", values: {} });
  await expect(
    app.as(people.tom).run(saveDraft, { id, type: "other", values: { title: "Mine" } }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
