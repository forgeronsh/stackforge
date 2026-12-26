import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listReplies } from "../queries/list-replies.query.ts";
import { deleteReply } from "./delete-reply.action.ts";
import { saveReply } from "./save-reply.action.ts";

test("a deleted reply leaves the list and comes back with restore", async () => {
  const app = mount();
  const { id } = await app.run(saveReply, { name: "On its way", text: "Hello" });
  await app.run(deleteReply, { id });
  expect(await app.run(listReplies, {})).toEqual([]);
  await app.run(deleteReply, { id, restore: true });
  expect(await app.run(listReplies, {})).toHaveLength(1);
});
