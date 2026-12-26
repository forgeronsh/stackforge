import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { toBase64Url, utf8 } from "./bytes.ts";
import { issuerKeys, trustedBy, type MachineTrust } from "./trust.ts";

interface Case {
  name: string;
  home: string;
  now: number;
  /** The token in its three parts, the first two as they read before base64url. */
  header: string;
  claims: string;
  signature: string;
  keys: unknown;
  trusts: MachineTrust[];
  expect: { at: number; pinned: string | null } | string;
}
const cases = JSON.parse(
  readFileSync(new URL("../../../fixtures/oidc/machines.json", import.meta.url), "utf8"),
) as Case[];

it.each(cases)("trusts as in Rust: $name", async (given) => {
  const parts = [given.header, given.claims].map((text) => toBase64Url(utf8(text)));
  const token = [...parts, given.signature].join(".");
  const { trusts, home, keys, now } = given;
  expect(await trustedBy(token, trusts, home, keys, now)).toEqual(given.expect);
});

it("finds the keys of a service that signs nobody in", async () => {
  // GitHub Actions names no address to sign in at.
  const issuer = "https://token.actions.githubusercontent.com";
  const says = (document: object) => async () => ({
    status: 200,
    headers: [],
    body: utf8(JSON.stringify(document)),
  });
  const keys = `${issuer}/.well-known/jwks`;
  expect(await issuerKeys(says({ issuer, jwks_uri: keys }), issuer)).toEqual({ keys });
  for (const wrong of [{ issuer: "https://other.example", jwks_uri: keys }, { issuer }])
    expect(await issuerKeys(says(wrong), issuer)).toHaveProperty("refused");
});
