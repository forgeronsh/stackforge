import { expect, test } from "vitest";

import { withSpace } from "../../../test-app.ts";
import { listInbox } from "../queries/list-inbox.query.ts";
import { askAccess } from "./ask-access.action.ts";

test("the owner hears once of who asks, who learns nothing", async () => {
  const { app, ada, bob, page } = await withSpace();
  const { id } = await page("Returns", { draft: true });
  expect(await bob.run(askAccess, { page: id })).toEqual(
    await bob.run(askAccess, { page: "pg_none" }),
  );
  await app.clock.advance("1 minute");
  await bob.run(askAccess, { page: id });
  await app.clock.advance("1 minute");
  expect(await ada.run(listInbox, {})).toMatchObject([
    { kind: "access", actorId: "p_bob", page: { title: "Returns" } },
  ]);
  expect(await bob.run(listInbox, {})).toEqual([]);
});
