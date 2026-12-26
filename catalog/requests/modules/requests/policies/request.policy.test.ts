import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { saveDraft } from "../actions/save-draft.action.ts";
import { withdrawRequest } from "../actions/withdraw-request.action.ts";

test("seen by who asked, who is asked and the admins, by nobody else", async () => {
  const app = await mount();
  const { id } = await sent(app);
  for (const who of [people.lea, people.ines, people.camille])
    expect((await app.as(who).run(getRequest, { id })).request.id).toBe(id);
  // As if it did not exist: Tom learns nothing.
  await expect(app.as(people.tom).run(getRequest, { id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

test("a draft is its author's alone, and only the author withdraws", async () => {
  const app = await mount();
  const draft = await app.as(people.lea).run(saveDraft, { type: "purchase", values: {} });
  await expect(app.as(people.camille).run(getRequest, { id: draft.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const { id } = await sent(app);
  await expect(app.as(people.ines).run(withdrawRequest, { id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
