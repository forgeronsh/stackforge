import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { checkApproval, companyApproval, type Approval, type Asks } from "./approval.ts";
import { toBase64Url, utf8 } from "./bytes.ts";
import type { CompanyClient } from "./oidc.ts";

interface Case {
  name: string;
  issuer: string;
  domain: string | null;
  asks: Asks;
  now: number;
  /** The token in its three parts, the first two as they read before base64url. */
  header: string;
  claims: string;
  signature: string;
  keys: unknown;
  expect: Approval | string;
}
const cases = JSON.parse(
  readFileSync(new URL("../../../fixtures/oidc/approval.json", import.meta.url), "utf8"),
) as Case[];

const companyOf = ({ issuer, domain }: Case): CompanyClient => ({
  service: { issuer, authorize: "", token: "", keys: `${issuer}/keys`, auth: "basic" },
  id: "stackforge",
  domain,
});
const tokenOf = ({ header, claims, signature }: Case) =>
  [...[header, claims].map((text) => toBase64Url(utf8(text))), signature].join(".");

it.each(cases)("approves as in Rust: $name", async (given) => {
  const { asks, keys, now } = given;
  const found = await checkApproval(tokenOf(given), companyOf(given), asks, keys, now);
  expect(found).toEqual(given.expect);
});

it("calls the company only with a token that names it", async () => {
  const [given] = cases as [Case];
  const asked: string[] = [];
  const outside = async ({ url }: { url: string }) => {
    asked.push(url);
    return { status: 503, headers: [], body: new Uint8Array() };
  };
  const { asks, now } = given;
  const company = companyOf(given);
  const other = tokenOf({ ...given, claims: '{"iss":"https://id.other.example"}' });
  expect(await companyApproval(outside, other, company, asks, now)).toBe("issuer");
  expect(await companyApproval(outside, "nothing", company, asks, now)).toBe("issuer");
  expect(asked).toEqual([]);
  expect(await companyApproval(outside, tokenOf(given), company, asks, now)).toBeNull();
  expect(asked).toEqual([`${given.issuer}/keys`]);
});
