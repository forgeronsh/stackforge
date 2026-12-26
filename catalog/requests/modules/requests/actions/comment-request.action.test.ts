import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { getRequest } from "../queries/get-request.query.ts";
import { commentRequest } from "./comment-request.action.ts";

test("a question reaches the person, their answer comes back", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await app.as(people.ines).run(commentRequest, { id, text: "Which supplier?" });
  await app.as(people.lea).run(commentRequest, { id, text: "Felder" });
  const news = app.outbox["in-app"].slice(-2).map((n) => [n.to, n.content]);
  expect(news).toMatchObject([
    ["lea", { title: "Inès Moreau on Edge bander", body: "Which supplier?" }],
    ["ines", { title: "Léa Martin on Edge bander", body: "Felder" }],
  ]);
  const { notes } = await app.run(getRequest, { id });
  expect(notes.map((n) => [n.byId, n.kind])).toEqual([
    ["ines", "comment"],
    ["lea", "comment"],
  ]);
  await expect(app.as(people.tom).run(commentRequest, { id, text: "Hello" })).rejects.toMatchObject(
    { code: "NOT_FOUND" },
  );
});
