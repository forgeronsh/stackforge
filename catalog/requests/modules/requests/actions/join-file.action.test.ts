import { uploadFile } from "@stackforge/sdk/pages";
import { expect, test } from "vitest";

import { mount, people } from "../../../test-app.ts";
import { joinFile } from "./join-file.action.ts";
import { openFile } from "./open-file.action.ts";
import { sendRequest } from "./send-request.action.ts";

test("a file goes with its request, to those who see it", async () => {
  const app = await mount();
  const lea = app.as(people.lea);
  const bytes = new Blob(["%PDF quote"], { type: "application/pdf" });
  const file = { name: "Quote.pdf", size: bytes.size };
  const { key, upload } = await lea.run(joinFile, { ...file, type: bytes.type });
  const values = { title: "Saw", why: "Broken" };
  const send = () => lea.run(sendRequest, { type: "other", values, files: [{ ...file, key }] });
  // Before it arrived, it cannot be joined.
  await expect(send()).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await uploadFile(upload, bytes, { fetch: (url, init) => lea.fetch(url, init) });
  const { id } = await send();
  const { url } = await app.as(people.ines).run(openFile, { id, key });
  expect(await (await app.fetch(url)).text()).toBe("%PDF quote");
  await expect(app.as(people.tom).run(openFile, { id, key })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(lea.run(openFile, { id, key: "up/tom/x" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});
