import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { createIssue } from "./create-issue.action.ts";

test("files the ticket in Tasks, and keeps the link", async () => {
  const asked: unknown[] = [];
  const { app } = await withTicket({
    providers: {
      "forgeron.tasks": {
        "file-issue": (input: { title: string }) => {
          asked.push(input);
          return { id: "is_1", key: "OPS-7", title: input.title };
        },
      },
    },
  });
  expect(await app.run(createIssue, { ticket: 1, team: "OPS" })).toMatchObject({ key: "OPS-7" });
  expect(asked).toEqual([
    {
      team: "OPS",
      title: "Credit note for the return",
      description: "Did you send it?",
      from: { label: "Helpdesk #1", ref: "1" },
    },
  ]);
  const { ticket, messages } = await app.run(getTicket, { ticket: 1 });
  expect(ticket.issue).toEqual({ key: "OPS-7", title: "Credit note for the return" });
  expect(messages.at(-1)?.text).toBe("OPS-7 created in Tasks by Ada Martin");
});

test("without Tasks nothing changes", async () => {
  const { app } = await withTicket();
  await expect(app.run(createIssue, { ticket: 1, team: "OPS" })).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
  expect((await app.run(getTicket, { ticket: 1 })).ticket.issue).toBeNull();
});
