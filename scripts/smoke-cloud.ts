/**
 * The post-deploy smoke test of Forgeron Cloud (deploy-cloud.yml): real requests to the real
 * platform, on the test Organization `smokeci`, with a session the operator API mints for it.
 *
 *   SF_OPERATOR_TOKEN=... bun scripts/smoke-cloud.ts [--org smokeci] [--domain forgeron.sh]
 *     [--console-domain forgeron.sh] [--former-domain <domain>]
 *
 * Exit code 0 when every check passes, 1 otherwise (the workflow then rolls the deploy back).
 * A check that cannot even start (no operator token, no test Organization) fails too: a deploy
 * nobody can verify is not a good deploy.
 */
/** The app session cookie of the front door (packages/provider-cloudflare/src/http.ts). */
const APP_COOKIE = "__Host-sf_session";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface SmokeConfig {
  org: string;
  /** The Organizations' domain. */
  domain: string;
  /** The console's, where it is another one. */
  consoleDomain?: string;
  /** A domain the Organizations were under: its pages must lead to the current one. */
  formerDomain?: string;
  operatorToken: string;
  /** Slowest answer accepted, in ms (a cold start is slow, a broken request is slower). */
  maxMs?: number;
  fetch?: typeof fetch;
}

type Reply = { status: number; headers: Headers; text: string; ms: number };

export async function runSmoke(config: SmokeConfig): Promise<Check[]> {
  const doFetch = config.fetch ?? fetch;
  const maxMs = config.maxMs ?? 8000;
  const checks: Check[] = [];
  const origin = `https://${config.org}.${config.domain}`;
  const consoleOrigin = `https://console.${config.consoleDomain ?? config.domain}`;

  const get = async (url: string, init: RequestInit = {}): Promise<Reply> => {
    const start = Date.now();
    const response = await doFetch(url, { redirect: "manual", ...init });
    return {
      status: response.status,
      headers: response.headers,
      text: await response.text(),
      ms: Date.now() - start,
    };
  };
  const check = async (
    name: string,
    run: () => Promise<{ ok: boolean; detail: string; ms: number }>,
  ) => {
    try {
      checks.push({ name, ...(await run()) });
    } catch (error) {
      checks.push({ name, ok: false, detail: String(error), ms: 0 });
    }
  };
  const expect = (
    reply: Reply,
    status: number,
    extra: (r: Reply) => string | null = () => null,
  ) => {
    const problem =
      reply.status !== status ? `status ${reply.status}, wanted ${status}` : extra(reply);
    const slow = reply.ms > maxMs ? `took ${reply.ms} ms (limit ${maxMs})` : null;
    const why = problem ?? slow;
    return { ok: why === null, detail: why ?? `${reply.status} in ${reply.ms} ms`, ms: reply.ms };
  };

  // The test session, minted for the test Organization only.
  let tokens: Record<string, string> = {};
  await check("operator: sessions of the test Organization", async () => {
    const reply = await get(`${consoleOrigin}/v1/operator/smoke-sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.operatorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ handle: config.org, apps: ["forgeron.hub", "forgeron.admin"] }),
    });
    const body = JSON.parse(reply.text || "{}") as {
      ok?: boolean;
      tokens?: Record<string, string>;
      message?: string;
    };
    if (reply.status === 200 && body.ok === true && body.tokens) tokens = body.tokens;
    return {
      ok: Object.keys(tokens).length === 2,
      detail: body.message ?? `${reply.status}, ${Object.keys(tokens).length} sessions`,
      ms: reply.ms,
    };
  });
  const hub = tokens["forgeron.hub"];
  const admin = tokens["forgeron.admin"];

  await check("front door: hub page of the Organization", async () => {
    const reply = await get(`${origin}/`, {
      headers: { accept: "text/html", cookie: `${APP_COOKIE}=${hub ?? ""}` },
    });
    return expect(reply, 200, (r) =>
      (r.headers.get("content-type") ?? "").includes("text/html") ? null : "not an HTML page",
    );
  });
  await check("front door: Administration page (/admin/)", async () => {
    const reply = await get(`${origin}/admin/`, {
      headers: { accept: "text/html", cookie: `${APP_COOKIE}_admin=${admin ?? ""}` },
    });
    return expect(reply, 200, (r) =>
      (r.headers.get("content-type") ?? "").includes("text/html") ? null : "not an HTML page",
    );
  });
  // The API goes through the whole path: door, ticket, dispatch, the app's code, host-api ops.
  for (const name of ["apps.list", "people.members"]) {
    await check(`front door: /admin/api/${name} (app code and host-api)`, async () => {
      const reply = await get(`${origin}/admin/api/${name}?input=%7B%7D`, {
        headers: { accept: "application/json", cookie: `${APP_COOKIE}_admin=${admin ?? ""}` },
      });
      return expect(reply, 200, (r) => {
        try {
          JSON.parse(r.text);
          return null;
        } catch {
          return "the body is not JSON";
        }
      });
    });
  }
  await check("files: a file in parts on the real bucket, and a PDF", async () => {
    const reply = await get(`${consoleOrigin}/v1/operator/smoke-files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.operatorToken}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    return expect(reply, 200, (r) => {
      const body = JSON.parse(r.text) as { ok?: boolean; message?: string };
      return body.ok === true ? null : (body.message ?? "no answer");
    });
  });
  await check("front door: a session is required (401, not 5xx)", async () => {
    const reply = await get(`${origin}/admin/api/apps.list?input=%7B%7D`, {
      headers: { accept: "application/json" },
    });
    return expect(reply, 401);
  });
  await check("MCP address answers (/mcp without a token is 401)", async () => {
    const reply = await get(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    return expect(reply, 401);
  });
  await check("MCP discovery (/.well-known/oauth-protected-resource/mcp)", async () => {
    const reply = await get(`${origin}/.well-known/oauth-protected-resource/mcp`);
    return expect(reply, 200);
  });
  await check("console answers", async () => {
    const reply = await get(`${consoleOrigin}/`);
    return expect(reply, 200);
  });
  const { formerDomain } = config;
  if (formerDomain !== undefined)
    await check("a former address leads to the current one", async () => {
      const reply = await get(`https://${config.org}.${formerDomain}/admin/?from=smoke`);
      return expect(reply, 302, (r) => {
        const to = r.headers.get("location");
        return to === `${origin}/admin/?from=smoke` ? null : `leads to ${to ?? "nowhere"}`;
      });
    });
  return checks;
}

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};

if (import.meta.main) {
  const operatorToken = process.env.SF_OPERATOR_TOKEN ?? "";
  if (operatorToken === "") {
    console.error("SF_OPERATOR_TOKEN is not set: the smoke test cannot start.");
    process.exit(1);
  }
  const consoleDomain = argument("console-domain");
  const formerDomain = argument("former-domain");
  const checks = await runSmoke({
    org: argument("org") ?? "smokeci",
    domain: argument("domain") ?? "forgeron.sh",
    ...(consoleDomain === undefined ? {} : { consoleDomain }),
    ...(formerDomain === undefined ? {} : { formerDomain }),
    operatorToken,
  });
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
  const failed = checks.filter((c) => !c.ok);
  console.log(failed.length === 0 ? "Smoke test passed." : `${failed.length} check(s) failed.`);
  process.exit(failed.length === 0 ? 0 : 1);
}
