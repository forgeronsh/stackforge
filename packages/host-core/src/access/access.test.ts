import { describe, expect, it } from "vitest";

import parity from "../../../../fixtures/access/parity.json" with { type: "json" };
import { AppAccess, type Grant, type Grants } from "./app.ts";
import { isId, ulid } from "./ids.ts";
import {
  BUILT_IN_TEAMS,
  PLATFORM_PERMISSIONS,
  expandPlatform,
  minimalPlatform,
  missingToGrant,
  platformPermissionsOf,
} from "./platform.ts";
import {
  DEFAULT_SESSION_POLICY as policy,
  appSessionExpiry,
  checkSession,
  freshPasskey,
  startSession,
  touchSession,
} from "./session.ts";
import { parseSubject, subjectsOf, type Subject } from "./subject.ts";

const DAY = 86_400;
const T0 = 1_797_500_000;

describe("app access, as the old engine and sf-core::access decide", () => {
  const app = new AppAccess(
    ["approve", "export"],
    Object.entries(parity.app.profiles).map(([name, p]) => [
      name,
      { grants: p.grants, default: p.default },
    ]),
  );

  it("gives the 400 answers of parity.json", () => {
    expect(parity.decisions.length).toBeGreaterThanOrEqual(100);
    for (const [i, c] of parity.decisions.entries()) {
      const subjects = subjectsOf(c.teams);
      const grants = Object.fromEntries(
        Object.entries(c.grants).map(([s, g]) => [parseSubject(s), g as Grant]),
      ) as Grants;
      const decision = app.decide(subjects, grants, c.level);
      expect(decision.decision === "allow", `case ${i}`).toBe(c.allowed);
      expect(app.levelsOf(subjects, grants).includes(c.level), `case ${i}`).toBe(c.allowed);
    }
  });

  it("says why", () => {
    const grants: Grants = {
      "team:sales": { kind: "profile", profile: "sales" },
      ...app.defaultGrants(),
    };
    expect(app.decide(subjectsOf(["sales"]), grants, "write")).toEqual({
      decision: "allow",
      by: [{ subject: "team:sales", via: { kind: "profile", profile: "sales" } }],
    });
    expect(app.decide(subjectsOf(["sales"]), grants, "approve")).toEqual({
      decision: "deny",
      missing: "approve",
    });
    expect(app.defaultGrants()).toEqual({
      "team:admin": { kind: "all" },
      everyone: { kind: "profile", profile: "viewer" },
    });
  });

  it("falls back to the smallest profile, the first by name on a tie", () => {
    const access = AppAccess.fromManifest({
      levels: { approve: "Approve" },
      profiles: {
        zed: { grants: ["read"] },
        alpha: { grants: ["write"] },
        big: { grants: ["read", "write"] },
      },
    });
    expect(access.defaultProfile()).toBe("alpha");
    expect(new AppAccess([], []).defaultProfile()).toBeNull();
  });

  it("reads subjects", () => {
    expect(parseSubject("team:sales")).toBe("team:sales");
    for (const bad of ["team:everyone", "team:S", "team:a", "sales", "team:-x", ""])
      expect(parseSubject(bad)).toBeNull();
    expect(subjectsOf(["sales", "admin", "sales", "Bad"])).toEqual<Subject[]>([
      "everyone",
      "team:admin",
      "team:sales",
    ]);
  });
});

describe("platform permissions, as sf-core::access::platform gives them", () => {
  it("gives the answers of parity.json", () => {
    expect(parity.platform.length).toBeGreaterThanOrEqual(100);
    for (const [i, c] of parity.platform.entries()) {
      const at = `platform case ${i}`;
      expect({ at, expanded: expandPlatform(c.held) }).toEqual({ at, expanded: c.expanded });
      expect({ at, missing: missingToGrant(c.held, c.wanted).sort() }).toEqual({
        at,
        missing: c.missing,
      });
      expect({ at, minimal: minimalPlatform(c.held).sort() }).toEqual({ at, minimal: c.minimal });
    }
  });

  it("names only declared permissions, and gives a developer their reads", () => {
    const names = new Set(PLATFORM_PERMISSIONS.map((p) => p.name));
    expect(names.size).toBe(PLATFORM_PERMISSIONS.length);
    for (const p of PLATFORM_PERMISSIONS)
      for (const i of p.implies) expect(names.has(i)).toBe(true);
    const developer = BUILT_IN_TEAMS.find((t) => t.id === "developer");
    expect(platformPermissionsOf(developer?.permissions ?? [])).toEqual([
      "apps.read",
      "apps.write",
      "apps.publish",
      "apps.data",
      "access.read",
      "marketplace.read",
    ]);
    expect(platformPermissionsOf(["*"])).toHaveLength(PLATFORM_PERMISSIONS.length);
  });
});

describe("sessions, as C10 says", () => {
  it("last fourteen days of idleness and thirty at most", () => {
    const s = startSession(policy, "passkey", T0);
    expect(s.expires).toBe(T0 + 14 * DAY);
    expect(checkSession(s, policy, true, T0 + 14 * DAY - 1)).toBeNull();
    expect(checkSession(s, policy, true, T0 + 14 * DAY)).toBe("expired");
    for (const day of [10, 20]) {
      const now = T0 + day * DAY;
      const expires = touchSession(s, policy, now);
      expect(expires).not.toBeNull();
      s.expires = expires ?? 0;
      s.touched = now;
    }
    expect(s.expires).toBe(T0 + 30 * DAY);
    expect(checkSession(s, policy, true, T0 + 30 * DAY)).toBe("expired");
    expect(appSessionExpiry(s, policy)).toBe(T0 + 30 * DAY);
  });

  it("move their end at most hourly, refuse revoked first, and want a recent passkey", () => {
    const s = startSession(policy, "passkey", T0);
    expect(touchSession(s, policy, T0 + 3599)).toBeNull();
    expect(touchSession(s, policy, T0 + 3600)).toBe(T0 + 3600 + 14 * DAY);
    expect(checkSession({ ...s, revoked: true }, policy, false, T0)).toBe("revoked");
    expect(checkSession(s, policy, false, T0)).toBe("person_disabled");
    expect(freshPasskey(s, policy, T0 + 300)).toBe(true);
    expect(freshPasskey(s, policy, T0 + 301)).toBe(false);
    expect(freshPasskey(startSession(policy, "email_code", T0), policy, T0)).toBe(false);
  });
});

describe("ids", () => {
  it("write and read ULIDs as sf-core does", () => {
    const id = ulid(1_797_500_000_000, new Uint8Array(10).fill(0xab));
    expect(id).toHaveLength(26);
    expect(isId("per_", `per_${id}`)).toBe(true);
    expect(isId("per_", `ses_${id}`)).toBe(false);
    expect(ulid(0, new Uint8Array(10))).toBe("00000000000000000000000000");
    expect(ulid(2 ** 48 - 1, new Uint8Array(10).fill(0xff))).toBe("7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
    expect(isId("per_", "per_8ZZZZZZZZZZZZZZZZZZZZZZZZZ")).toBe(false);
    expect(isId("per_", "per_0000000000000000000000000I")).toBe(false);
  });
});
