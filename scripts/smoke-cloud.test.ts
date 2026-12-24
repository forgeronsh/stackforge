import { describe, expect, it } from "vitest";

import { runSmoke } from "./smoke-cloud.ts";

const page = (status: number, type = "text/html") =>
  new Response(type === "application/json" ? "[]" : "<html></html>", {
    status,
    headers: { "content-type": type },
  });

/** A fake platform: `broken` lists path prefixes that answer 503. */
function platform(broken: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (broken.some((p) => url.pathname.startsWith(p))) return page(503);
    if (url.pathname === "/v1/operator/smoke-sessions")
      return Response.json({ ok: true, tokens: { "forgeron.hub": "h", "forgeron.admin": "a" } });
    if (url.pathname === "/v1/operator/smoke-files") return Response.json({ ok: true });
    const cookie = new Headers(init?.headers).get("cookie") ?? "";
    if (url.pathname.startsWith("/admin/api/"))
      return cookie.includes("=a") ? page(200, "application/json") : page(401, "application/json");
    if (url.pathname === "/mcp") return page(401, "application/json");
    return page(200);
  }) as typeof fetch;
}

const config = { org: "smokeci", domain: "forgeron.sh", operatorToken: "t".repeat(40) };

describe("smoke test", () => {
  it("passes on a healthy platform", async () => {
    const checks = await runSmoke({ ...config, fetch: platform() });
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.length).toBeGreaterThan(6);
  });

  it("asks the console and a former address at their own domains", async () => {
    const domains = { domain: "new.test", consoleDomain: "own.test", formerDomain: "own.test" };
    const seen = new Set<string>();
    const moved =
      (to: string): typeof fetch =>
      async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        seen.add(url.host);
        return url.host === "smokeci.own.test"
          ? Response.redirect(`https://smokeci.${to}${url.pathname}${url.search}`, 302)
          : platform()(input, init);
      };
    const good = await runSmoke({ ...config, ...domains, fetch: moved("new.test") });
    expect(good.filter((c) => !c.ok)).toEqual([]);
    expect([...seen].toSorted()).toEqual([
      "console.own.test",
      "smokeci.new.test",
      "smokeci.own.test",
    ]);
    const bad = await runSmoke({ ...config, ...domains, fetch: moved("elsewhere.test") });
    expect(bad.filter((c) => !c.ok).map((c) => c.name)).toEqual([
      "a former address leads to the current one",
    ]);
  });

  it("fails when the app API answers 503", async () => {
    const checks = await runSmoke({ ...config, fetch: platform(["/admin/api/"]) });
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(
      expect.arrayContaining([expect.stringContaining("/admin/api/apps.list")]),
    );
  });

  it("fails when the sessions cannot be minted", async () => {
    const checks = await runSmoke({ ...config, fetch: platform(["/v1/operator"]) });
    expect(checks[0]?.ok).toBe(false);
  });

  it("fails an answer slower than the limit", async () => {
    const slow: typeof fetch = async (input, init) => {
      await new Promise((r) => setTimeout(r, 20));
      return platform()(input, init);
    };
    const checks = await runSmoke({ ...config, fetch: slow, maxMs: 5 });
    expect(checks.some((c) => !c.ok && c.detail.includes("took"))).toBe(true);
  });
});
