import { uploadFile } from "@stackforge/sdk/pages";
import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { fileUrl } from "../queries/file-url.query.ts";
import { getTicket } from "../queries/get-ticket.query.ts";
import { attachFile } from "./attach-file.action.ts";
import { replyTicket } from "./reply-ticket.action.ts";

test("a file sent by the page goes with the reply, and downloads from the ticket", async () => {
  const { app } = await withTicket();
  const file = new File(["the slip"], "delivery slip.pdf", { type: "application/pdf" });
  const { key, name, upload } = await app.run(attachFile, {
    name: file.name,
    size: file.size,
    type: file.type,
  });
  await uploadFile(upload, file, { fetch: app.fetch });
  await app.run(replyTicket, { ticket: 1, text: "Here it is", files: [{ key, name }] });
  await app.clock.advance("1 minute");
  expect(app.outbox.email[0]).toMatchObject({
    content: { attachments: [{ filename: "delivery slip.pdf" }] },
  });
  const message = (await app.run(getTicket, { ticket: 1 })).messages.at(-1);
  const { url } = await app.run(fileUrl, { messageId: message?.id ?? "", key });
  expect(await (await app.fetch(url)).text()).toBe("the slip");
});

test("a file over 10 MB is refused before it is sent", async () => {
  const { app } = await withTicket();
  await expect(
    app.run(attachFile, { name: "film.mov", size: 11 * 1024 * 1024 }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
