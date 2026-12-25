import { describe, expect, it } from "vitest";

import {
  addressOf,
  clientFromDocument,
  pkceMatches,
  redirectMatches,
  redirectUriAllowed,
} from "./oauth.ts";

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("PKCE", () => {
  it("accepts the verifier of an S256 challenge and nothing else", async () => {
    expect(await pkceMatches(CHALLENGE, VERIFIER)).toBe(true);
    expect(await pkceMatches(CHALLENGE, `${VERIFIER}x`)).toBe(false);
    expect(await pkceMatches(CHALLENGE, "short")).toBe(false);
    expect(await pkceMatches(CHALLENGE, `${VERIFIER.slice(0, 42)} `)).toBe(false);
  });
});

describe("redirect addresses", () => {
  it("allows https, http on this machine, and an app's own scheme", () => {
    for (const ok of [
      "https://claude.ai/api/mcp/auth_callback",
      "http://localhost:8080/cb",
      "http://127.0.0.1/cb",
      "cursor://anysphere.cursor/mcp",
    ])
      expect(redirectUriAllowed(ok)).toBe(true);
    for (const bad of [
      "http://example.com/cb",
      "javascript://x/%0aalert(1)",
      "data://x",
      "https://a.test/cb#frag",
      "https://user@a.test/cb",
      "https://a.test/c b",
      "https://a;b/cb",
      "https://a,b/cb",
      "https://*/cb",
      "https://a%20b/cb",
      "x://a;b/",
      "http://[a;b]/",
      "nonsense",
    ])
      expect(redirectUriAllowed(bad)).toBe(false);
  });

  it("lets a desktop app pick its port, and only that", () => {
    const registered = ["http://127.0.0.1:3000/cb", "https://app.test/cb"];
    expect(redirectMatches(registered, "http://127.0.0.1:41234/cb")).toBe(true);
    expect(redirectMatches(registered, "http://127.0.0.1:41234/other")).toBe(false);
    expect(redirectMatches(registered, "https://app.test:8443/cb")).toBe(false);
    expect(redirectMatches(registered, "https://app.test/cb")).toBe(true);
  });

  it("reads an address into its parts", () => {
    expect(addressOf("https://Claude.ai:443/a?b=1")).toEqual({
      scheme: "https",
      host: "claude.ai",
      port: "443",
      rest: "/a?b=1",
    });
    expect(addressOf("http://[::1]:9/x")).toMatchObject({ host: "[::1]", port: "9" });
  });
});

describe("a client's metadata document", () => {
  const url = "https://client.test/oauth/client.json";
  it("is the client when its client_id is its own address", () => {
    const read = clientFromDocument(
      url,
      {
        client_id: url,
        client_name: "  Claude\u0007  ",
        redirect_uris: ["https://client.test/cb"],
      },
      10,
    );
    expect(read).toEqual({
      ok: true,
      value: {
        id: url,
        name: "Claude",
        redirectUris: ["https://client.test/cb"],
        kind: "document",
        fetched: 10,
      },
    });
  });

  it("is refused when it names another address, a secret, or a redirect it may not", () => {
    expect(
      clientFromDocument(
        url,
        { client_id: "https://other.test/x", redirect_uris: ["https://client.test/cb"] },
        0,
      ),
    ).toMatchObject({ ok: false, error: "invalid_client_metadata" });
    expect(
      clientFromDocument(
        url,
        {
          client_id: url,
          token_endpoint_auth_method: "client_secret_basic",
          redirect_uris: ["https://client.test/cb"],
        },
        0,
      ),
    ).toMatchObject({ ok: false, error: "invalid_client_metadata" });
    expect(
      clientFromDocument(url, { client_id: url, redirect_uris: ["javascript://x"] }, 0),
    ).toMatchObject({ ok: false, error: "invalid_redirect_uri" });
    expect(clientFromDocument(url, { client_id: url, redirect_uris: [] }, 0)).toMatchObject({
      ok: false,
      error: "invalid_redirect_uri",
    });
    expect(clientFromDocument(url, null, 0)).toMatchObject({ ok: false });
  });
});
