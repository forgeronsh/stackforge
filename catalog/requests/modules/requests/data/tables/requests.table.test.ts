import { readFileSync } from "node:fs";

import { FORMER_MEMBER, migrationSql } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { mount, people, sent } from "../../../../test-app.ts";
import { commentRequest } from "../../actions/comment-request.action.ts";
import { getRequest } from "../../queries/get-request.query.ts";
import { notes } from "./notes.table.ts";
import { requests } from "./requests.table.ts";

test("the migration of the requests module is up to date with its tables", () => {
  const path = new URL("../../../../migrations/20261225100100_requests.sql", import.meta.url);
  expect(readFileSync(path, "utf8")).toBe(migrationSql([requests, notes]));
});
test("a person who is erased is named nowhere, and their request stays", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await app.as(people.lea).run(commentRequest, { id, text: "Any news?" });
  await app.people.erase("lea");
  await app.people.erase("ines");
  const held = JSON.stringify([await app.rows(requests), await app.rows(notes)]);
  expect(held).not.toMatch(/"(lea|ines)"/);
  const { request } = await app.as(people.camille).run(getRequest, { id });
  expect(request.byId).toBe(FORMER_MEMBER);
});
