/**
 * The installer of the Organization Host, on bundles built and sealed here (an organization key
 * and a Forgeron build key in the trust root), with a runtime that keeps rows and migrations the
 * way the App Host does. The scenarios are sf-install's (tests/install.rs).
 */
import { webcrypto } from "node:crypto";

import { bundleDigest, type Bundle } from "@stackforge/contracts/bundle";
import { sha256 } from "@stackforge/contracts";
import { TrustRootSchema, preAuthEncoding } from "@stackforge/contracts/trust";
import { describe, expect, it } from "vitest";

import {
  InstallError,
  Installer,
  emptyInstallState,
  sealedBuildRule,
  type InstallRuntime,
  type Release,
} from "./installer.ts";
import type { SealPolicy } from "./seal.ts";

const ORG = "moreau";
const APP = "moreau.notes";
const NOW = "2026-12-17T12:00:00Z";
const later = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const text = (s: string) => new TextEncoder().encode(s);

async function keyPair(seed: number) {
  // A fixed PKCS#8 Ed25519 key from 32 seed bytes.
  const pkcs8 = Uint8Array.from([
    0x30,
    0x2e,
    0x02,
    0x01,
    0x00,
    0x30,
    0x05,
    0x06,
    0x03,
    0x2b,
    0x65,
    0x70,
    0x04,
    0x22,
    0x04,
    0x20,
    ...new Array<number>(32).fill(seed),
  ]);
  const privateKey = await webcrypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, [
    "sign",
  ]);
  const jwk = await webcrypto.subtle.exportKey("jwk", privateKey);
  const publicKey = await webcrypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: jwk.x },
    { name: "Ed25519" },
    true,
    ["verify"],
  );
  const spki = b64(new Uint8Array(await webcrypto.subtle.exportKey("spki", publicKey)));
  return { privateKey, spki };
}

const orgKey = await keyPair(7);
const buildKey = await keyPair(9);

const policy = (developerMode = false): SealPolicy => ({
  root: TrustRootSchema.parse({
    format: "stackforge.trust-root/1",
    version: 1,
    issuedAt: "2026-12-17T09:00:00Z",
    expiresAt: "2027-12-17T09:00:00Z",
    authorities: [
      {
        id: "moreau-root",
        role: "organization",
        owner: ORG,
        key: { alg: "ed25519", spki: orgKey.spki },
        validFrom: "2026-12-17T09:00:00Z",
      },
      {
        id: "forgeron-release-test",
        role: "release-ca",
        key: { alg: "ed25519", spki: buildKey.spki },
        validFrom: "2026-12-01T00:00:00Z",
      },
    ],
    logs: [],
  }),
  revoked: new Set(),
  organization: ORG,
  developerMode,
});

const rule = sealedBuildRule(["forgeron-release-test"]);

interface Version {
  version: string;
  migrations: [string, string][];
  permissions?: Record<string, unknown>;
  /** Sealed by the organization alone, without the build. */
  noBuild?: boolean;
  bridges?: unknown;
  /** The timeout of its compute, in seconds. */
  compute?: number;
}

const NOTES: [string, string] = [
  "20261217090000_notes.sql",
  "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);",
];
const TAGS: [string, string] = [
  "20261217100000_tags.sql",
  "ALTER TABLE notes ADD COLUMN tag TEXT;",
];
const DROP: [string, string] = [
  "20261217110000_drop_tag.sql",
  "-- stackforge: destructive the tag column moved to labels\nALTER TABLE notes DROP COLUMN tag;",
];
const BROKEN: [string, string] = ["20261217120000_broken.sql", "THIS IS NOT SQL;"];

