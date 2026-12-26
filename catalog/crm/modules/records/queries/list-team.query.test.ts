import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listTeam } from "./list-team.query.ts";

test("the colleagues by name", async () => {
  expect((await mount().run(listTeam, {})).map((p) => p.name)).toEqual(["Ada Roy", "Bob Morel"]);
});
