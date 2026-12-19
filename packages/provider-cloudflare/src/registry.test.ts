import { describe, expect, it } from "vitest";

import { mayFetch, registryFetch } from "./registry.ts";

describe("what a builder may fetch", () => {
  it("lets through the npm registry and Forgeron's release downloads only", () => {
    expect(mayFetch(new URL("https://registry.npmjs.org/zod/-/zod-4.6.7.tgz"))).toBe(true);
    expect(
      mayFetch(
        new URL(
          "https://github.com/forgeronsh/ui/releases/download/ui-v0.3.0/forgeron-ui-0.3.0.tgz",
        ),
      ),
    ).toBe(true);
    expect(mayFetch(new URL("https://github.com/someone/ui/releases/download/v1/x.tgz"))).toBe(
      false,
    );
    expect(mayFetch(new URL("https://github.com/forgeronsh/ui/archive/main.zip"))).toBe(false);
    expect(mayFetch(new URL("https://example.com/"))).toBe(false);
    expect(mayFetch(new URL("http://registry.npmjs.org/zod"))).toBe(false);
  });

  it("refuses writes and other addresses, and follows a download's redirect", async () => {
    const seen: { url: string; redirect: string | undefined }[] = [];
    const upstream = (async (url: string, init?: RequestInit) => {
      seen.push({ url, redirect: init?.redirect });
      return new Response("ok");
    }) as typeof fetch;
    const post = new Request("https://registry.npmjs.org/-/user", { method: "PUT" });
    expect((await registryFetch(post, upstream)).status).toBe(405);
    expect((await registryFetch(new Request("https://evil.test/"), upstream)).status).toBe(403);
    const got = await registryFetch(
      new Request("https://registry.npmjs.org/react", { headers: { authorization: "x" } }),
      upstream,
    );
    expect(await got.text()).toBe("ok");
    expect(seen).toEqual([{ url: "https://registry.npmjs.org/react", redirect: "follow" }]);
  });
});
