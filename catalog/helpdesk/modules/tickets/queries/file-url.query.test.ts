import { expect, test } from "vitest";

import { withTicket } from "../../../test-app.ts";
import { fileUrl } from "./file-url.query.ts";
import { getTicket } from "./get-ticket.query.ts";

test("a key that is not in the message opens nothing", async () => {
  const { app } = await withTicket();
  const messageId = (await app.run(getTicket, { ticket: 1 })).messages[0]?.id ?? "";
  await expect(app.run(fileUrl, { messageId, key: "files/fl_9/secret.pdf" })).rejects.toMatchObject(
    { code: "NOT_FOUND" },
  );
});
