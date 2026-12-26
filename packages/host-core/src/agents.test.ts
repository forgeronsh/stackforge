import { expect, test } from "vitest";

import { operations } from "@stackforge/contracts/host-api";

import fixtures from "../../../fixtures/connectors/agent.json" with { type: "json" };
import { agentAddress, readAgentAnswer, type AgentCall } from "./agents.ts";
import { Failure } from "./failure.ts";

test.each(fixtures.addresses)("the address of an agent: $text", ({ text, read }) => {
  expect(agentAddress(text)).toEqual(read);
});

/** What an answer gives, or the refusal it throws. */
const read = (op: AgentCall["op"], answer: Record<string, unknown>) => {
  try {
    return { ok: true, result: readAgentAnswer(op, answer) };
  } catch (error) {
    if (Failure.is(error)) return { ok: false, error: error.error };
    throw error;
  }
};
const query = (answer: Record<string, unknown>) => read("connector.query", answer);

test.each(fixtures.calls)("the answer of an agent: $name", ({ frame, answer }) => {
  const op = frame.op as AgentCall["op"];
  const { target: _target, write: _write, id: _id, op: _op, ...args } = frame;
  const given = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null));
  expect(operations[op].args.safeParse(given).success).toBe(true);
  const { id: _, ...said } = answer;
  expect(read(op, answer)).toMatchObject(said);
});

test("an agent says nothing about the app or the host", () => {
  const unavailable = { ok: false, error: { kind: "unavailable" } };
  expect(query({ ok: true, result: { rows: "all" } })).toMatchObject(unavailable);
  expect(query({ ok: false, error: { kind: "internal", message: "x" } })).toMatchObject({
    error: { kind: "unavailable", message: "x" },
  });
  expect(query({ ok: false })).toMatchObject(unavailable);
});
