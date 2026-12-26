import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const hello = join(root, "examples/hello");
let worker: Workerd;

beforeAll(async () => {
  const files = [
    join(hello, "app.ts"),
    ...readdirSync(join(hello, "modules"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"))
      .map((f) => join(hello, "modules", f)),
  ];
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": entryOf(files) }) },
    loaders: ["LOADER"],
  });
  const migrations = readdirSync(join(hello, "migrations"))
    .sort()
    .map((f) => readFileSync(join(hello, "migrations", f), "utf8"));
  // The App Host of hello in the Organization acme, as installing it would make it.
  await worker.fetch("/__test/open?host=acme/local.hello", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "hello",
      description: "hello behind the front door",
      app: { id: "local.hello", version: "0.1.0" },
      resources: [{ kind: "database", name: "main", migrations }],
    }),
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

/** A request to an address of the front door, redirects not followed. */
const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

const SIGN_IN = "https://acme.forgeron.test";
const REDIRECT = "https://client.test/callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

/** A member of acme, signed in on its address: their Organization session cookie. */
async function member(email: string, team: string | null = "admin") {
  const id = (await org("addPerson", { name: email, email })) as string;
  if (team !== null) await org("addToTeam", id, team);
  const { token } = (await org("startSession", id, "passkey")) as { token: string };
  return { id, cookie: `__Host-sf_org=${token}` };
}

/** Runs the whole authorization of a client for a member: registration, consent, tokens. */
async function connect(cookie: string) {
  const registered = await at(`${SIGN_IN}/register`, {
    method: "POST",
    body: JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT] }),
  });
  expect(registered.status).toBe(201);
  const { client_id: client } = (await registered.json()) as { client_id: string };
  const query = form({
    client_id: client,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${SIGN_IN}/mcp`,
  });
  const consent = await at(`${SIGN_IN}/authorize?${query}`, { cookie });
  expect(consent.status).toBe(200);
  const page = await consent.text();
  expect(page).toContain("Test client");
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
  const allowed = await at(`${SIGN_IN}/authorize`, {
    method: "POST",
    cookie,
    headers: { origin: SIGN_IN, "content-type": "application/x-www-form-urlencoded" },
    body: `${query}&csrf=${encodeURIComponent(csrf)}&decision=allow`,
  });
  expect(allowed.status).toBe(302);
  const back = new URL(allowed.headers.get("location") ?? "");
  expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("xyz");
  expect(back.searchParams.get("iss")).toBe(SIGN_IN);
  return { client, code: back.searchParams.get("code") ?? "" };
}

const token = (fields: Record<string, string>) =>
  at(`${SIGN_IN}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form(fields),
  });