async function bundle(v: Version): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  files.set(
    "manifest.json",
    text(
      JSON.stringify({
        app: { id: APP, version: v.version },
        resources: {
          database: {},
          ...(v.compute === undefined
            ? {}
            : { computes: { "notes.count": { timeoutSeconds: v.compute } } }),
        },
        permissions: v.permissions ?? { "db.notes": { level: "standard" } },
        ...(v.bridges === undefined ? {} : { bridges: v.bridges }),
      }),
    ),
  );
  files.set("worker/index.js", text(`export default {} // ${v.version}`));
  for (const [name, sql] of v.migrations) files.set(`migrations/${name}`, text(sql));
  const listed = await Promise.all(
    [...files.keys()].sort().map(async (path) => ({
      path,
      size: files.get(path)!.byteLength,
      digest: await sha256(files.get(path)!),
    })),
  );
  const index = {
    format: "stackforge.bundle/1",
    kind: "app",
    id: APP,
    version: v.version,
    build: {
      sdk: "0.1.0",
      builder: "0.1.0",
      sourceDateEpoch: 1797465600,
      lockfile: `sha256:${"1".repeat(64)}`,
    },
    requires: { manifest: 4, "host-api": 1 },
    entry: { worker: "worker/index.js" },
    files: listed,
  } as Bundle;
  files.set("bundle.json", text(JSON.stringify(index)));
  const digest = await bundleDigest(index);
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: "bundle.json", digest: { sha256: digest.slice(7) } }],
    predicateType: "https://github.com/forgeronsh/stackforge/attestation/release/v1",
    predicate: {
      app: { id: APP, version: v.version },
      distribution: "internal",
      owner: { kind: "organization", handle: ORG },
      signedFor: ORG,
      signer: { identity: "moreau-root", via: "build-worker" },
      manifest: {
        digest: await sha256(files.get("manifest.json")!),
        permissions: await sha256("{}"),
      },
      grants: [],
    },
  };
  const payload = text(JSON.stringify(statement));
  const entry = async (role: string, hint: string, key: webcrypto.CryptoKey) => ({
    role,
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial: { publicKey: { hint }, tlogEntries: [] },
    dsseEnvelope: {
      payload: b64(payload),
      payloadType: "application/vnd.in-toto+json",
      signatures: [
        {
          sig: b64(
            new Uint8Array(
              await webcrypto.subtle.sign(
                { name: "Ed25519" },
                key,
                preAuthEncoding("application/vnd.in-toto+json", payload),
              ),
            ),
          ),
          keyid: hint,
        },
      ],
    },
  });
  const signatures = [await entry("publisher", "moreau-root", orgKey.privateKey)];
  if (!v.noBuild)
    signatures.push(await entry("build", "forgeron-release-test", buildKey.privateKey));
  files.set(
    "signature.json",
    text(JSON.stringify({ format: "stackforge.signature/1", subject: digest, signatures })),
  );
  return files;
}

/** The App Host as the installer sees it: rows, migrations run, the version that serves. */
class FakeRuntime implements InstallRuntime {
  ran: string[] = [];
  rows = ["a note"];
  serving: string | null = null;
  restores = 0;
  consumers?: InstallRuntime["consumers"];
  lostSettings?: InstallRuntime["lostSettings"];
  computes?: InstallRuntime["computes"];
  async restorePoint() {
    return { ran: [...this.ran], rows: [...this.rows] };
  }
  async restore(point: unknown) {
    const p = point as { ran: string[]; rows: string[] };
    this.ran = [...p.ran];
    this.rows = [...p.rows];
    this.restores += 1;
  }
  async serve(release: Release) {
    const migrated: string[] = [];
    for (const m of release.migrations.slice(this.ran.length)) {
      if (m.sql.startsWith("THIS")) throw new Error(`${m.name}: syntax error`);
      this.ran.push(m.name);
      migrated.push(m.name);
    }
    this.serving = release.version;
    return migrated;
  }
}

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    if (error instanceof InstallError) return error.code;
    throw error;
  }
  return "installed";
};

const setup = () => {
  const runtime = new FakeRuntime();
  return { runtime, installer: new Installer(emptyInstallState(), runtime, rule) };
};

