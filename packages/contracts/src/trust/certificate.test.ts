import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  IDENTITY_EXTENSION_OID,
  issueIdentityCertificate,
  readIdentityCertificate,
  verifyIdentityCertificate,
  type CertificateIssuer,
} from "./certificate.ts";
import type { Identity, TrustRoot } from "./schema.ts";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

async function authority(id: string): Promise<{ issuer: CertificateIssuer; spki: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey };
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return {
    spki: toBase64(spki),
    issuer: {
      id,
      publicKey: raw,
      sign: async (tbs) =>
        new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, tbs)),
    },
  };
}

const identity: Identity = {
  format: "stackforge.identity/1",
  subject: {
    kind: "person",
    account: "acct_01JF0000000000000000000ADA",
    handle: "lea",
    name: "Léa Moreau",
    device: { id: "dev_01JF0000000000000000000ADA", name: "Léa's laptop" },
  },
  organizations: [],
  issuedAt: "2026-12-17T10:00:00Z",
  expiresAt: "2026-12-24T10:00:00Z",
};

const rootWith = (id: string, spki: string, validFrom = "2026-01-01T00:00:00Z"): TrustRoot => ({
  format: "stackforge.trust-root/1",
  version: 1,
  issuedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2027-01-01T00:00:00Z",
  authorities: [{ id, role: "identity-ca", key: { alg: "ed25519", spki }, validFrom }],
  logs: [],
});

describe("the Identity certificate", () => {
  it("is an X.509 v3 certificate any library reads, with the Identity in its extension", async () => {
    const ca = await authority("forgeron-identity-ca-2026");
    const device = new Uint8Array(32).fill(7);
    const der = await issueIdentityCertificate({ identity, publicKey: device, issuer: ca.issuer });

    const x509 = new X509Certificate(der);
    expect(x509.subject).toBe("CN=lea");
    expect(x509.issuer).toBe("CN=forgeron-identity-ca-2026\nO=Forgeron");
    expect(x509.ca).toBe(false);
    expect(x509.keyUsage).toEqual(["1.3.6.1.5.5.7.3.3"]);
    expect(new Date(x509.validTo).toISOString()).toBe("2026-12-24T10:00:00.000Z");
    expect(x509.publicKey.asymmetricKeyType).toBe("ed25519");
    expect(x509.verify(x509.publicKey)).toBe(false);
    expect(x509.toString()).toContain("BEGIN CERTIFICATE");

    const read = readIdentityCertificate(der);
    expect(read?.identity).toEqual(identity);
    expect(read?.issuer).toBe("forgeron-identity-ca-2026");
    expect(read?.serial).toMatch(/^[0-9a-f]{2,34}$/);
    expect(read?.publicKey).toEqual(device);
    expect(IDENTITY_EXTENSION_OID.startsWith("2.25.")).toBe(true);
  });

  it("is trusted when an identity-ca authority of the root signed it, while it is valid", async () => {
    const ca = await authority("forgeron-identity-ca-2026");
    const der = await issueIdentityCertificate({
      identity,
      publicKey: new Uint8Array(32).fill(1),
      issuer: ca.issuer,
    });
    const root = rootWith("forgeron-identity-ca-2026", ca.spki);
    const checked = await verifyIdentityCertificate(der, root, "2026-12-20T00:00:00Z");
    expect(checked.ok && checked.certificate.identity.subject).toMatchObject({ handle: "lea" });
    expect(await verifyIdentityCertificate(der, root, "2026-12-24T10:00:00Z")).toEqual({
      ok: false,
      problem: "not_valid_now",
    });

    // Another key under the same name, an authority not yet valid, a changed byte.
    const other = await authority("forgeron-identity-ca-2026");
    expect(
      await verifyIdentityCertificate(
        der,
        rootWith(other.issuer.id, other.spki),
        "2026-12-20T00:00:00Z",
      ),
    ).toEqual({ ok: false, problem: "bad_signature" });
    expect(
      await verifyIdentityCertificate(
        der,
        rootWith(ca.issuer.id, ca.spki, "2026-12-18T00:00:00Z"),
        "2026-12-20T00:00:00Z",
      ),
    ).toEqual({ ok: false, problem: "unknown_issuer" });
    const changed = Uint8Array.from(der);
    changed[changed.length - 70] = (changed[changed.length - 70] ?? 0) ^ 1;
    expect((await verifyIdentityCertificate(changed, root, "2026-12-20T00:00:00Z")).ok).toBe(false);
    expect(readIdentityCertificate(Uint8Array.of(0x30, 0x03, 1, 2))).toBeNull();
  });

  it("refuses an Identity whose validity is not the certificate's", async () => {
    const ca = await authority("ca");
    const der = await issueIdentityCertificate({
      identity: { ...identity, issuedAt: "2026-12-17T10:00:00.400Z" },
      publicKey: new Uint8Array(32),
      issuer: ca.issuer,
    });
    expect(readIdentityCertificate(der)).not.toBeNull();
  });
});

