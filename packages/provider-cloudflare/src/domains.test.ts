/**
 * The platform worker with its Organizations on another domain than the console, moved from it:
 * what a former address answers, what a passkey made there is worth, and what an app's cookies
 * may reach.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { ownCookies } from "./http.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

const COOKIE_APP = `
export default {
  async fetch() {
    const headers = new Headers();
    headers.append("set-cookie", "theme=dark; Path=/; Domain=forgeron-run.test; Secure");
    headers.append("set-cookie", "__Host-sf_session=stolen; Path=/; Secure");
    return new Response("set", { headers });
  },
};
`;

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
      SF_DOMAIN: "forgeron-run.test",
      SF_CONSOLE_DOMAIN: "forgeron-sh.test",
      SF_FORMER_DOMAINS: "forgeron-sh.test",
      SF_MAIL_FROM: "noreply@forgeron-sh.test",
    },
    loaders: ["SF_LOADER"],
    entrypoints: { SF_APP_TAIL: "AppLogTail" },
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  const { files } = await sealedBundle({
    org: "acme",
    app: "local.cookies",
    version: "1.0.0",
    migrations: [],
    worker: COOKIE_APP,
    assets: {},
  });
  const reply = await worker.fetch("/__test/install?org=acme", {
    method: "POST",
    body: JSON.stringify({ files }),
  });
  if (!((await reply.json()) as { ok: boolean }).ok) throw new Error("the app did not install");
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return reply.ok ? ((await reply.json()) as { result: unknown }).result : null;
};

const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

const NEW = "https://acme.forgeron-run.test";
const OLD = "https://acme.forgeron-sh.test";

describe("an Organization on another domain than the console", () => {
  it("leads a former page to the same page, and the bare domain to the console", async () => {
    for (const [from, to] of [
      [`${OLD}/invite?token=abc`, `${NEW}/invite?token=abc`],
      [
        "https://cookies-acme.forgeron-sh.test/issues/42?x=1",
        "https://cookies-acme.forgeron-run.test/issues/42?x=1",
      ],
      ["https://forgeron-run.test/", "https://console.forgeron-sh.test"],
    ] as const) {
      const reply = await at(from);
      expect({ from, status: reply.status, to: reply.headers.get("location") }).toEqual({
        from,
        status: 302,
        to,
      });
      expect(reply.headers.get("cache-control")).toBe("no-store");
    }
    expect((await at("https://console.forgeron-run.test/")).status).toBe(404);
  });

  it("refuses a former call and the former MCP address, naming the new one", async () => {
    for (const reply of [
      await at(`${OLD}/mcp`, { method: "POST", body: "{}" }),
      await at(`${OLD}/.well-known/oauth-protected-resource/mcp`),
    ]) {
      expect(reply.status).toBe(410);
      expect(reply.headers.get("location")).toBeNull();
      expect(await reply.text()).toContain(`${NEW}/`);
    }
    const metadata = (await (
      await at(`${NEW}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as { resource: string };
    expect(metadata.resource).toBe(`${NEW}/mcp`);
  });

  it("counts a passkey at the address it was made at only", async () => {
    const person = (await org("addPerson", { name: "Ivy", email: "ivy@acme.test" })) as string;
    const { token } = (await org("startSession", person, "email_code")) as { token: string };
    await org("passkeyFromBefore", person);
    const passkeys = async (rpId: string) =>
      ((await org("whoIs", token, rpId)) as { passkeys: number }).passkeys;
    // So the sign-in by mail offers a new one there.
    expect(await passkeys("acme.forgeron-run.test")).toBe(0);
    expect(await passkeys("acme.forgeron-sh.test")).toBe(1);
  });

  it("lets a sign-in form go on to the apps and to the console", async () => {
    const csp = (await at(`${NEW}/`)).headers.get("content-security-policy");
    expect(csp).toContain(
      "form-action 'self' https://*.forgeron-run.test https://console.forgeron-sh.test",
    );
  });

  it("keeps an app's cookies to its own address, and off the platform's names", async () => {
    const person = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
    await org("addToTeam", person, "admin");
    const { token } = (await org("startSession", person, "passkey")) as { token: string };
    const handed = await at(`${NEW}/?app=cookies`, { cookie: `__Host-sf_org=${token}` });
    const traded = await at(handed.headers.get("location") ?? "");
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const reply = await at("https://cookies-acme.forgeron-run.test/hello", { cookie });
    expect(await reply.text()).toBe("set");
    expect(reply.headers.getSetCookie()).toEqual(["theme=dark; Path=/; Secure"]);
  });
});

describe("ownCookies", () => {
  it("takes Domain off however it is written, and leaves the rest", () => {
    const headers = new Headers();
    for (const line of [
      "a=1;DOMAIN = .forgeron.run;Path=/",
      "b=domain=x; Path=/",
      " __HOST-SF_org=x; Path=/",
    ])
      headers.append("set-cookie", line);
    const answer = ownCookies(new Response(null, { status: 204, headers }));
    expect(answer.status).toBe(204);
    expect(answer.headers.getSetCookie()).toEqual(["a=1;Path=/", "b=domain=x; Path=/"]);
  });
});
