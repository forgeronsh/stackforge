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

const APP = "https://hello.acme.forgeron.test";
const SIGN_IN = "https://sign-in.acme.forgeron.test";

describe("the front door of an Organization", () => {
  it("signs a person into an app by the handshake, and keeps everyone else out", async () => {
    await org("installApp", "local.hello", {});
    const eve = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
    await org("addToTeam", eve, "admin");
    const { token: orgToken } = (await org("startSession", eve, "passkey")) as { token: string };

    // Not signed in: a page goes to the sign-in address, an API call is told why.
    const page = await at(`${APP}/greetings?x=1`, { headers: { accept: "text/html" } });
    expect(page.status).toBe(302);
    const handoff = new URL(page.headers.get("location") ?? "");
    expect(`${handoff.origin}${handoff.pathname}`).toBe(`${SIGN_IN}/_sf/handoff`);
    expect(handoff.searchParams.get("return")).toBe("/greetings?x=1");
    const say = (cookie?: string) =>
      at(`${APP}/api/greetings.sayHello`, {
        method: "POST",
        body: JSON.stringify({ name: "Bob" }),
        ...(cookie === undefined ? {} : { cookie }),
      });
    expect((await say()).status).toBe(401);

    // The sign-in address knows nobody without the Organization session.
    expect((await at(handoff.toString())).status).toBe(401);
    const coded = await at(handoff.toString(), { cookie: `__Host-sf_org=${orgToken}` });
    expect(coded.status).toBe(302);
    const session = new URL(coded.headers.get("location") ?? "");
    expect(`${session.origin}${session.pathname}`).toBe(`${APP}/_sf/session`);

    const traded = await at(session.toString());
    expect(traded.status).toBe(302);
    expect(traded.headers.get("location")).toBe("/greetings?x=1");
    const set = traded.headers.get("set-cookie") ?? "";
    expect(set).toMatch(
      /^__Host-sf_session=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/,
    );
    const appCookie = set.split(";")[0] ?? "";
    // The code is used once.
    expect((await at(session.toString())).status).toBe(401);

    const said = await say(`theme=dark; ${appCookie}`);
    expect(said.status).toBe(200);
    expect(await said.json()).toMatchObject({ ok: true, result: { message: "Hello, Bob!" } });
    // The app's cookie opens no other address, the Organization's opens no app.
    expect((await say(`__Host-sf_session=${orgToken}`)).status).toBe(401);

    // Signing out of the Organization ends the app session too.
    await org("endSession", { token: orgToken });
    expect((await say(appCookie)).status).toBe(401);
  });

  it("goes back only to a path of the same address, and serves nothing elsewhere", async () => {
    const eve = (await org("addPerson", { name: "Eve2", email: "eve2@acme.test" })) as string;
    const { token } = (await org("startSession", eve, "passkey")) as { token: string };
    const coded = await at(`${SIGN_IN}/_sf/handoff?app=hello&return=//evil.test/x`, {
      cookie: `__Host-sf_org=${token}`,
    });
    expect(new URL(coded.headers.get("location") ?? "").searchParams.get("return")).toBe("/");
    expect((await at("https://nope.acme.forgeron.test/")).status).toBe(404);
    expect((await at("https://hello.acme.other.test/")).status).toBe(404);
    expect((await at(`${SIGN_IN}/_sf/handoff?app=nope`)).status).toBe(404);
  });
});
