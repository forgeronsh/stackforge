import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuditEvent, HostReply, RecordingHeader } from "@stackforge/contracts/host-api";

import { at, mismatches, substitute } from "./match.ts";
import { GuaranteeGroup, headerFor, type Guarantee } from "./schema.ts";

/** The folder of the host-api/1 guarantees, which the Rust runner reads too. */
export const GUARANTEES_DIR = fileURLToPath(
  new URL("../guarantees/host-api/", import.meta.url).href,
);

/** Every group of guarantees, in file order. */
export function loadGroups(dir = GUARANTEES_DIR): GuaranteeGroup[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => GuaranteeGroup.parse(JSON.parse(readFileSync(join(dir, name), "utf8"))));
}

/** A host under test, fresh for each guarantee. */
export interface HostUnderTest {
  call(call: unknown): HostReply | Promise<HostReply>;
  audit(): readonly AuditEvent[] | Promise<readonly AuditEvent[]>;
  close?(): void | Promise<void>;
}

/** An implementation of host-api/1: opens a host on a header. */
export interface Implementation {
  name: string;
  open(header: RecordingHeader): HostUnderTest | Promise<HostUnderTest>;
}

/** The outcome of one guarantee. */
export interface Outcome {
  id: string;
  title: string;
  group: string;
  passed: boolean;
  failures: string[];
}

/** A message is for people, never part of the contract. */
function withoutMessage(reply: HostReply): unknown {
  return reply.ok ? reply : { ...reply, error: { ...reply.error, message: undefined } };
}

/** Runs one guarantee on a fresh host. */
export async function runGuarantee(
  implementation: Implementation,
  group: GuaranteeGroup,
  guarantee: Guarantee,
): Promise<Outcome> {
  const failures: string[] = [];
  const host = await implementation.open(headerFor(group, guarantee));
  const saved: Record<string, unknown> = {};
  try {
    for (const [index, step] of guarantee.steps.entries()) {
      const where = `step ${index + 1} (${String(step.call.op)})`;
      const before = (await host.audit()).length;
      const reply = await host.call(substitute(step.call, saved));
      for (const problem of mismatches(step.expect, withoutMessage(reply), saved))
        failures.push(`${where}: reply ${problem}`);
      for (const [name, pointer] of Object.entries(step.save ?? {}))
        saved[name] = at(reply, pointer);
      const audit = await host.audit();
      if (step.audit !== undefined) {
        const added = audit.slice(before).map((event) => ({
          op: event.op,
          decision: event.decision,
          reason: event.reason,
          data_domain: event.data_domain,
          actor_id: event.actor.id,
          ...(event.op === "audit.record" || event.op === "ai.generate"
            ? { resource: event.resource, details: event.details }
            : {}),
        }));
        for (const problem of mismatches(step.audit, added))
          failures.push(`${where}: audit ${problem}`);
      }
      if (step.audit_excludes !== undefined && JSON.stringify(audit).includes(step.audit_excludes))
        failures.push(`${where}: the audit holds ${JSON.stringify(step.audit_excludes)}`);
      if (step.audit_chain === true) {
        if (audit.length === 0) failures.push(`${where}: no audit event to chain`);
        for (const [i, event] of audit.entries()) {
          const prev = i === 0 ? null : (audit[i - 1]?.hash ?? null);
          if (event.prev_hash !== prev || !/^sha256:[0-9a-f]{64}$/.test(event.hash))
            failures.push(`${where}: audit event ${i + 1} does not chain to the one before`);
        }
      }
    }
  } finally {
    await host.close?.();
  }
  return {
    id: guarantee.id,
    title: guarantee.title,
    group: group.group,
    passed: failures.length === 0,
    failures,
  };
}

/** Runs every guarantee and gives one outcome each. */
export async function runSuite(
  implementation: Implementation,
  groups = loadGroups(),
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const group of groups)
    for (const guarantee of group.guarantees)
      outcomes.push(await runGuarantee(implementation, group, guarantee));
  return outcomes;
}

/** The report of a run, one line per guarantee. */
export function report(implementation: string, outcomes: readonly Outcome[]): string {
  const passed = outcomes.filter((o) => o.passed).length;
  const lines = outcomes.map(
    (o) =>
      `${o.passed ? "pass" : "FAIL"}  ${o.id.padEnd(13)} ${o.title}${o.failures.map((f) => `\n        ${f}`).join("")}`,
  );
  return [`host-api/1 conformance, ${implementation}: ${passed}/${outcomes.length}`, ...lines].join(
    "\n",
  );
}
