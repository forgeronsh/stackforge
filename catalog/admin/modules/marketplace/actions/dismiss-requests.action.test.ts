import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listMarketplace } from "../queries/list-marketplace.query.ts";
import { dismissRequests } from "./dismiss-requests.action.ts";
import { requestApp } from "./request-app.action.ts";

test("an admin drops the requests for an app", async () => {
  const { camille, jules } = mount();
  await jules.run(requestApp, { app: "forgeron.tasks" });
  await camille.run(dismissRequests, { app: "forgeron.tasks" });
  expect((await camille.run(listMarketplace, {})).requests).toEqual([]);
});
