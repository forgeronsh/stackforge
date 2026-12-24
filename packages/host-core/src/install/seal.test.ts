import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { TrustRootSchema, type TrustEnvelope } from "@stackforge/contracts/trust";
import { describe, expect, it } from "vitest";

import { verifySeals } from "./seal.ts";

interface Case {
  name: string;
  digest: string;
  signature: unknown;
  asks: { appId: string; version: string; permissions: string[] };
  clearances: TrustEnvelope[];
  policy: {
    root: unknown;
    revoked: string[];
    stolenSince?: Record<string, string>;
    organization: string;
    developerMode: boolean;
    onlyTrusted?: boolean;
    officialBuildsOnly?: boolean;
    instance?: string;
    isolation?: string[];
  };
  now: string;
  expected: { ok: unknown } | { refused: string };
}

const file = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../../fixtures/install/seal-parity.json", import.meta.url)),
    "utf8",
  ),
) as { cases: Case[] };

describe("seal checks at install, the same as sf-install", () => {
  it.each(file.cases.map((c) => [c.name, c] as const))("%s", async (_, c) => {
    const checked = await verifySeals(
      c.digest,
      c.signature === null ? null : new TextEncoder().encode(JSON.stringify(c.signature)),
      c.asks,
      c.clearances,
      {
        root: TrustRootSchema.parse(c.policy.root),
        revoked: new Set(c.policy.revoked),
        stolenSince: new Map(Object.entries(c.policy.stolenSince ?? {})),
        organization: c.policy.organization,
        developerMode: c.policy.developerMode,
        onlyTrusted: c.policy.onlyTrusted ?? false,
        officialBuildsOnly: c.policy.officialBuildsOnly ?? false,
        instance: c.policy.instance,
        isolation: c.policy.isolation,
      },
      c.now,
    );
    expect(
      checked.ok
        ? {
            ok: {
              distribution: checked.distribution,
              sealedBy: checked.sealedBy,
              expiresAt: checked.expiresAt,
              level: checked.level,
              levelNote: checked.levelNote,
              publisher: checked.publisher,
              relies: checked.relies,
              partner: checked.partner,
            },
          }
        : { refused: checked.code },
    ).toEqual(c.expected);
  });

  it("refuses bytes that are not a signature envelope", async () => {
    const c = file.cases[0]!;
    const checked = await verifySeals(
      c.digest,
      new TextEncoder().encode("{"),
      c.asks,
      [],
      {
        root: TrustRootSchema.parse(c.policy.root),
        revoked: new Set(),
        organization: c.policy.organization,
        developerMode: false,
      },
      c.now,
    );
    expect(checked).toMatchObject({ ok: false, code: "SF6003" });
  });

  it.each(["sealed-by-the-organization", "an-official-seal", "no-signature-in-developer-mode"])(
    "official builds only refuses %s (SF6033)",
    async (name) => {
      const c = file.cases.find((x) => x.name === name)!;
      const checked = await verifySeals(
        c.digest,
        c.signature === null ? null : new TextEncoder().encode(JSON.stringify(c.signature)),
        c.asks,
        c.clearances,
        {
          root: TrustRootSchema.parse(c.policy.root),
          revoked: new Set(c.policy.revoked),
          organization: c.policy.organization,
          developerMode: c.policy.developerMode,
          officialBuildsOnly: true,
        },
        c.now,
      );
      expect(checked).toMatchObject({ ok: false, code: "SF6033" });
    },
  );
});
