/**
 * The Builds service in workerd: a build is recorded, runs, keeps its events and its bundle; the
 * Seal Worker seals what it recorded, once; the sealed files are what an Org Host installs.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verifySeals } from "@stackforge/host-core/install";

import { root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { writeZip, type ZipEntry } from "../test/zip.ts";
import { startWorkerd, type Workerd } from "./testing.ts";
import { checkpointBody, leafHash, treeRoot, verifyInclusion } from "./tlog.ts";

let worker: Workerd;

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

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_BACKUP_BUCKET: "BackupBucket",
      SF_BUILD: "BuildObject",
      SF_LOG: "LogObject",
    },
    text: { APP: "{}", SF_TEST_BUILD_KEY: BUILD_KEY, SF_LOG_KEY: BUILD_KEY },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

const call = async (id: string, method: string, ...args: unknown[]) => {
  const response = await worker.fetch(`/__test/build?id=${id}`, {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await response.json()) as { result: unknown }).result;
};

const finished = async (id: string) => {
  for (let i = 0; i < 100; i++) {
    const status = (await call(id, "status")) as { state: string } | null;
    if (status !== null && status.state !== "queued" && status.state !== "running") return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the build did not finish");
};

function filesOf(dir: string, prefix = ""): ZipEntry[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory()
        ? filesOf(path, `${prefix}${name}/`)
        : [{ path: `${prefix}${name}`, bytes: new Uint8Array(readFileSync(path)) }];
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

const request = {
  app: "lea.notes",
  owner: { kind: "person", handle: "lea" },
  distribution: "internal",
  requestedBy: "acc_01JF0000000000000000000LEA",
};

describe("the Builds service", () => {
  it("builds, keeps the events, seals once, and gives the sealed files", async () => {
    const archive = await writeZip(filesOf(join(root, "fixtures/bundle/valid/notes")));
    expect(await call("b-ok", "start", "b-ok", request, b64(archive))).toEqual({ ok: true });
    expect(await call("b-ok", "start", "b-ok", request, b64(archive))).toEqual({
      ok: false,
      reason: "exists",
    });
    // The alarm runs the build at once.
    const status = (await finished("b-ok")) as { state: string; digest: string; events: number };
    expect(status).toMatchObject({ state: "built", events: 2 });
    expect(status.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const events = (await call("b-ok", "events", 1)) as { seq: number; event: unknown }[];
    expect(events).toMatchObject([
      { seq: 2, event: { event: "builder", step: "build", status: "ok" } },
    ]);
    // Nothing to install before the seal.
    expect(await call("b-ok", "files")).toBeNull();

    const sealed = (await call("b-ok", "seal")) as { ok: true; seal: unknown; logIndex: number };
    expect(sealed).toMatchObject({ ok: true, logIndex: 0 });
    expect(await call("b-ok", "seal")).toEqual({ ok: false, reason: "not_built" });
    expect(await call("b-ok", "status")).toMatchObject({ state: "sealed", logIndex: 0 });

    // Anyone can find the seal in the public log, under a signed checkpoint.
    const checkpoint = await (await worker.fetch("/__test/log/checkpoint")).text();
    const [body = "", noteLine = ""] = checkpoint.split("\n\n");
    const [origin, size, logRoot] = body.split("\n");
    expect([origin, size]).toEqual(["log.forgeron.test/builds", "1"]);
    expect(noteLine).toMatch(/^\u2014 log\.forgeron\.test\/builds [A-Za-z0-9+/=]+\n$/);
    const entry = new TextEncoder().encode(JSON.stringify(sealed.seal));
    const leaf = await leafHash(entry);
    const rootBytes = Uint8Array.from(atob(logRoot ?? ""), (c) => c.charCodeAt(0));
    expect(await verifyInclusion(leaf, 0, 1, [], rootBytes)).toBe(true);
    expect(`${body}\n`).toBe(
      checkpointBody("log.forgeron.test/builds", 1, await treeRoot(1, () => leaf)),
    );
    const tile = new Uint8Array(
      await (await worker.fetch("/__test/log/tile/entries/000.p/1")).arrayBuffer(),
    );
    expect(tile.slice(2)).toEqual(entry);
    expect((await worker.fetch("/__test/log/tile/entries/000")).status).toBe(404);

    const files = (await call("b-ok", "files")) as Record<string, string>;
    expect(Object.keys(files).sort()).toEqual([
      "assets/index.html",
      "bundle.json",
      "manifest.json",
      "signature.json",
      "worker/app.js",
      "worker/index.js",
    ]);
    const signature = Uint8Array.from(atob(files["signature.json"] ?? ""), (c) => c.charCodeAt(0));
    const verdict = await verifySeals(
      status.digest,
      signature,
      { appId: "lea.notes", version: "1.0.0", permissions: [] },
      [],
      {
        root: trustRoot("lea") as never,
        revoked: new Set(),
        organization: "lea",
        developerMode: false,
      },
      "2026-12-17T12:00:00Z",
    );
    // Forgeron's seal is recognized; the developer has yet to put theirs beside it.
    expect(verdict).toMatchObject({ ok: false, code: "SF6036" });
  });

  it("records a failed build with its reason, and seals nothing", async () => {
    const source = new TextEncoder().encode("FAIL: this source does not build");
    expect(await call("b-fail", "start", "b-fail", request, b64(source))).toEqual({ ok: true });
    expect(await finished("b-fail")).toMatchObject({
      state: "failed",
      failure: { reason: "build_failed" },
      events: 2,
    });
    expect(await call("b-fail", "seal")).toEqual({ ok: false, reason: "not_built" });

    // A bundle of another app than the one asked for fails its check.
    const archive = await writeZip(filesOf(join(root, "fixtures/bundle/valid/notes")));
    await call("b-other", "start", "b-other", { ...request, app: "lea.wiki" }, b64(archive));
    expect(await finished("b-other")).toMatchObject({
      state: "failed",
      failure: { reason: "other_app" },
    });
  });

  it("refuses a request whose app is not its owner's", async () => {
    expect(
      await call(
        "b-bad",
        "start",
        "b-bad",
        { ...request, app: "eve.notes" },
        b64(new Uint8Array(1)),
      ),
    ).toMatchObject({ ok: false, reason: "invalid_request" });
    expect(await call("b-bad", "status")).toBeNull();
  });
});
