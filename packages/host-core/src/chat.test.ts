import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { chatAnswer, chatBody, chatTool, type OutgoingChat } from "./chat.ts";

interface Cases {
  tools: { address: string; tool: string | null }[];
  bodies: {
    name: string;
    origin: string | null;
    message: OutgoingChat;
    slack: unknown;
    teams: unknown;
  }[];
  answers: { status: number; retry_after: string | null; body: string; answer: unknown }[];
}
const file = new URL("../../../fixtures/chat/cases.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as Cases;

describe("a message for a chat tool", () => {
  it.each(cases.tools)("$address posts to $tool", ({ address, tool }) => {
    expect(chatTool(address)).toBe(tool);
  });

  it.each(cases.bodies)("$name", ({ message, origin, slack, teams }) => {
    expect(chatBody("slack", message, origin)).toEqual(slack);
    expect(chatBody("teams", message, origin)).toEqual(teams);
  });

  it.each(cases.answers)("an answer $status", ({ status, retry_after, body, answer }) => {
    expect(chatAnswer(status, retry_after, body)).toEqual(answer);
  });
});
