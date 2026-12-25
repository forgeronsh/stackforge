import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { replyTicket } from "../../tickets/actions/reply-ticket.action.ts";
import { saveReply } from "../actions/save-reply.action.ts";
import { listReplies } from "./list-replies.query.ts";

test("the replies used the most come first", async () => {
  const { app } = await withTicket();
  await app.run(saveReply, { name: "A", text: "Hello" });
  const used = await app.run(saveReply, { name: "B", text: "Hello" });
  await app.run(replyTicket, { ticket: 1, text: "Hello", savedReplyId: used.id });
  expect((await app.run(listReplies, {})).map((r) => [r.name, r.uses])).toEqual([
    ["B", 1],
    ["A", 0],
  ]);
});
