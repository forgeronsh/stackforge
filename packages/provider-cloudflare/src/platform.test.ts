/**
 * The deployed platform worker in workerd, in both of its modes: a sealed version installed in an
 * Organization is kept by digest and served through a Worker Loader (`loader`), or through the
 * dispatch namespace's script of that digest (`namespace`); and apps share no cache.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { codeKey, codeMode, scriptName } from "./code.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/platform-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_TEST_BUCKET: "CodeBucket",
    },
    text: {
      SF_DOMAIN: "forgeron.test",
      SF_MAIL_FROM: "noreply@forgeron.test",
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["SF_LOADER"],
    // The real tail of apps' logs, as a service binding, like the deployed Worker's.
    entrypoints: { SF_APP_TAIL: "AppLogTail" },
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

/**
 * An app that writes to the Cache API on `/put`, and otherwise says what the cache holds under
 * the same key, and whether it can reach the Internet.
 */
const CACHE_APP = `
const KEY = "https://cache.forgeron.test/shared";
const seen = [];
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/memory") {
      seen.push(url.hostname);
      return Response.json(seen);
    }
    if (url.pathname === "/origin") return new Response(ctx.props.origin);
    if (url.pathname === "/crash") throw new Error("the app broke");
    if (url.pathname === "/who") return new Response(request.headers.get("x-stackforge-actor"));
    if (url.pathname === "/put") {
      await caches.default.put(KEY, new Response("default of " + url.hostname));
      await (await caches.open("named")).put(KEY, new Response("named of " + url.hostname));
      return Response.json({ put: true });
    }
    const hit = await caches.default.match(KEY);
    const named = await (await caches.open("named")).match(KEY);
    let internet;
    try {
      await fetch("https://example.com/");
      internet = "reached";
    } catch {
      internet = "refused";
    }
    try {
      globalThis.caches = { default: null };
    } catch {}
    return Response.json({
      default: hit ? await hit.text() : null,
      named: named ? await named.text() : null,
      internet,
      cacheReplaced: caches.default === null,
    });
  },
};
`;

