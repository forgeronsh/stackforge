import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { saveReply } from "./save-reply.action.ts";

test("adds a saved reply, then changes its text only", async () => {
  const app = mount();
  const reply = await app.run(saveReply, { name: "On its way", text: "Hello {{first_name}}" });
  expect(reply).toMatchObject({ folder: "", uses: 0 });
  expect(await app.run(saveReply, { id: reply.id, text: "Hi" })).toEqual({ ...reply, text: "Hi" });
  await expect(app.run(saveReply, { name: "Empty" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});
