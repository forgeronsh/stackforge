import { canonicalDigest } from "../canonical.ts";
import type { Manifest } from "./schema.ts";

/**
 * The hash of a bridge operation: the digest of the canonical JSON of
 * `{ input, output, major }`, where input and output are the JSON Schemas of the action. A
 * description or a minor version changes nothing; a field does.
 */
export function bridgeOperationHash(
  input: unknown,
  output: unknown,
  major: number,
): Promise<string> {
  return canonicalDigest({ input, output: output ?? null, major });
}

function major(version: string): number {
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
    if ((await bridgeOperationHash(input, output, major(op.version))) !== op.hash) stale.push(name);
  }
  return stale;
}

/** The digest admins see next to a release: the permissions and data sections alone. */
export function permissionsDigest(manifest: Manifest): Promise<string> {
  return canonicalDigest({ permissions: manifest.permissions, data: manifest.data });
}
