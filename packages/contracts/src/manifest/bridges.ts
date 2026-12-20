import { canonicalDigest } from "../canonical.ts";
import type { Manifest } from "./schema.ts";

/*
 * Bridges v1: versioned contracts between apps. A provider publishes existing actions or
 * queries under stable names (`bridges.provides`), each with the hash of its contract; a
 * consumer keeps its own copy of the contract, the build computes the same hash from it and
 * writes it in `bridges.consumes`. At run time and at install, the two hashes are compared:
 * the same string means the same contract.
 */

/**
 * Keys of a JSON Schema that only describe: removed before hashing, so that a better
 * description, an example or a default changes nothing for the consumers.
 */
const ANNOTATIONS = new Set([
  "$schema",
  "$comment",
  "title",
  "description",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/** Keys whose value is a map of names to schemas: the names are data, not keywords. */
const SCHEMA_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

/** A JSON Schema without its annotations, at every level. */
export function contractShape(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(contractShape);
  if (schema === null || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (ANNOTATIONS.has(key)) continue;
    if (
      SCHEMA_MAPS.has(key) &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, sub]) => [
          name,
          contractShape(sub),
        ]),
      );
    } else {
      out[key] = contractShape(value);
    }
  }
  return out;
}

/**
 * The hash of a bridge operation: the digest of the canonical JSON of `{ input, output, major }`,
 * where input and output are the JSON Schemas of the action without their annotations. A
 * description, an example, a default or a minor version changes nothing; a field does. The
 * provider's build computes it from the action, the consumer's from its own copy.
 */
export function bridgeOperationHash(
  input: unknown,
  output: unknown,
  major: number,
): Promise<string> {
  return canonicalDigest({
    input: contractShape(input ?? null),
    output: contractShape(output ?? null),
    major,
  });
}

export function majorOf(version: string): number {
  return Number.parseInt(version.split(".")[0] ?? "0", 10);
}

/** Operations whose declared hash does not match their schemas, by name. */
export async function staleBridgeHashes(manifest: Manifest): Promise<string[]> {
  const stale: string[] = [];
  for (const [name, op] of Object.entries(manifest.bridges.provides)) {
    const action = manifest.actions[op.action];
    if (action === undefined) continue;
    const input = manifest.schemas[action.input];
    const output = action.output === undefined ? undefined : manifest.schemas[action.output];
    if ((await bridgeOperationHash(input, output, majorOf(op.version))) !== op.hash)
      stale.push(name);
  }
  return stale;
}

/** The digest admins see next to a release: the permissions and data sections alone. */
export function permissionsDigest(manifest: Manifest): Promise<string> {
  return canonicalDigest({ permissions: manifest.permissions, data: manifest.data });
}

export type ConsumedBridge = Manifest["bridges"]["consumes"][string];
export type ProvidedBridges = Manifest["bridges"]["provides"];

/** Where a consumed operation leads, or why it leads nowhere. */
export type BridgeTarget =
  | { ok: true; action: string }
  | { ok: false; kind: "unavailable" | "precondition_failed"; message: string };

/**
 * Finds a consumed operation among what the provider publishes now: `provides` is the
 * provider's `bridges.provides` (undefined when it is not installed). The major version and the
 * hash must both match.
 */
export function resolveBridge(
  consumed: ConsumedBridge,
  provides: ProvidedBridges | undefined,
): BridgeTarget {
  const name = `${consumed.app} / ${consumed.operation}`;
  if (provides === undefined)
    return {
      ok: false,
      kind: "unavailable",
      message: `The app ${consumed.app} is not installed in this Organization.`,
    };
  const op = provides[consumed.operation];
  if (op === undefined)
    return {
      ok: false,
      kind: "precondition_failed",
      message: `The installed version of ${consumed.app} publishes no operation ${consumed.operation}.`,
    };
  if (majorOf(op.version) !== consumed.major)
    return {
      ok: false,
      kind: "precondition_failed",
      message: `${name} is at major version ${majorOf(op.version)}; this app was built for ${consumed.major}.`,
    };
  if (op.hash !== consumed.hash)
    return {
      ok: false,
      kind: "precondition_failed",
      message: `The contract of ${name} changed since this app was built (SF2008).`,
    };
  return { ok: true, action: op.action };
}

/** An installed app that uses a bridge a new release would break. */
export interface BrokenConsumer {
  app: string;
  name: string;
  operation: string;
  reason: string;
}

/**
 * The installed consumers a new release of `provider` would break: each consumed operation of
 * that app must still resolve against the release's `provides`.
 */
export function bridgeBreaks(
  provider: string,
  provides: ProvidedBridges,
  installed: readonly { app: string; consumes: Manifest["bridges"]["consumes"] }[],
): BrokenConsumer[] {
  const broken: BrokenConsumer[] = [];
  for (const consumer of installed) {
    if (consumer.app === provider) continue;
    for (const [name, consumed] of Object.entries(consumer.consumes)) {
      if (consumed.app !== provider) continue;
      const target = resolveBridge(consumed, provides);
      if (!target.ok)
        broken.push({
          app: consumer.app,
          name,
          operation: consumed.operation,
          reason: target.message,
        });
    }
  }
  return broken;
}
