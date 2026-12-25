import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { requests } from "../data/tables/requests.table.ts";
import { removeDraft } from "./remove-draft.action.ts";
import { saveDraft } from "./save-draft.action.ts";

test("deletes a draft, never a request that was sent", async () => {
  const app = await mount();
  const lea = app.as(people.lea);
  const { id } = await lea.run(saveDraft, { type: "other", values: {} });
  await lea.run(removeDraft, { id });
  expect(await app.rows(requests)).toEqual([]);
  await expect(lea.run(removeDraft, { id: (await sent(app)).id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