const rpc = (bearer: string, method: string, params: unknown = {}) =>
  at(`${SIGN_IN}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  });

interface ToolReply {
  result: { content: { text: string }[]; isError?: boolean };
}
const script = async (bearer: string, tool: string, code: string) => {
  const reply = (await (
    await rpc(bearer, "tools/call", { name: tool, arguments: { code } })
  ).json()) as ToolReply;
  return reply.result;
};

describe("the MCP address of an Organization", () => {
  it("publishes its OAuth metadata and turns an anonymous call away", async () => {
    const anonymous = await at(`${SIGN_IN}/mcp`, { method: "POST", body: "{}" });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toContain(
      `resource_metadata="${SIGN_IN}/.well-known/oauth-protected-resource/mcp"`,
    );
    const resource = (await (
      await at(`${SIGN_IN}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource).toMatchObject({
      resource: `${SIGN_IN}/mcp`,
      authorization_servers: [SIGN_IN],
    });
    const server = (await (
      await at(`${SIGN_IN}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(server).toMatchObject({
      issuer: SIGN_IN,
      authorization_endpoint: `${SIGN_IN}/authorize`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
    expect((await at(`${SIGN_IN}/mcp`)).status).toBe(405);
  });

  it("sends a person who is not signed in to sign in, and back to the consent", async () => {
    const asked = await at(`${SIGN_IN}/authorize?client_id=x&redirect_uri=${REDIRECT}`);
    expect(asked.status).toBe(302);
    const there = new URL(asked.headers.get("location") ?? "");
    expect(`${there.origin}${there.pathname}`).toBe(`${SIGN_IN}/`);
    expect(there.searchParams.get("return")).toBe(
      `/authorize?client_id=x&redirect_uri=${REDIRECT}`,
    );
    // Signed in, the sign-in address hands the person on to the consent.
    const eve = await member("eve@acme.test");
    const handed = await at(there.toString(), { cookie: eve.cookie });
    expect(handed.status).toBe(302);
    expect(handed.headers.get("location")).toBe(there.searchParams.get("return"));
  });

  it("refuses a client that declared another address, and a posted form without its key", async () => {
    const eve = await member("eve2@acme.test");
    const registered = await at(`${SIGN_IN}/register`, {
      method: "POST",
      body: JSON.stringify({ client_name: "C", redirect_uris: [REDIRECT] }),
    });
    const { client_id: client } = (await registered.json()) as { client_id: string };
    // The consent says where the browser goes back: a client gives itself its name.
    const asked = form({
      client_id: client,
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
    });
    const consent = await at(`${SIGN_IN}/authorize?${asked}`, { cookie: eve.cookie });
    expect(await consent.text()).toContain(`<strong>${new URL(REDIRECT).host}</strong>`);
    const query = form({
      client_id: client,
      redirect_uri: "https://evil.test/cb",
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
    });
    expect((await at(`${SIGN_IN}/authorize?${query}`, { cookie: eve.cookie })).status).toBe(400);
    const wrong = await at(`${SIGN_IN}/authorize`, {
      method: "POST",
      cookie: eve.cookie,
      headers: { origin: SIGN_IN, "content-type": "application/x-www-form-urlencoded" },
      body: `${query.replace("evil.test", "client.test")}&csrf=nope&decision=allow`,
    });
    expect(wrong.status).toBe(400);
    expect(
      (await at(`${SIGN_IN}/authorize`, { method: "POST", cookie: eve.cookie, body: query }))
        .status,
    ).toBe(400);
  });

  it("serves code mode: a member searches and runs a script on the apps they may open", async () => {
    await org("installApp", "local.hello", {});
    await org("openAtForTest", "local.hello", []);
    const ada = await member("ada@acme.test");
    const { client, code } = await connect(ada.cookie);

    // A wrong verifier, another client or another address redeems nothing; the right one does.
    const bad = await token({
      grant_type: "authorization_code",
      client_id: client,
      code,
      redirect_uri: REDIRECT,
      code_verifier: "x".repeat(43),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_grant" });

    const again = await connect(ada.cookie);
    const redeemed = await token({
      grant_type: "authorization_code",
      client_id: again.client,
      code: again.code,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      resource: `${SIGN_IN}/mcp`,
    });
    expect(redeemed.status).toBe(200);
    const tokens = (await redeemed.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    expect(tokens.token_type).toBe("Bearer");

    const listed = (await (await rpc(tokens.access_token, "tools/list")).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(listed.result.tools.map((t) => t.name)).toEqual(["search", "execute"]);
    const init = (await (
      await rpc(tokens.access_token, "initialize", { protocolVersion: "2025-11-25" })
    ).json()) as {
      result: { instructions: string };
    };
    expect(init.result.instructions).toContain("hello (hello)");

    const found = await script(
      tokens.access_token,
      "search",
      'async () => catalog.find("hello").map((o) => o.call)',
    );
    expect(found.isError).toBeUndefined();
    expect(found.content[0]?.text).toContain("hello.greetings.sayHello");

    // A write is a preview until it goes through apps.apply; the app does it for the member.
    const preview = await script(
      tokens.access_token,
      "execute",
      'async () => await apps.hello.greetings.sayHello({ name: "Bob" })',
    );
    expect(preview.content[0]?.text).toContain('"preview": true');
    const done = await script(
      tokens.access_token,
      "execute",
      'async () => await apps.apply.hello.greetings.sayHello({ name: "Bob" })',
    );
    expect(done.isError).toBeUndefined();
    expect(done.content[0]?.text).toContain("Hello, Bob!");
    const read = await script(
      tokens.access_token,
      "execute",
      "async () => (await apps.hello.greetings.list({})).length",
    );
    expect(read.content[0]?.text).toContain('"result": 1');

    // The Organization keeps a line per script: who, and which operations it called.
    const log = (await org("mcpLog", 50)) as { op: string; detail: string }[];
    const executed = log.filter((l) => l.op === "mcp.execute");
    expect(executed.length).toBe(3);
    expect(executed.map((l) => l.detail).join(" ")).toContain("hello.greetings_sayHello");

    // With the classic setting, one tool per operation and no code mode.
    await org("setMcpClassic", true);
    const classic = (await (await rpc(tokens.access_token, "tools/list")).json()) as {
      result: { tools: { name: string }[] };
    };
    const names = classic.result.tools.map((t) => t.name);
    expect(names).toContain("hello_greetings_sayHello");
    expect(names).not.toContain("execute");
    const called = (await (
      await rpc(tokens.access_token, "tools/call", {
        name: "hello_greetings_list",
        arguments: {},
      })
    ).json()) as { result?: unknown };
    expect(called.result).toBeDefined();
    const refused = (await (
      await rpc(tokens.access_token, "tools/call", { name: "execute", arguments: { code: "1" } })
    ).json()) as { error?: { code: number } };
    expect(refused.error?.code).toBe(-32602);
    await org("setMcpClassic", false);

    // The refresh token gives new tokens once; used twice, it ends the connection.
    const refreshed = await token({
      grant_type: "refresh_token",
      client_id: again.client,
      refresh_token: tokens.refresh_token,
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };
    expect((await rpc(next.access_token, "ping")).status).toBe(200);
    expect(
      (
        await token({
          grant_type: "refresh_token",
          client_id: again.client,
          refresh_token: tokens.refresh_token,
        })
      ).status,
    ).toBe(400);
    expect((await rpc(next.access_token, "ping")).status).toBe(401);

    // A code presented twice ends the connection it made (OAuth 2.1).
    const third = await connect(ada.cookie);
    const grant = (await (
      await token({
        grant_type: "authorization_code",
        client_id: third.client,
        code: third.code,
        redirect_uri: REDIRECT,
        code_verifier: VERIFIER,
      })
    ).json()) as { access_token: string };
    expect((await rpc(grant.access_token, "ping")).status).toBe(200);
    expect(
      (
        await token({
          grant_type: "authorization_code",
          client_id: third.client,
          code: third.code,
          redirect_uri: REDIRECT,
          code_verifier: VERIFIER,
        })
      ).status,
    ).toBe(400);
    expect((await rpc(grant.access_token, "ping")).status).toBe(401);
  });

  it("shows an app's views: a card in the chat, a panel beside it, as the person", async () => {
    const views = {
      "_sf/views/index.json": JSON.stringify({
        format: "stackforge.views/1",
        views: [
          {
            name: "greeting-card",
            kind: "card",
            title: "Greeting",
            description: "One greeting.",
            access: "read",
          },
          {
            name: "greeting-board",
            kind: "panel",
            title: "Greetings",
            description: "All greetings.",
            access: "read",
          },
          {
            name: "secret-board",
            kind: "panel",
            title: "Secret",
            description: "Admins only.",
            access: "admin-only",
          },
        ],
      }),
      "_sf/views/greeting-card.html": "<!doctype html><head></head><body>card</body>",
      "_sf/views/greeting-board.html": "<!doctype html><head></head><body>board</body>",
    };
    await worker.fetch("/__test/views", { method: "POST", body: JSON.stringify(views) });
    try {
      const ada = await member("views@acme.test");
      const { client, code } = await connect(ada.cookie);
      const tokens = (await (
        await token({
          grant_type: "authorization_code",
          client_id: client,
          code,
          redirect_uri: REDIRECT,
          code_verifier: VERIFIER,
        })
      ).json()) as { access_token: string };
      const bearer = tokens.access_token;
      const call = async (name: string, args: unknown) =>
        (
          (await (await rpc(bearer, "tools/call", { name, arguments: args })).json()) as {
            result: {
              content: { text: string }[];
              structuredContent?: Record<string, unknown>;
              isError?: boolean;
            };
          }
        ).result;

      const listed = (await (await rpc(bearer, "tools/list")).json()) as {
        result: {
          tools: {
            name: string;
            _meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
          }[];
        };
      };
      const names = listed.result.tools.map((t) => t.name);
      expect(names).toEqual([
        "search",
        "execute",
        "forgeron_show",
        "forgeron_open",
        "forgeron_view_source",
        "forgeron_call",
      ]);
      const byName = Object.fromEntries(listed.result.tools.map((t) => [t.name, t._meta?.ui]));
      expect(byName["forgeron_show"]?.resourceUri).toBe("ui://forgeron/card");
      expect(byName["forgeron_open"]?.resourceUri).toBe("ui://forgeron/panel");
      expect(byName["forgeron_call"]?.visibility).toEqual(["app"]);

      const init = (await (
        await rpc(bearer, "initialize", { protocolVersion: "2025-11-25" })
      ).json()) as {
        result: { instructions: string };
      };
      expect(init.result.instructions).toContain("hello / greeting-card (card)");
      // A view the person's levels do not reach is not even named.
      expect(init.result.instructions).not.toContain("secret-board");

      const resource = (await (
        await rpc(bearer, "resources/read", { uri: "ui://forgeron/panel" })
      ).json()) as { result: { contents: { mimeType: string; text: string }[] } };
      expect(resource.result.contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
      expect(resource.result.contents[0]?.text).toContain("forgeron_view_source");

      const card = await call("forgeron_show", {
        app: "hello",
        view: "greeting-card",
        params: { id: "1" },
      });
      expect(card.structuredContent).toEqual({
        app: "hello",
        view: "greeting-card",
        params: { id: "1" },
      });
      // A panel opens with forgeron_open, a card shows with forgeron_show.
      expect((await call("forgeron_show", { app: "hello", view: "greeting-board" })).isError).toBe(
        true,
      );
      expect(
        (await call("forgeron_open", { app: "hello", view: "greeting-board" })).isError,
      ).toBeUndefined();
      expect((await call("forgeron_open", { app: "hello", view: "secret-board" })).isError).toBe(
        true,
      );
      expect((await call("forgeron_show", { app: "nope", view: "greeting-card" })).isError).toBe(
        true,
      );

      const source = await call("forgeron_view_source", { app: "hello", view: "greeting-card" });
      expect(source.structuredContent).toEqual({ html: views["_sf/views/greeting-card.html"] });

      // The view's own calls go to the app as the person: a query reads, a bad name is refused.
      const read = await call("forgeron_call", {
        app: "hello",
        operation: "greetings.list",
        input: {},
      });
      expect(read.isError).toBeUndefined();
      const refused = await call("forgeron_call", { app: "hello", operation: "not-an-operation" });
      expect(refused.isError).toBe(true);
    } finally {
      await worker.fetch("/__test/views", { method: "DELETE" });
    }
  });

  it("keeps out an app the member holds no level in, and ends a connection on revoke", async () => {
    const guest = await member("guest@acme.test", null);
    const { client, code } = await connect(guest.cookie);
    const tokens = (await (
      await token({
        grant_type: "authorization_code",
        client_id: client,
        code,
        redirect_uri: REDIRECT,
        code_verifier: VERIFIER,
      })
    ).json()) as { access_token: string };
    const found = await script(
      tokens.access_token,
      "search",
      "async () => catalog.operations.length",
    );
    expect(found.content[0]?.text).toContain('"result": 0');
    const revoked = await at(`${SIGN_IN}/revoke`, {
      method: "POST",
      body: form({ token: tokens.access_token }),
    });
    expect(revoked.status).toBe(200);
    expect((await rpc(tokens.access_token, "ping")).status).toBe(401);
  });
});
