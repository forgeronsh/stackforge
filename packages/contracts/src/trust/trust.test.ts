import { describe, expect, it } from "vitest";

import type { ReleasePredicate } from "../bundle/signature.ts";
import { CONTRACT_SCHEMAS } from "../registry.ts";
import { jsonCases } from "../testing.ts";
import {
  clearanceProblems,
  compareSemver,
  countersignProblems,
  isReservedAppId,
  partnerApprovalProblems,
  revocationsStale,
  revokedSet,
  trustRootProblems,
} from "./rules.ts";
import {
  ClearanceSchema,
  CountersignSchema,
  PartnerApprovalSchema,
  RevocationsSchema,
  TrustEnvelopeSchema,
  TrustRootSchema,
} from "./schema.ts";
import { importTicketKey, issueTicket, verifyTicket } from "./ticket.ts";
import { verifyTrustEnvelope } from "./verify.ts";

const TRUST = [
  "trust-root",
  "trust-envelope",
  "identity",
  "countersign",
  "clearance",
  "partner-approval",
  "revocations",
  "ticket-claims",
  "runtime-release",
  "integrity-report",
  "integrity-verdict",
];

describe.each(TRUST)("C9 %s fixtures through Zod", (name) => {
  const schema = CONTRACT_SCHEMAS[name]!;
  it.each(jsonCases(`${name}/valid`))("accepts valid/%s", (_, value) => {
    expect(schema.safeParse(value).error?.issues ?? []).toEqual([]);
  });
  it.each(jsonCases(`${name}/invalid`))("refuses invalid/%s", (_, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe("trust root rules", () => {
  it("finds no problem in the valid roots", () => {
    for (const [, value] of jsonCases("trust-root/valid"))
      expect(trustRootProblems(TrustRootSchema.parse(value))).toEqual([]);
  });
  it.each([
    ["duplicate-authority", "duplicate_authority"],
    ["missing-review", "missing_forgeron_role"],
  ])("invalid-rules/%s gives %s", (file, problem) => {
    const value = Object.fromEntries(jsonCases("trust-root/invalid-rules"))[file];
    expect(trustRootProblems(TrustRootSchema.parse(value))).toContain(problem);
  });
});

describe("signed fixtures", () => {
  const root = TrustRootSchema.parse(Object.fromEntries(jsonCases("trust-root/valid")).forgeron);
  const envelopes = Object.fromEntries(jsonCases("trust-envelope/valid"));
  const now = "2026-12-18T00:00:00Z";

  it("verifies the Clearance by the review key", async () => {
    const result = await verifyTrustEnvelope(TrustEnvelopeSchema.parse(envelopes.clearance), root, {
      roles: ["review"],
      now,
    });
    expect(result.ok && result.by).toBe("forgeron-review-2026");
    expect(result.ok && ClearanceSchema.parse(result.payload)).toMatchObject({
      app: "moreau.payroll",
    });
  });

  it("verifies the Countersign by identity-ca, the passkey signature kept beside it", async () => {
    const envelope = TrustEnvelopeSchema.parse(envelopes.countersign);
    expect(envelope.signatures[0]!.webauthn).toBeDefined();
    const result = await verifyTrustEnvelope(envelope, root, { roles: ["identity-ca"], now });
    expect(result.ok && CountersignSchema.parse(result.payload).organization).toBe("moreau");
  });

  it("refuses a Clearance checked against the wrong role, a changed payload or a past key", async () => {
    const envelope = TrustEnvelopeSchema.parse(envelopes.clearance);
    expect(await verifyTrustEnvelope(envelope, root, { roles: ["identity-ca"], now })).toEqual({
      ok: false,
      problem: "no_trusted_signature",
    });
    const changed = {
      ...envelope,
      payload: btoa(atob(envelope.payload).replace("T-201", "T-202")),
    };
    expect(await verifyTrustEnvelope(changed, root, { roles: ["review"], now })).toEqual({
      ok: false,
      problem: "no_trusted_signature",
    });
    expect(
      await verifyTrustEnvelope(envelope, root, { roles: ["review"], now: "2026-11-01T00:00:00Z" }),
    ).toEqual({ ok: false, problem: "authority_not_valid_now" });
  });
});

describe("compareSemver", () => {
  it.each([
    ["1.0.0", "1.0.0", 0],
    ["1.0.0", "2.0.0", -1],
    ["1.10.0", "1.9.9", 1],
    ["1.0.0-beta.2", "1.0.0", -1],
    ["1.0.0-beta.2", "1.0.0-beta.10", -1],
    ["1.0.0-alpha", "1.0.0-alpha.1", -1],
    ["1.0.0+build.5", "1.0.0", 0],
  ])("%s against %s is %i", (a, b, expected) => {
    expect(compareSemver(a, b)).toBe(expected);
  });
});

describe("Clearance", () => {
  const clearance = ClearanceSchema.parse(
    Object.fromEntries(jsonCases("clearance/valid"))["organization-bound"],
  );
  const release: Pick<ReleasePredicate, "app" | "signedFor"> = {
    app: { id: "moreau.payroll", version: "2.1.0" },
    signedFor: "moreau",
  };
  const context = {
    permission: "system.usage.manage",
    organization: "moreau",
    now: "2026-12-18T00:00:00Z",
    revoked: new Set<string>(),
  };

  it("applies to a release signed for its organization, in its server", () => {
    expect(clearanceProblems(clearance, release, context)).toEqual([]);
  });
  it("does not apply in another organization's server", () => {
    expect(clearanceProblems(clearance, release, { ...context, organization: "dupont" })).toEqual([
      "clearance_other_organization",
    ]);
  });
  it("does not apply to a release that is not signed for the organization", () => {
    expect(clearanceProblems(clearance, { ...release, signedFor: undefined }, context)).toEqual([
      "clearance_other_organization",
    ]);
  });
  it("does not cover an earlier version, another permission or a revoked grant", () => {
    expect(
      clearanceProblems(
        clearance,
        { ...release, app: { id: "moreau.payroll", version: "1.9.0" } },
        {
          ...context,
          permission: "system.settings.manage",
          revoked: new Set([`clearance:${clearance.id}`]),
        },
      ),
    ).toEqual(["clearance_revoked", "clearance_version_outside", "clearance_permission_missing"]);
  });
});

describe("Clearance granted in advance", () => {
  const cases = Object.fromEntries(jsonCases("clearance/valid"));
  const toPublishers = ClearanceSchema.parse(cases["granted-to-publishers"]);
  const toInstance = ClearanceSchema.parse(cases["granted-to-an-instance"]);
  const app = { id: "moreau.payroll", version: "2.1.0" };
  const context = {
    permission: "feature.ai-gateway",
    organization: "dupont",
    now: "2026-12-18T00:00:00Z",
    revoked: new Set<string>(),
  };

  it("lets a person, or an organization it names, in any app and any place", () => {
    const person = { app, account: "acct_01JFXAAAAAAAAAAAAAAAAAAPER" };
    expect(clearanceProblems(toPublishers, person, context)).toEqual([]);
    const organization = { app, owner: { kind: "organization" as const, handle: "moreau" } };
    expect(clearanceProblems(toPublishers, organization, context)).toEqual([]);
    expect(
      clearanceProblems(toPublishers, { app, account: "acct_01JFXAAAAAAAAAAAAAAAAAAPEB" }, context),
    ).toEqual(["clearance_other_publisher"]);
  });
  it("holds for the named instance only", () => {
    const there = {
      ...context,
      permission: "system.usage.manage",
      organization: "moreau",
      instance: "inst_01JFXAAAAAAAAAAAAAAAAAANST",
    };
    expect(clearanceProblems(toInstance, { app }, there)).toEqual([]);
    expect(clearanceProblems(toInstance, { app }, { ...there, instance: undefined })).toEqual([
      "clearance_other_organization",
    ]);
  });
  it("ends, within a year", () => {
    const person = { app, account: "acct_01JFXAAAAAAAAAAAAAAAAAAPER" };
    expect(
      clearanceProblems(toPublishers, person, { ...context, now: "2027-12-17T09:00:00Z" }),
    ).toEqual(["clearance_expired"]);
    const long = { ...toPublishers, expiresAt: "2028-12-17T09:00:00Z" };
    expect(clearanceProblems(long, person, context)).toEqual(["clearance_too_long"]);
  });
});

describe("Partner approval", () => {
  const approval = PartnerApprovalSchema.parse(jsonCases("partner-approval/valid")[0]![1]);
  const release = {
    app: "nordlys.crm",
    publisher: approval.publisher.account,
    permissions: ["data.read", "email.send"],
  };
  const context = { now: "2026-12-20T00:00:00Z", revoked: new Set<string>() };

  it("gives the badge to the app of its publisher, within the ceiling", () => {
    expect(partnerApprovalProblems(approval, release, context)).toEqual([]);
  });
  it("is above the ceiling when the app asks for more", () => {
    expect(
      partnerApprovalProblems(
        approval,
        { ...release, permissions: ["data.read", "data.delete"] },
        context,
      ),
    ).toEqual(["approval_above_ceiling"]);
  });
  it("is not for another app or another publisher", () => {
    expect(
      partnerApprovalProblems(
        approval,
        { ...release, app: "nordlys.other", publisher: "acct_x" },
        context,
      ),
    ).toEqual(["approval_other_app", "approval_other_publisher"]);
  });
  it("lapses when expired or revoked, and lasts 12 months at most", () => {
    expect(
      partnerApprovalProblems(approval, release, {
        now: "2028-01-01T00:00:00Z",
        revoked: new Set([`partner-approval:${approval.id}`]),
      }),
    ).toEqual(["approval_revoked", "approval_expired"]);
    expect(
      partnerApprovalProblems({ ...approval, expiresAt: "2029-01-01T00:00:00Z" }, release, context),
    ).toEqual(["approval_too_long"]);
  });
  it("reserves the forgeron. prefix", () => {
    expect(isReservedAppId("forgeron.admin")).toBe(true);
    expect(isReservedAppId("forgeronx.admin")).toBe(false);
  });
});

describe("Countersign", () => {
  const countersign = CountersignSchema.parse(jsonCases("countersign/valid")[0]![1]);
  const context = {
    account: countersign.member.account,
    organization: "moreau",
    scope: "seal-for-organization" as const,
    now: "2026-12-18T00:00:00Z",
    revoked: new Set<string>(),
  };
  it("lets the member seal for the organization", () => {
    expect(countersignProblems(countersign, context)).toEqual([]);
  });
  it("does not let them submit, nor anyone else use it", () => {
    expect(
      countersignProblems(countersign, { ...context, scope: "submit", account: "acct_x" }),
    ).toEqual(["countersign_other_member", "countersign_scope_missing"]);
  });
});

describe("revocations", () => {
  const list = RevocationsSchema.parse(jsonCases("revocations/valid")[0]![1]);
  it("indexes entries by kind and subject", () => {
    expect(revokedSet(list).has(`bundle:${list.entries[2]!.subject}`)).toBe(true);
  });
  it("is stale 30 days after nextUpdate, not before", () => {
    expect(revocationsStale(list, "2027-01-16T00:00:00Z")).toBe(false);
    expect(revocationsStale(list, "2027-01-18T00:00:00Z")).toBe(true);
  });
});

describe("host ticket sft1", () => {
  const raw = new Uint8Array(32).fill(7);
  const claims = jsonCases("ticket-claims/valid").map(([, v]) => v)[1] as never;

  it("round-trips and gives back the claims", async () => {
    const key = await importTicketKey(raw);
    const ticket = await issueTicket(claims, key);
    expect(ticket).toMatch(/^sft1\./);
    const result = await verifyTicket(ticket, key, { app: "moreau.crm", now: 1797498100 });
    expect(result).toEqual({ ok: true, claims });
  });

  it("refuses a forged, expired, early or foreign ticket", async () => {
    const key = await importTicketKey(raw);
    const other = await importTicketKey(new Uint8Array(32).fill(8));
    const ticket = await issueTicket(claims, key);
    const at = { app: "moreau.crm", now: 1797498100 };
    expect(await verifyTicket(ticket, other, at)).toEqual({ ok: false, problem: "bad_mac" });
    expect(await verifyTicket(`${ticket.slice(0, -2)}AA`, key, at)).toEqual({
      ok: false,
      problem: "bad_mac",
    });
    expect(await verifyTicket(ticket, key, { ...at, now: 1797502000 })).toEqual({
      ok: false,
      problem: "expired",
    });
    expect(await verifyTicket(ticket, key, { ...at, now: 1797490000 })).toEqual({
      ok: false,
      problem: "not_yet_valid",
    });
    expect(await verifyTicket(ticket, key, { ...at, app: "moreau.hr" })).toEqual({
      ok: false,
      problem: "wrong_app",
    });
    expect(await verifyTicket("Bearer abc", key, at)).toEqual({ ok: false, problem: "malformed" });
  });

  it("refuses to issue a request ticket longer than 15 minutes", async () => {
    const key = await importTicketKey(raw);
    const [, user] = jsonCases("ticket-claims/valid").find(([n]) => n === "user")!;
    await expect(
      issueTicket({ ...(user as object), exp: 1797498000 + 3600 } as never, key),
    ).rejects.toThrow(/at most 900 s/);
  });

  it("reads the ticket the Rust host issues (crates/sf-host/src/tickets.rs)", async () => {
    const key = await importTicketKey(Uint8Array.from({ length: 32 }, (_, i) => i));
    const fromRust =
      "sft1.eyJhY3RvciI6eyJraW5kIjoiam9iIiwibmFtZSI6Im5pZ2h0bHktc3luYyIsInJ1biI6Im5pZ2h0bHktc3luY0AyMDI2LTEyLTE3VDAyOjAwOjAwWiJ9LCJhcHAiOiJtb3JlYXUuY3JtIiwiZXhwIjoxNzk3NTAxNjAwLCJob3N0IjoiaW5zdC1tb3JlYXUtMSIsImlhdCI6MTc5NzQ5ODAwMCwicmlkIjoicnVuX25pZ2h0bHkiLCJ2IjoxfQ.MLgMDg4Rbe7L1Yh4kWBhK_kyDMtNMd2l-EZLc659uPk";
    const result = await verifyTicket(fromRust, key, { app: "moreau.crm", now: 1797498060 });
    expect(result).toEqual({
      ok: true,
      claims: {
        v: 1,
        host: "inst-moreau-1",
        app: "moreau.crm",
        rid: "run_nightly",
        actor: { kind: "job", name: "nightly-sync", run: "nightly-sync@2026-12-17T02:00:00Z" },
        iat: 1797498000,
        exp: 1797501600,
      },
    });
  });
});