describe("the installer of the Organization Host", () => {
  it("installs a sealed bundle and refuses an altered one", async () => {
    const { runtime, installer } = setup();
    const v1 = await bundle({ version: "1.0.0", migrations: [NOTES] });
    const altered = new Map(v1);
    altered.set("worker/index.js", text("export default { evil: true }"));
    expect(await refusal(installer.receive(altered, {}, policy(), NOW))).toBe("SF6003");
    const outcome = await installer.receive(v1, { seq: 1 }, policy(), NOW);
    expect(outcome).toMatchObject({ kind: "live", migrated: [NOTES[0]] });
    expect(runtime.serving).toBe("1.0.0");
    expect(await installer.receive(v1, { seq: 1 }, policy(), NOW)).toEqual({ kind: "skipped" });
    expect(await installer.receive(v1, { seq: 2 }, policy(), NOW)).toEqual({
      kind: "already-live",
    });
    expect(installer.state.lastSeq).toBe(2);
  });

  it("refuses a compute it has no box for, or that may run longer than allowed", async () => {
    const { runtime, installer } = setup();
    const hour = await bundle({ version: "1.0.0", migrations: [NOTES], compute: 3_600 });
    expect(await refusal(installer.receive(hour, {}, policy(), NOW))).toBe("SF7009");
    runtime.computes = { seconds: 3_600 };
    const longer = await bundle({ version: "1.0.0", migrations: [NOTES], compute: 3_601 });
    expect(await refusal(installer.receive(longer, {}, policy(), NOW))).toBe("SF7009");
    expect(await installer.receive(hour, {}, policy(), NOW)).toMatchObject({ kind: "live" });
  });

  it("refuses migrations no Forgeron build checked, and an announced schema that differs", async () => {
    const { installer } = setup();
    const v1 = await bundle({ version: "1.0.0", migrations: [NOTES], noBuild: true });
    expect(await refusal(installer.receive(v1, {}, policy(), NOW))).toBe("SF7009");
    const built = await bundle({ version: "1.0.0", migrations: [NOTES] });
    expect(
      await refusal(installer.receive(built, { migrations: await sha256("x") }, policy(), NOW)),
    ).toBe("SF7009");
  });

  it("keeps a version that asks for email.send waiting for an admin", async () => {
    const { runtime, installer } = setup();
    await installer.receive(
      await bundle({ version: "1.0.0", migrations: [NOTES] }),
      {},
      policy(),
      NOW,
    );
    const asks = await bundle({
      version: "1.1.0",
      migrations: [NOTES],
      permissions: { "db.notes": { level: "standard" }, "email.send": { level: "sensitive" } },
    });
    const waiting = await installer.receive(asks, {}, policy(), later(1));
    expect(waiting).toMatchObject({ kind: "waiting-approval", added: ["email.send"] });
    expect(runtime.serving).toBe("1.0.0");
    installer.decline("acct_01JFXAAAAAAAAAAAAAAAAAAAAA", later(2));
    expect(installer.state.pending).toBeNull();
    await installer.receive(asks, {}, policy(), later(3));
    expect(
      await installer.approve("acct_01JFXAAAAAAAAAAAAAAAAAAAAA", policy(), later(4)),
    ).toMatchObject({
      kind: "live",
    });
    expect(runtime.serving).toBe("1.1.0");
    expect(installer.history.map((h) => h.action)).toEqual([
      "live",
      "waiting-approval",
      "declined",
      "waiting-approval",
      "live",
    ]);
  });

  it("asks an admin before a version stops counting a setting they gave", async () => {
    const { runtime, installer } = setup();
    const lost = "setting approval.above: 800 given to everyone is no longer accepted";
    runtime.lostSettings = (from, next) =>
      from.version === "1.0.0" && next.version === "1.1.0" ? [lost] : [];
    const install = async (version: string, at: string) =>
      installer.receive(await bundle({ version, migrations: [NOTES] }), {}, policy(), at);
    expect(await install("1.0.0", NOW)).toMatchObject({ kind: "live" });
    expect(await install("1.1.0", later(1))).toMatchObject({
      kind: "waiting-approval",
      added: [lost],
    });
    expect(runtime.serving).toBe("1.0.0");
    // The next one takes it: nobody is asked.
    expect(await install("1.2.0", later(2))).toMatchObject({ kind: "live" });
  });

  it("goes back by switching code: the data and its added column stay", async () => {
    const { runtime, installer } = setup();
    await installer.receive(
      await bundle({ version: "1.0.0", migrations: [NOTES] }),
      {},
      policy(),
      NOW,
    );
    await installer.receive(
      await bundle({ version: "1.1.0", migrations: [NOTES, TAGS] }),
      {},
      policy(),
      NOW,
    );
    runtime.rows.push("tagged");
    const back = await installer.rollback("1.0.0", "code-only", policy(), later(1));
    expect(back).toMatchObject({ kind: "live", release: { version: "1.0.0" } });
    expect(runtime.rows).toEqual(["a note", "tagged"]);
    expect(runtime.restores).toBe(0);
    // The data keeps TAGS: a newer version must still extend it.
    expect(installer.state.applied.map((m) => m.name)).toEqual([NOTES[0], TAGS[0]]);
    expect(
      await refusal(
        installer.receive(
          await bundle({ version: "1.2.0", migrations: [NOTES] }),
          {},
          policy(),
          NOW,
        ),
      ),
    ).toBe("SF7009");
    // Never older through an update, and a migration that ran never changes.
    expect(
      await refusal(
        installer.receive(
          await bundle({ version: "0.9.0", migrations: [NOTES] }),
          {},
          policy(),
          NOW,
        ),
      ),
    ).toBe("SF7009");
    expect(
      await refusal(
        installer.receive(
          await bundle({
            version: "1.3.0",
            migrations: [NOTES, [TAGS[0], "ALTER TABLE notes ADD COLUMN x;"]],
          }),
          {},
          policy(),
          NOW,
        ),
      ),
    ).toBe("SF7009");
  });

  it("a destructive migration needs its confirmation, and going back over it its restore point", async () => {
    const { runtime, installer } = setup();
    await installer.receive(
      await bundle({ version: "1.0.0", migrations: [NOTES, TAGS] }),
      {},
      policy(),
      NOW,
    );
    const v2 = await bundle({ version: "2.0.0", migrations: [NOTES, TAGS, DROP] });
    expect(await refusal(installer.receive(v2, {}, policy(), NOW))).toBe("SF7006");
    const live = await installer.receive(v2, { confirmed: [DROP[0]] }, policy(), later(1));
    expect(live).toMatchObject({ kind: "live", release: { destructive: [DROP[0]] } });
    runtime.rows.push("written after");
    expect(await refusal(installer.rollback("1.0.0", "code-only", policy(), later(2)))).toBe(
      "SF7008",
    );
    await installer.rollback("1.0.0", "before-migration", policy(), later(3));
    expect(runtime.restores).toBe(1);
    expect(runtime.rows).toEqual(["a note"]);
    expect(runtime.serving).toBe("1.0.0");
    expect(installer.state.applied.map((m) => m.name)).toEqual([NOTES[0], TAGS[0]]);
  });

  it("a failed migration leaves the old version and its data", async () => {
    const { runtime, installer } = setup();
    await installer.receive(
      await bundle({ version: "1.0.0", migrations: [NOTES] }),
      {},
      policy(),
      NOW,
    );
    expect(
      await refusal(
        installer.receive(
          await bundle({ version: "1.1.0", migrations: [NOTES, TAGS, BROKEN] }),
          {},
          policy(),
          NOW,
        ),
      ),
    ).toBe("SF7009");
    expect(runtime.serving).toBe("1.0.0");
    expect(runtime.ran).toEqual([NOTES[0]]);
    expect(installer.state.current?.version).toBe("1.0.0");
    expect(installer.history.at(-1)).toMatchObject({ action: "failed", version: "1.1.0" });
  });

  it("never brings a revoked version back, nor approves one", async () => {
    const { runtime, installer } = setup();
    const v1 = await bundle({ version: "1.0.0", migrations: [NOTES] });
    await installer.receive(v1, {}, policy(), NOW);
    await installer.receive(
      await bundle({ version: "1.1.0", migrations: [NOTES] }),
      {},
      policy(),
      NOW,
    );
    const old = installer.state.kept[0]!;
    const without = (what: string): SealPolicy => ({ ...policy(), revoked: new Set([what]) });
    expect(
      await refusal(
        installer.rollback("1.0.0", "code-only", without(`bundle:${old.digest}`), later(1)),
      ),
    ).toBe("SF6005");
    const asks = await bundle({
      version: "1.2.0",
      migrations: [NOTES],
      permissions: { "db.notes": { level: "standard" }, "email.send": { level: "sensitive" } },
    });
    await installer.receive(asks, {}, policy(), later(1));
    expect(
      await refusal(installer.approve("acct_x", without("authority:moreau-root"), later(2))),
    ).toBe("SF6005");
    expect(runtime.serving).toBe("1.1.0");
    // A version kept from before `relies` was recorded stands on its bundle and its keys.
    delete old.relies;
    expect(
      await refusal(
        installer.rollback("1.0.0", "code-only", without("authority:moreau-root"), later(2)),
      ),
    ).toBe("SF6005");
  });

  it("asks who deploys to be who sealed", async () => {
    const { installer } = setup();
    const v1 = await bundle({ version: "1.0.0", migrations: [NOTES] });
    expect(await refusal(installer.receive(v1, { publisher: "acct_x" }, policy(), NOW))).toBe(
      "SF6004",
    );
  });

  it("runs the first migrations of a version its developer sealed alone, then asks for each", () => {
    const m = (name: string) => ({ name, digest: "sha256:0", sql: "CREATE TABLE t (id);" });
    const publisher = { account: "acct_x", handle: "lea", device: "dev_x" };
    const development = { sealedBy: [], distribution: "development" as const, publisher };
    expect(rule({ ran: [], pending: [m("1")], ...development })).toEqual({ destructive: [] });
    expect(rule({ ran: [m("1")], pending: [m("2")], ...development })).toEqual({
      destructive: ["2"],
    });
    expect(rule({ ran: [], pending: [m("1")], ...development, publisher: null })).toMatchObject({
      code: "SF7009",
    });
  });

  it("keeps ten versions at most", async () => {
    const { installer } = setup();
    for (let i = 0; i < 12; i += 1)
      await installer.receive(
        await bundle({ version: `1.${i}.0`, migrations: [NOTES] }),
        {},
        policy(),
        NOW,
      );
    expect(installer.state.kept.length).toBe(9);
    expect(installer.state.kept[0]?.version).toBe("1.10.0");
  });
});

