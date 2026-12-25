import { table } from "@stackforge/sdk";

import { Message } from "../../domain/entities/message.entity.ts";

export const messages = table("messages", {
  description: "The conversation of each ticket: messages, notes, side chats and events.",
  row: Message,
  indexes: [
    ["ticketId", "at"],
    ["kind", "at"],
  ],
  search: { text: 1 },
});
