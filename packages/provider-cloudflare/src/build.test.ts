/**
 * What the Builds service does around the builder: drive its container, check the bundle that
 * comes out, write the release statement, and have the Seal Worker seal only that.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { verifySeals } from "@stackforge/host-core/install";

import { root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { writeZip, type ZipEntry } from "../test/zip.ts";
import { containerRunner, inspectBundle, requestProblem, type BuildRequest } from "./build.ts";
import { localSigner } from "./signer.ts";
import { sealRecordedBuild, type BuildSeal } from "./seal.ts";

const NOTES = join(root, "fixtures/bundle/valid/notes");

function filesOf(dir: string, prefix = ""): ZipEntry[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory()
        ? filesOf(path, `${prefix}${name}/`)
        : [{ path: `${prefix}${name}`, bytes: new Uint8Array(readFileSync(path)) }];
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

const request: BuildRequest = {
  app: "lea.notes",
  owner: { kind: "person", handle: "lea" },
  distribution: "internal",
  requestedBy: "acc_01JF0000000000000000000LEA",
};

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

describe("a build", () => {
  it("checks the request: the app belongs to its owner", () => {
    expect(requestProblem(request)).toBeNull();
    expect(requestProblem({ ...request, app: "eve.notes" })).toMatch(/owner's handle/);
    expect(requestProblem({ ...request, app: "notes" })).toMatch(/app id/);
    expect(requestProblem({ ...request, distribution: "public" as never })).toMatch(/distribution/);
    // A Marketplace version is sealed for every organization, never for one.
    expect(requestProblem({ ...request, distribution: "catalog" })).toBeNull();
    expect(requestProblem({ ...request, distribution: "catalog", signedFor: "moreau" })).toMatch(
      /no organization/,
    );
  });

  it("writes the release statement of the bundle it checked, and the seal is installable", async () => {
    const archive = await writeZip(filesOf(NOTES));
    const checked = await inspectBundle(archive, request, {
      id: "b1",
      at: "2026-12-17T12:00:00Z",
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const index = JSON.parse(readFileSync(join(NOTES, "bundle.json"), "utf8")) as {
      files: { path: string; digest: string }[];
    };
    expect(checked.statement.predicate).toMatchObject({
      app: { id: "lea.notes", version: "1.0.0" },
      distribution: "internal",
      owner: { kind: "person", handle: "lea" },
      signer: { identity: "forgeron-build/b1", via: "build-worker" },
      manifest: { digest: index.files.find((f) => f.path === "manifest.json")?.digest },
    });
    expect(checked.statement.predicate.expiresAt).toBeUndefined();

    // The Seal Worker signs what the build recorded, and the build keeps the seal once.
    const kept: BuildSeal[] = [];
    let state = "built";
    const build = {
      record: async () => ({ state, digest: checked.digest, statement: checked.statement }),
      attachSeal: async (seal: BuildSeal) => {
        kept.push(seal);
        state = "sealed";
        return { ok: true as const };
      },
    };
    const signer = await localSigner("forgeron-release-test", BUILD_KEY);
    const sealed = await sealRecordedBuild(build, signer);
    expect(sealed.ok).toBe(true);
    expect(kept).toHaveLength(1);
    expect(await sealRecordedBuild(build, signer)).toEqual({ ok: false, reason: "not_built" });

    const signature = new TextEncoder().encode(
      JSON.stringify({
        format: "stackforge.signature/1",
        subject: checked.digest,
        signatures: kept,
      }),
    );
    const verdict = await verifySeals(
      checked.digest,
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

  it("gives a development release seven days", async () => {
    const checked = await inspectBundle(
      await writeZip(filesOf(NOTES)),
      { ...request, distribution: "development" },
      { id: "b2", at: "2026-12-17T12:00:00Z" },
    );
    expect(checked.ok && checked.statement.predicate.expiresAt).toBe("2026-12-24T12:00:00Z");
  });

  it("refuses another app, a changed file, or a bundle signed already", async () => {
    const entries = filesOf(NOTES);
    const at = { id: "b3", at: "2026-12-17T12:00:00Z" };
    expect(
      await inspectBundle(await writeZip(entries), { ...request, app: "lea.wiki" }, at),
    ).toMatchObject({ ok: false, reason: "other_app" });
    const changed = entries.map((e) =>
      e.path === "worker/app.js" ? { ...e, bytes: new TextEncoder().encode("evil()") } : e,
    );
    expect(await inspectBundle(await writeZip(changed), request, at)).toMatchObject({
      ok: false,
      reason: "bad_bundle",
      detail: expect.stringContaining("worker/app.js") as unknown,
    });
    const signed = [...entries, { path: "signature.json", bytes: new TextEncoder().encode("{}") }];
    expect(await inspectBundle(await writeZip(signed), request, at)).toMatchObject({
      ok: false,
      reason: "bad_bundle",
    });
    expect(await inspectBundle(new TextEncoder().encode("PK nope"), request, at)).toMatchObject({
      ok: false,
      reason: "bad_archive",
    });
  });
});

describe("the builder's container", () => {
  /** A container stand-in whose port answers as builder/main.ts does. */
  function fakeContainer(lines: string[], bundle: Uint8Array | null) {
    const calls: string[] = [];
    let built = false;
    const container = {
      start: (options: unknown) => calls.push(`start ${JSON.stringify(options)}`),
      destroy: async () => {
        calls.push("destroy");
      },
      interceptOutboundHttps: async (host: string) => {
        calls.push(`intercept ${host}`);
      },
      getTcpPort: () => ({
        fetch: async (url: string, init?: RequestInit) => {
          const path = new URL(url).pathname;
          calls.push(`${init?.method ?? "GET"} ${path}`);
          if (path === "/build") {
            built = true;
            // Lines split across chunks, as a stream gives them.
            const body = lines.join("\n");
            return new Response(
              new ReadableStream({
                start(c) {
                  c.enqueue(new TextEncoder().encode(body.slice(0, 7)));
                  c.enqueue(new TextEncoder().encode(body.slice(7)));
                  c.close();
                },
              }),
            );
          }
          return built && bundle !== null
            ? new Response(bundle as Uint8Array<ArrayBuffer>)
            : new Response("No bundle.", { status: 404 });
        },
      }),
    };
    return { container: container as unknown as Container, calls };
  }

  it("starts it without Internet, streams its events, takes the bundle, destroys it", async () => {
    const { container, calls } = fakeContainer(
      [
        '{"event":"builder","step":"unpack","status":"ok"}',
        "not json",
        '{"event":"builder","step":"build","status":"ok"}',
      ],
      new Uint8Array([1, 2, 3]),
    );
    const events: unknown[] = [];
    const registry = { fetch: async () => new Response() } as unknown as Fetcher;
    const bundle = await containerRunner(container, { registry }).run(new Uint8Array([9]), (e) =>
      events.push(e),
    );
    expect(bundle).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toEqual([
      'start {"enableInternet":false}',
      "intercept registry.npmjs.org",
      "GET /bundle",
      "POST /build",
      "GET /bundle",
      "destroy",
    ]);
    expect(events).toEqual([
      { event: "builder", step: "unpack", status: "ok" },
      { event: "output", text: "not json" },
      { event: "builder", step: "build", status: "ok" },
    ]);
  });

  it("gives no bundle when the build failed, and still destroys the container", async () => {
    const { container, calls } = fakeContainer(
      ['{"event":"builder","step":"build","status":"fail","detail":"type error"}'],
      null,
    );
    expect(await containerRunner(container).run(new Uint8Array([9]), () => undefined)).toBeNull();
    expect(calls.at(-1)).toBe("destroy");
  });
});