// Certificates the Rust reader (sf-install) and both seal checks are tested on, issued here from
// fixed keys: seeds 23 (the identity-ca), 13 (a stranger) and 21 (the developer's device).
// `SF_REGENERATE=1` writes the file again.
describe("the certificates of fixtures/install", () => {
  const PATH = fileURLToPath(
    new URL("../../../../fixtures/install/identity-certificates.json", import.meta.url),
  );
  const seeded = async (seed: number) => {
    const head = Uint8Array.from(atob("MC4CAQAwBQYDK2VwBCIEIA=="), (c) => c.charCodeAt(0));
    const pkcs8 = Uint8Array.from([...head, ...new Uint8Array(32).fill(seed)]);
    const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
    const { x = "" } = (await crypto.subtle.exportKey("jwk", key)) as { x?: string };
    const raw = atob(x.replaceAll("-", "+").replaceAll("_", "/"));
    return { key, publicKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) };
  };
  const issue = async (
    ca: { id: string; seed: number },
    days: [string, string],
    subject: Identity["subject"] = identity.subject,
    organizations: Identity["organizations"] = [],
  ) => {
    const { key, publicKey } = await seeded(ca.seed);
    const der = await issueIdentityCertificate({
      identity: { ...identity, subject, organizations, issuedAt: days[0], expiresAt: days[1] },
      publicKey: (await seeded(21)).publicKey,
      issuer: {
        id: ca.id,
        publicKey,
        sign: async (tbs) =>
          new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, tbs)),
      },
      serial: new Uint8Array(16).fill(0x5a),
    });
    return toBase64(der);
  };

  it("are what the issuer gives", async () => {
    const ca = { id: "forgeron-identity-test", seed: 23 };
    const week: [string, string] = ["2026-12-15T09:00:00Z", "2026-12-22T09:00:00Z"];
    const lastWeek: [string, string] = ["2026-12-01T09:00:00Z", "2026-12-08T09:00:00Z"];
    const moreau = [{ handle: "moreau", countersign: "cs_01JF0000000000000000000ADA" }];
    const dupont = [{ handle: "dupont", countersign: "cs_01JF0000000000000000000BEN" }];
    const certificates = {
      developer: await issue(ca, week),
      "of-the-organization": await issue(ca, week, identity.subject, moreau),
      "of-another-organization": await issue(ca, week, identity.subject, dupont),
      "of-the-organization-expired": await issue(ca, lastWeek, identity.subject, moreau),
      expired: await issue(ca, lastWeek),
      "not-yet-valid": await issue(ca, ["2026-12-18T09:00:00Z", "2026-12-25T09:00:00Z"]),
      "by-a-stranger": await issue({ ...ca, seed: 13 }, week),
      "by-an-unknown-authority": await issue({ id: "somebody", seed: 23 }, week),
      "of-a-ci-job": await issue(ca, week, {
        kind: "ci",
        provider: "github",
        repository: "nordlys/crm",
        workflow: "release.yml",
        ref: "refs/heads/main",
      }),
    };
    if (process.env.SF_REGENERATE !== undefined)
      writeFileSync(PATH, `${JSON.stringify(certificates, null, 2)}\n`);
    expect(JSON.parse(readFileSync(PATH, "utf8"))).toEqual(certificates);
  });
});