const org = async (handle: string, method: string, ...args: unknown[]) => {
  const reply = await worker.fetch(`/__test/org?org=${handle}`, {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

const at = (url: string, init: RequestInit & { cookie?: string; via?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
      ...(init.via === undefined ? {} : { "x-test-mode": init.via }),
    },
  });

/** Sets up `handle` and installs the cache app there; its digest. */
async function installed(handle: string): Promise<string> {
  await org(handle, "configureOrganization", { handle, root: trustRoot(handle) });
  const v = await sealedBundle({
    org: handle,
    app: "local.cache",
    version: "1.0.0",
    migrations: [["20261218000000_init.sql", 'CREATE TABLE "seen" ("id" TEXT PRIMARY KEY);']],
    worker: CACHE_APP,
    assets: {
      "index.html": '<!doctype html><script src="/_sf/pages/app-1.js"></script>',
      "_sf/pages/app-1.js": "console.log('cache')",
      "logo.svg": "<svg></svg>",
      "_sf/routes.json": '["/who", "/feeds/:key.ics"]',
    },
  });
  const reply = await worker.fetch(`/__test/install?org=${handle}`, {
    method: "POST",
    body: JSON.stringify({ files: v.files }),
  });
  expect(await reply.json()).toMatchObject({ ok: true, outcome: "live" });
  return v.digest;
}

/** Signs an admin of `handle` into the cache app by the handshake; the app's cookie. */
async function signedIn(handle: string): Promise<string> {
  const person = (await org(handle, "addPerson", {
    name: "Ève Łuc",
    email: `eve@${handle}.test`,
  })) as string;
  await org(handle, "addToTeam", person, "admin");
  const { token } = (await org(handle, "startSession", person, "passkey")) as { token: string };
  const handed = await at(`https://${handle}.forgeron.test/?app=cache`, {
    cookie: `__Host-sf_org=${token}`,
  });
  const traded = await at(handed.headers.get("location") ?? "");
  return (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("the platform worker", () => {
  let acme: { digest: string; cookie: string };
  let beta: { digest: string; cookie: string };

  beforeAll(async () => {
    acme = { digest: await installed("acme"), cookie: "" };
    acme.cookie = await signedIn("acme");
    beta = { digest: await installed("beta"), cookie: "" };
    beta.cookie = await signedIn("beta");
  }, 60_000);

  it("keeps each installed version's code once, by its digest", async () => {
    // The same version in two Organizations: one digest, one copy of its code.
    expect(beta.digest).toBe(acme.digest);
    const kept = (await (await worker.fetch("/__test/kept")).json()) as string[];
    expect(kept).toEqual([codeKey(acme.digest)]);
  });

  it("streams a model's answer to an app, on the key an admin gave", async () => {
    const v = await sealedBundle({
      org: "acme",
      app: "local.writer",
      version: "1.0.0",
      migrations: [],
      permissions: { "ai.tokens": { why: "Sums up notes." } },
      worker: `
export default {
  async fetch(request, env, ctx) {
    const lines = await ctx.props.host.stream({
      op: "ai.generate",
      resource: null,
      args: {
        model: "fast",
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        max_output: 200,
      },
    });
    return new Response(lines);
  },
};`,
    });
    const done = await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ files: v.files }),
    });
    expect(await done.json()).toMatchObject({ ok: true });
    const boss = (await org("acme", "addPerson", {
      name: "Ida",
      email: "ida@acme.test",
    })) as string;
    await org("acme", "addToTeam", boss, "admin");
    await org("acme", "approveInstall", "local.writer", boss);

    const { token } = (await org("acme", "startSession", boss, "passkey")) as { token: string };
    const handed = await at("https://acme.forgeron.test/?app=writer", {
      cookie: `__Host-sf_org=${token}`,
    });
    const traded = await at(handed.headers.get("location") ?? "");
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const ask = async () => {
      const reply = await at("https://writer-acme.forgeron.test/", { cookie });
      const chunks: string[] = [];
      const decoder = new TextDecoder();
      for await (const bytes of reply.body!) chunks.push(decoder.decode(bytes));
      const lines = chunks.join("").trim().split("\n");
      return { chunks, lines: lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
    };
    expect((await ask()).lines).toMatchObject([
      { type: "reply", reply: { ok: false, error: { kind: "ai_not_configured" } } },
    ]);

    const admin = (op: string, args: object) =>
      org("acme", "admin", op, args, boss, "forgeron.admin");
    const source = {
      id: "ours",
      api: "compatible",
      url: "https://models.example.com/v1",
      europe: true,
    };
    const price = { input: 1_000_000, output: 2_000_000, cached: 0 };
    const set = await admin("admin.ai.set", {
      enabled: true,
      sources: [{ ...source, key: "k-fake" }],
      models: [{ name: "fast", source: "ours", model: "small", price }],
      budgets: { apps: { writer: { cost_micros: 10_000 } } },
    });
    expect(set).toMatchObject({ ok: true, value: { sources: [{ id: "ours", key_set: true }] } });
    expect(JSON.stringify(set)).not.toContain("k-fake");
    // The cloud reaches no private network for an admin.
    expect(
      await admin("admin.ai.set", { sources: [{ ...source, url: "http://10.0.0.1/v1" }] }),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });

    const { chunks, lines } = await ask();
    expect(chunks.length).toBeGreaterThan(1);
    expect(lines.map((line) => line.text ?? "").join("")).toBe(
      "models.example.com got Bearer k-fake",
    );
    expect(lines.at(-1)).toMatchObject({
      type: "reply",
      reply: { ok: true, result: { reason: "stop", usage: { cost_micros: 1200 } } },
    });
    expect(await admin("admin.ai.usage", {})).toMatchObject({
      ok: true,
      value: {
        total: { calls: 1, cost_micros: 1200 },
        by_app: [{ app: "writer" }],
        by_person: [{ person: boss }],
      },
    });
  });

  it("receives a file in parts at its address, with no session, and serves it by ranges", async () => {
    const PART = 8 * 1024 ** 2;
    const v = await sealedBundle({
      org: "acme",
      app: "local.files",
      version: "1.0.0",
      migrations: [],
      worker: CACHE_APP,
      resources: {
        blob: {
          why: "Keeps films.",
          maxSize: "20MB",
          types: ["video/*", "image/*", "application/pdf"],
        },
      },
    });
    const done = await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ files: v.files }),
    });
    expect(await done.json()).toMatchObject({ ok: true, outcome: "live" });
    const call = async (op: string, args: object) => {
      const reply = await worker.fetch("/__test/call?host=acme/local.files", {
        method: "POST",
        body: JSON.stringify({ op, resource: "main", args }),
      });
      return (await reply.json()) as { ok: boolean; result: Record<string, unknown> };
    };

    const film = Uint8Array.from({ length: PART + 10 }, (_, i) => i % 251);
    const opened = await call("blob.upload", {
      key: "film.mp4",
      size: film.length,
      content_type: "video/mp4",
    });
    const upload = opened.result.upload as { id: string; url: string; parts: number };
    expect(upload.parts).toBe(2);
    expect(upload.url).toMatch(/^https:\/\/files-acme\.forgeron\.test\/_sf\/files\//);
    // Another app's page sends it: the address is its right, not a session.
    const send = (part: number, body: Uint8Array<ArrayBuffer>) =>
      at(`${upload.url}?part=${part}`, {
        method: "PUT",
        body,
        headers: { origin: "https://acme.forgeron.test" },
      });
    expect((await send(1, film.slice(0, 9))).status).toBe(400);
    expect((await send(2, film.slice(PART))).status).toBe(200);
    expect(await (await at(upload.url)).json()).toMatchObject({
      upload: { received: [2], complete: false },
    });
    expect((await at(upload.url, { method: "POST" })).status).toBe(409);
    expect((await send(1, film.slice(0, PART))).status).toBe(200);
    const finished = await at(upload.url, { method: "POST" });
    expect(finished.status).toBe(201);
    expect(await finished.json()).toMatchObject({
      object: { key: "film.mp4", size: film.length, content_type: "video/mp4" },
    });
    expect((await at(upload.url, { method: "POST" })).status).toBe(201);

    const { url } = (await call("blob.url", { key: "film.mp4", method: "GET" })).result as {
      url: string;
    };
    const range = await at(url, { headers: { range: `bytes=${PART - 2}-${PART + 1}` } });
    expect(range.status).toBe(206);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(film.slice(PART - 2, PART + 2));
    const whole = new Uint8Array(await (await at(url)).arrayBuffer());
    expect(Buffer.compare(whole, film)).toBe(0);
    // Too big for the app: refused before a byte is sent.
    expect(
      await call("blob.upload", { key: "b", size: 30 * 1024 ** 2, content_type: "video/mp4" }),
    ).toMatchObject({ ok: false, error: { kind: "too_large" } });

    // A picture goes from the bucket to the worker of the pictures, and what it makes comes back.
    const photo = readFileSync(join(root, "fixtures/image/phone.jpg")).toString("base64");
    await call("blob.put", { key: "photo.jpg", body: photo, content_type: "image/jpeg" });
    const ask = { key: "photo.jpg", width: 60 };
    const [small, again] = await Promise.all([
      call("blob.resize", { ...ask, to: "small.jpg" }),
      call("blob.resize", { ...ask, to: "again.jpg" }),
    ]);
    expect(small).toMatchObject({ ok: true, result: { width: 60, height: 80 } });
    expect(small.result.object).toMatchObject({ size: 3092, content_type: "image/jpeg" });
    expect(again).toMatchObject({ ok: true, result: { object: { size: 3092 } } });

    // A document is laid out in the worker of the documents, with a picture of the bucket.
    const html = '<img src="photo.jpg" alt="" width="60"/><h1>Facture 1</h1>';
    const pdf = await call("blob.pdf", { to: "1.pdf", html, images: ["photo.jpg"] });
    expect(pdf).toMatchObject({
      ok: true,
      result: { object: { content_type: "application/pdf" } },
    });
    expect(await call("blob.pdf", { to: "2.pdf", html })).toMatchObject({
      ok: false,
      error: { kind: "constraint_failed" },
    });
  }, 30_000);

  it("serves an installed app through the Worker Loader", async () => {
    const reply = await at("https://cache-acme.forgeron.test/state", { cookie: acme.cookie });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ internet: "refused" });
  });

  it("tells the app its own address", async () => {
    const reply = await at("https://cache-acme.forgeron.test/origin", { cookie: acme.cookie });
    expect(await reply.text()).toBe("https://cache-acme.forgeron.test");
  });

  it("tells the app who is asking: name, teams, levels, language and time zone", async () => {
    const reply = await at("https://cache-acme.forgeron.test/who", {
      cookie: acme.cookie,
      headers: { "x-stackforge-actor": '{"id":"forged"}' },
    });
    expect(await reply.json()).toEqual({
      kind: "user",
      id: expect.stringMatching(/^per_/),
      name: "Ève Łuc",
      teams: ["admin"],
      locale: null,
      time_zone: null,
      levels: expect.arrayContaining(["read"]),
      assurance: { method: "passkey", at: expect.any(Number) },
    });
  });

  it("answers for an app whose code stops, without telling the page why", async () => {
    const reply = await at("https://cache-acme.forgeron.test/crash", { cookie: acme.cookie });
    expect(reply.status).toBe(502);
    expect(await reply.json()).toEqual({
      ok: false,
      error: {
        code: "APP_FAILED",
        message: "This app stopped on this request.",
        requestId: reply.headers.get("x-stackforge-request-id"),
      },
    });
  });

  it("serves the app's pages and public files by the Local Runtime's rules", async () => {
    const page = { cookie: acme.cookie, headers: { accept: "text/html" } };
    const home = await at("https://cache-acme.forgeron.test/", page);
    expect(home.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(home.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(await home.text()).toContain("/_sf/pages/app-1.js");
    // The path of a route, opened in the browser: the app answers, not its page.
    const who = await at("https://cache-acme.forgeron.test/who", page);
    expect(await who.json()).toMatchObject({ kind: "user" });
    const feed = await at("https://cache-acme.forgeron.test/feeds/k1.ics", page);
    expect(await feed.text()).not.toContain("<!doctype html>");
    // A page of the app's router is a navigation: index.html too.
    const deep = await at("https://cache-acme.forgeron.test/issues/42", page);
    expect(await deep.text()).toContain("<!doctype html>");
    const script = await at("https://cache-acme.forgeron.test/_sf/pages/app-1.js", page);
    expect(script.headers.get("cache-control")).toContain("immutable");
    const logo = await at("https://cache-acme.forgeron.test/logo.svg", { cookie: acme.cookie });
    const etag = logo.headers.get("etag") ?? "";
    expect(logo.headers.get("cache-control")).toBe("no-cache");
    const again = await worker.fetch("/", {
      redirect: "manual",
      headers: {
        "x-test-url": "https://cache-acme.forgeron.test/logo.svg",
        cookie: acme.cookie,
        "if-none-match": etag,
      },
    });
    expect(again.status).toBe(304);
    // Not a file, not a page: the app answers.
    const api = await at("https://cache-acme.forgeron.test/put", { cookie: acme.cookie });
    expect(await api.json()).toEqual({ put: true });
    // Signed out, no file is served.
    expect((await at("https://cache-acme.forgeron.test/logo.svg")).status).toBe(401);
  });

  it("serves the same app from the namespace's script of its digest", async () => {
    await worker.fetch("/__test/scripts");
    const reply = await at("https://cache-beta.forgeron.test/state", {
      cookie: beta.cookie,
      via: "namespace",
    });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ internet: "refused" });
    expect(await (await worker.fetch("/__test/scripts")).json()).toEqual([scriptName(beta.digest)]);
  });

  it("gives apps no cache: what one Organization puts, no one reads back", async () => {
    const put = await at("https://cache-acme.forgeron.test/put", { cookie: acme.cookie });
    expect(await put.json()).toEqual({ put: true });
    for (const [handle, cookie] of [
      ["acme", acme.cookie],
      ["beta", beta.cookie],
    ] as const) {
      const read = await at(`https://cache-${handle}.forgeron.test/state`, { cookie });
      // Nor can the app put the Cache API back: the platform's is fixed before its first line.
      expect(await read.json()).toEqual({
        default: null,
        named: null,
        internet: "refused",
        cacheReplaced: false,
      });
    }
  });
});

