/**
 * The agents: programs an Organization runs inside its own network, which call it and answer for
 * what it cannot reach, an API or a database (`agent://paris/sales`). The addresses and the
 * passwords stay in the agent's own file; here is only the name it gives each of them.
 *
 * `crates/sf-serve/src/agent.rs` is the agent; `fixtures/connectors/agent.json` holds both sides
 * to the same messages.
 */
import {
  hostError,
  operations,
  type HostErrorKind,
  type OpResult,
} from "@stackforge/contracts/host-api";

import { Failure } from "./failure.ts";
import type { HttpHeader } from "./http.ts";
import type { SqlParam } from "./sql/value.ts";

/** Where an agent calls its Organization, and what proves which one it is. */
export const AGENT_PATH = "/_sf/agent";

/** What an agent sends to say it is there, and hears back. */
export const AGENT_PING = "ping";
export const AGENT_PONG = "pong";

const ADDRESS = /^agent:\/\/([a-z0-9][a-z0-9-]{0,62})\/([a-z0-9][a-z0-9_-]{0,62})$/;

/** The agent and the name in its file, or null when it is no address of an agent. */
export function agentAddress(text: string): { agent: string; target: string } | null {
  const [, agent, target] = ADDRESS.exec(text) ?? [];
  return agent === undefined || target === undefined ? null : { agent, target };
}

/** A call an agent makes in the place of the host. */
export type AgentCall = { target: string } & (
  | {
      op: "connector.fetch";
      path: string;
      method: string;
      headers: HttpHeader[];
      /** In base64. */
      body: string | null;
    }
  | { op: "connector.query"; write: boolean; sql: string; params: readonly SqlParam[] }
);

/** The refusals an agent may give: those of a call outside, and nothing about the app itself. */
const REFUSALS = [
  "constraint_failed",
  "forbidden_statement",
  "malformed_call",
  "permission_denied",
  "sql_error",
  "timeout",
  "too_large",
  "unavailable",
] as const satisfies readonly HostErrorKind[];

/** What an agent's answer says, once read: it runs on a machine that is not ours. */
export function readAgentAnswer(
  op: AgentCall["op"],
  answer: Record<string, unknown>,
): OpResult<"connector.fetch"> | OpResult<"connector.query"> {
  if (answer["ok"] === true) {
    const read = operations[op].result.safeParse(answer["result"]);
    if (read.success) return read.data;
    throw new Failure(hostError("unavailable", "The agent gave an answer that cannot be read."));
  }
  const { kind, message } = (answer["error"] ?? {}) as Record<string, unknown>;
  throw new Failure(
    hostError(
      REFUSALS.find((known) => known === kind) ?? "unavailable",
      typeof message === "string" ? message.slice(0, 1000) : "The agent did not answer.",
    ),
  );
}
