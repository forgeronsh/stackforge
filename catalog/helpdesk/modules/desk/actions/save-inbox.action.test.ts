import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getDesk } from "../queries/get-desk.query.ts";
import { saveInbox } from "./save-inbox.action.ts";

test("adds inboxes in order, then changes one", async () => {
  const app = mount();
  const support = await app.run(saveInbox, { name: "Support", address: "help@moreau.test" });
  await app.run(saveInbox, { name: "Billing", address: "billing@moreau.test" });
  await app.run(saveInbox, { id: support.id, signature: "The support team" });
  const { inboxes } = await app.run(getDesk, {});
  expect(inboxes.map((i) => [i.name, i.signature])).toEqual([
    ["Support", "The support team"],
    ["Billing", ""],
  ]);
});

test("two inboxes never have the same name; an agent does not change them", async () => {
  const app = mount();
  await app.run(saveInbox, { name: "Support", address: "help@moreau.test" });
  await expect(
    app.run(saveInbox, { name: "support", address: "other@moreau.test" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    app.as({ profile: "agent", id: "p_bob" }).run(saveInbox, { name: "IT", address: "i@m.test" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
