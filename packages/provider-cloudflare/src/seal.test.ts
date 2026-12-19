/** The build seal: signed by the release key, and accepted by the installer's checks. */
import { describe, expect, it } from "vitest";

import { verifySeals } from "@stackforge/host-core/install";

import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { localSigner } from "./signer.ts";
import { sealBuild, sealOfficialBuild } from "./seal.ts";

/** The build key of test/sealed.ts (seed 9), PKCS #8. */
const BUILD_KEY = btoa(
  String.fromCharCode(
    ...[
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04,
      0x20,
    ],
    ...new Array<number>(32).fill(9),
  ),
);

describe("the build seal", () => {
  it("seals a built bundle, and the installer accepts the seal", async () => {
    const signer = await localSigner("forgeron-release-test", BUILD_KEY);

    const built = await sealedBundle({
      org: "acme",
      app: "local.hello",
      version: "1.0.0",
      migrations: [],
    });
    const envelope = JSON.parse(atob(built.files["signature.json"] ?? "")) as {
      signatures: { role: string; dsseEnvelope: { payload: string } }[];
    };
    const publisher = envelope.signatures.find((s) => s.role === "publisher");
    const statement: unknown = JSON.parse(atob(publisher?.dsseEnvelope.payload ?? ""));

    expect(await sealBuild("sha256:" + "0".repeat(64), statement, signer)).toEqual({
      ok: false,
      reason: "other_bundle",
    });
    expect(await sealBuild(built.digest, { nope: 1 }, signer)).toEqual({
      ok: false,
      reason: "invalid_statement",
    });
    const sealed = await sealBuild(built.digest, statement, signer);
    expect(sealed.ok).toBe(true);

    // signature.json with this build seal in place of the test's own.
    const signatures = envelope.signatures.map((s) =>
      s.role === "build" && sealed.ok ? sealed.seal : s,
    );
    const signature = new TextEncoder().encode(JSON.stringify({ ...envelope, signatures }));
    const checked = await verifySeals(
      built.digest,
      signature,
      { appId: "local.hello", version: "1.0.0", permissions: [] },
      [],
      {
        root: trustRoot("acme") as never,
        revoked: new Set(),
        organization: "acme",
        developerMode: false,
      },
      "2026-12-17T12:00:00Z",
    );
    expect(checked).toMatchObject({ ok: true, distribution: "internal" });
    expect(checked.ok && checked.sealedBy).toContain("forgeron-release-test");
  });
});

describe("the official seal", () => {
  const statement = (app: string) => ({ predicate: { app: { id: app, version: "1.0.0" } } });
  const build = (app: string, attached: unknown[]) => ({
    record: async () => ({
      state: "built",
      digest: "sha256:" + "0".repeat(64),
      statement: statement(app),
    }),
    attachSeal: async (seal: unknown) => {
      attached.push(seal);
      return { ok: true as const };
    },
  });

  it("is made for a forgeron. app only", async () => {
    const signer = await localSigner("forgeron-official-test", BUILD_KEY);
    const attached: unknown[] = [];
    expect(await sealOfficialBuild(build("moreau.crm", attached), signer)).toEqual({
      ok: false,
      reason: "not_official",
    });
    expect(attached).toEqual([]);
    // A forgeron. app is then sealed like any build: the statement still has to be valid.
    const forgeron = await sealOfficialBuild(build("forgeron.hub", attached), signer);
    expect(forgeron).toMatchObject({ ok: false, reason: "invalid_statement" });
  });
});