describe("the memory of an app", () => {
  it("is one Organization's: the same version elsewhere starts from nothing", async () => {
    const names = ["carre", "dune"];
    const digests = [];
    for (const handle of names) digests.push(await installed(handle));
    expect(digests[0]).toBe(digests[1]);
    for (const handle of names) {
      const cookie = await signedIn(handle);
      const reply = await at(`https://cache-${handle}.forgeron.test/memory`, { cookie });
      expect(await reply.json()).toEqual([`cache-${handle}.forgeron.test`]);
    }
  }, 60_000);
});

describe("a big bundle", () => {
  // Production broke on what the small fixtures never had: the real administration bundle was
  // megabytes of code, and its source maps were 14 MB. Tests with tiny apps proved nothing.
  it("is installed, kept, served and its big file streamed, the real entry and the real tail", async () => {
    const big = "x".repeat(12 * 1024 * 1024);
    const bigApp = `const PAD = ${JSON.stringify(big)};
export default {
  async fetch(request) {
    console.log(JSON.stringify({ level: "info", message: "big app answered" }));
    return Response.json({ pad: PAD.length, path: new URL(request.url).pathname });
  },
};
`;
    await org("big", "configureOrganization", { handle: "big", root: trustRoot("big") });
    const v = await sealedBundle({
      org: "big",
      app: "local.big",
      version: "1.0.0",
      migrations: [["20261218000000_init.sql", 'CREATE TABLE "seen" ("id" TEXT PRIMARY KEY);']],
      worker: bigApp,
      assets: {
        "index.html": "<!doctype html>",
        "data.bin": "y".repeat(16 * 1024 * 1024),
      },
    });
    const start = Date.now();
    const reply = await worker.fetch("/__test/install?org=big", {
      method: "POST",
      body: JSON.stringify({ files: v.files }),
    });
    expect(await reply.json()).toMatchObject({ ok: true, outcome: "live" });
    const person = (await org("big", "addPerson", {
      name: "Eve",
      email: "eve@big.test",
    })) as string;
    await org("big", "addToTeam", person, "admin");
    const { token } = (await org("big", "startSession", person, "passkey")) as { token: string };
    const handed = await at("https://big.forgeron.test/?app=big", {
      cookie: `__Host-sf_org=${token}`,
    });
    const traded = await at(handed.headers.get("location") ?? "");
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const cold = await at("https://big-big.forgeron.test/hello", { cookie });
    expect(cold.status).toBe(200);
    expect(await cold.json()).toEqual({ pad: 12 * 1024 * 1024, path: "/hello" });
    const file = await at("https://big-big.forgeron.test/data.bin", { cookie });
    expect(file.status).toBe(200);
    expect((await file.arrayBuffer()).byteLength).toBe(16 * 1024 * 1024);
    // Install, first load and a 16 MB file: seconds, not the minute that production took.
    expect(Date.now() - start).toBeLessThan(30_000);
  }, 60_000);
});

