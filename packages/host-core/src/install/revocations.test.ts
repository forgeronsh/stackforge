/**
 * The revocation list on a server, the same as sf-install: `fixtures/install/revocations-parity.json`
 * holds the cases, written by `crates/sf-install/tests/revocations_parity.rs`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  TrustRootSchema,
  revokedSet,
  stolenSince,
  type Revocations,
} from "@stackforge/contracts/trust";
import { describe, expect, it } from "vitest";

import type { Release } from "./installer.ts";
import { acceptRevocations, revocationOf, shownLevel, staleRefusal } from "./revocations.ts";

interface Case {
  name: string;
  envelope: unknown;
  held: number;
  now: string;
  release: Release;
  developerMode: boolean;
  expected: unknown;
}

const file = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../../fixtures/install/revocations-parity.json", import.meta.url)),
    "utf8",
  ),
) as { root: unknown; cases: Case[] };
const root = TrustRootSchema.parse(file.root);

/** What a server that holds `list` says of the version of a case. */
function shownBy(list: Revocations, c: Case) {
  const revoked = revokedSet(list);
  const by = revocationOf(c.release, list.entries);
  const shown = shownLevel(c.release, revoked, c.now);
  const policy = { revoked, stolenSince: stolenSince(list), developerMode: c.developerMode };
  const stale = staleRefusal(c.release, policy, c.now);
  return {
    sequence: list.sequence,
    revokedBy: by === null ? null : `${by.kind}:${by.subject}`,
    reason: by?.reason ?? null,
    goesLive: stale?.code ?? "ok",
    level: shown.level,
    note: shown.note,
  };
}

describe("the revocation list on a server, the same as sf-install", () => {
  it.each(file.cases.map((c) => [c.name, c] as const))("%s", async (_, c) => {
    const accepted = await acceptRevocations(c.envelope, root, c.held, c.now);
    expect(accepted.ok ? shownBy(accepted.list, c) : { refused: accepted.code }).toEqual(
      c.expected,
    );
  });
});