describe("bridges between installed apps", () => {
  const hash = (c: string) => `sha256:${c.repeat(64)}`;
  const provides = (h: string, extra: Record<string, unknown> = {}) => ({
    provides: { "file-issue": { action: "issues.file", version: "1.0.0", hash: h }, ...extra },
    consumes: {},
  });
  const tasksConsumer = {
    app: "moreau.tasks-board",
    consumes: {
      "file-issue": { app: APP, operation: "file-issue", major: 1, hash: hash("a") },
    },
  };

  it("refuses a version that breaks an installed consumer, and takes one that keeps it", async () => {
    const { runtime, installer } = setup();
    runtime.consumers = () => [tasksConsumer];
    await installer.receive(
      await bundle({ version: "1.0.0", migrations: [NOTES], bridges: provides(hash("a")) }),
      {},
      policy(),
      NOW,
    );
    const changed = await bundle({
      version: "1.1.0",
      migrations: [NOTES],
      bridges: provides(hash("b")),
    });
    const refused = await installer.receive(changed, {}, policy(), NOW).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(InstallError);
    expect(refused).toMatchObject({
      code: "SF7009",
      details: [expect.stringMatching(/^moreau\.tasks-board \(file-issue\): .*SF2008/)],
    });
    expect(runtime.serving).toBe("1.0.0");
    const added = await bundle({
      version: "1.2.0",
      migrations: [NOTES],
      bridges: provides(hash("a"), {
        "close-issue": { action: "issues.close", version: "1.0.0", hash: hash("c") },
      }),
    });
    await installer.receive(added, { approval: "p_ada" }, policy(), NOW);
    expect(runtime.serving).toBe("1.2.0");
  });
});
