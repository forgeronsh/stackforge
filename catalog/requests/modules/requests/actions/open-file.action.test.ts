import { expect, test } from "vitest";

import { mount, people, sent } from "../../../test-app.ts";
import { openFile } from "./open-file.action.ts";

test("opens the files of the request and nothing else", async () => {
  const app = await mount();
  const { id } = await sent(app);
  await expect(app.as(people.lea).run(openFile, { id, key: "up/lea/other" })).rejects.toMatchObject(
    { code: "NOT_FOUND" },
  );
});