describe("the platform's mail", () => {
  it("sends a sign-in code through Email Service, from the platform's address", async () => {
    await org("acme", "addPerson", { name: "Ada", email: "ada@acme.test" });
    await worker.fetch("/__test/sent");
    const reply = await worker.fetch("/", {
      method: "POST",
      headers: {
        "x-test-url": "https://acme.forgeron.test/code",
        origin: "https://acme.forgeron.test",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ email: "ada@acme.test" }),
    });
    expect(reply.status).toBe(200);
    const [mail] = (await (await worker.fetch("/__test/sent")).json()) as {
      from: unknown;
      to: string;
      subject: string;
    }[];
    expect(mail).toMatchObject({
      from: { name: "Forgeron", email: "noreply@forgeron.test" },
      to: "ada@acme.test",
    });
    expect(mail?.subject).toMatch(/^\d{6} is your sign-in code$/);
  });
});

describe("the pages of the sign-in", () => {
  // The pages are the kit's components (React) rendered on the server: that must work in workerd
  // itself, not only in the tests' Node.
  it("are drawn by the kit's components in the Worker", async () => {
    const reply = await at("https://acme.forgeron.test/");
    expect(reply.status).toBe(200);
    const html = await reply.text();
    expect(html).toContain('data-slot="button"');
    expect(html).toContain('class="fg-field-label"');
    expect(html).toContain("Send me a code");
    expect(reply.headers.get("content-security-policy")).toContain(
      "style-src-attr 'unsafe-inline'",
    );
  });
});

describe("the code mode", () => {
  const loader = { get: () => ({ getEntrypoint: () => ({ fetch: async () => new Response() }) }) };
  const namespace = { get: () => ({ fetch: async () => new Response() }) };

  it("is the loader unless the namespace is asked for", () => {
    expect(codeMode({ SF_LOADER: loader })).toBe("loader");
    expect(codeMode({ SF_APP_CODE: "namespace", SF_APP_NAMESPACE: namespace })).toBe("namespace");
  });

  it("refuses a mode without its binding, or an unknown one", () => {
    expect(() => codeMode({})).toThrow("SF_LOADER");
    expect(() => codeMode({ SF_APP_CODE: "namespace", SF_LOADER: loader })).toThrow(
      "SF_APP_NAMESPACE",
    );
    expect(() => codeMode({ SF_APP_CODE: "platform", SF_LOADER: loader })).toThrow(
      'it is "loader" or "namespace"',
    );
  });
});
