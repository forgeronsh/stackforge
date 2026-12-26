import { expect, test } from "vitest";

import { mount, people } from "../../../test-app.ts";
import { listTypes } from "../queries/list-types.query.ts";
import { openType } from "./open-type.action.ts";

test("opens and closes a type; a member never sees a closed one", async () => {
  const app = await mount();
  const seen = async (closed = false) =>
    (await app.as(people.lea).run(listTypes, { closed })).types.map((t) => t.id);
  expect(await seen(true)).not.toContain("contract");
  await app.run(openType, { id: "contract", live: true });
  await app.run(openType, { id: "badge", live: false });
  expect(await seen()).toContain("contract");
  expect(await seen()).not.toContain("badge");
  await expect(app.run(openType, { id: "nope", live: true })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
