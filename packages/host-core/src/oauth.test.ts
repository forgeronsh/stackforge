import type { Connection, OAuthClient, OAuthProvider } from "@stackforge/contracts/host-api";
import { expect, test } from "vitest";

import addresses from "../../../fixtures/connectors/addresses.json" with { type: "json" };
import fixtures from "../../../fixtures/connectors/oauth.json" with { type: "json" };
import { fromUtf8, utf8 } from "./bytes.ts";
import { connectionAddress } from "./connectors.ts";
import {
  accountLabel,
  authorizeAddress,
  codeCall,
  missingScopes,
  ownService,
  providerService,
  readTokens,
  renewalCall,
} from "./oauth.ts";

test.each(fixtures.services)("the calls to $token", (given) => {
  const service =
    given.provider === undefined
      ? ownService(given.connection as Connection)!
      : providerService(given.provider as OAuthProvider, given.client as OAuthClient);
  expect(authorizeAddress(service, fixtures.ask)).toBe(given.authorize);
  const { redirect } = fixtures.ask;
  const code = codeCall(service, { code: "c/1", verifier: "v-1", redirect });
  expect(fromUtf8(code.body!)).toBe(given.code);
  expect(code.url).toBe(given.token);
  expect(code.headers.find((h) => h.name === "authorization")?.value ?? null).toBe(
    given.authorization,
  );
  expect(fromUtf8(renewalCall(service, "r-1").body!)).toBe(given.renewal);
});

test.each(fixtures.answers)("reads $status $body", ({ status, body, tokens, over, code }) => {
  expect(readTokens({ status, headers: [], body: utf8(body) }, 1000)).toEqual(
    tokens === undefined ? { ok: false, over, code } : { ok: true, tokens },
  );
});

test("a scope the person left out shows, whose account it is too", () => {
  const google = providerService("google", { client_id: "a", client_secret: "b" });
  for (const { asked, given, missing } of fixtures.missing)
    expect(missingScopes(google, asked, given)).toEqual(missing);
  for (const { identity, label } of fixtures.labels) expect(accountLabel(identity)).toBe(label);
});

test.each(addresses.hosts)("an account of Google opens $path: $url", ({ path, url }) => {
  const { url: base, hosts } = providerService("google", { client_id: "a", client_secret: "b" });
  expect(connectionAddress(new URL(base), path, hosts)?.href ?? null).toBe(url);
});
