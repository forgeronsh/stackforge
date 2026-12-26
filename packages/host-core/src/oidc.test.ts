import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  checkIdentity,
  companyAddress,
  discover,
  refusedIssuer,
  type CompanyClient,
  type CompanyPerson,
  type CompanyService,
} from "./oidc.ts";
import { toBase64Url, utf8 } from "./bytes.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../fixtures/oidc/${name}`, import.meta.url), "utf8"));

interface Identity {
  name: string;
  issuer: string;
  client: string;
  domain: string | null;
  nonce: string;
  now: number;
  /** The token in its three parts, the first two as they read before base64url. */
  header: string;
  claims: string;
  signature: string;
  keys: unknown;
  expect: CompanyPerson | string;
}

it.each(fixture("identity.json") as Identity[])("reads as in Rust: $name", async (given) => {
  const { issuer, client: id, domain } = given;
  const service = { issuer, authorize: "", token: "", keys: "", auth: "basic" as const };
  const parts = [given.header, given.claims].map((text) => toBase64Url(utf8(text)));
  const token = [...parts, given.signature].join(".");
  const client = { service, id, domain };
  expect(await checkIdentity(token, client, given.nonce, given.keys, given.now)).toEqual(
    given.expect,
  );
});

interface Services {
  discovery: {
    name: string;
    issuer: string;
    at: string;
    status: number;
    document: unknown;
    expect: CompanyService | { refused: string };
  }[];
  addresses: {
    client: CompanyClient;
    ask: { redirect: string; state: string; nonce: string; challenge: string };
    expect: string;
  }[];
  issuers: { issuer: string; domain: string | null; refused: boolean }[];
}
const services = fixture("services.json") as Services;

it.each(services.discovery)("discovers as in Rust: $name", async (given) => {
  const asked: string[] = [];
  const found = await discover(async ({ url }) => {
    asked.push(url);
    return { status: given.status, headers: [], body: utf8(JSON.stringify(given.document)) };
  }, given.issuer);
  expect(asked).toEqual([given.at]);
  expect(found).toEqual(given.expect);
});

it.each(services.addresses)("sends people where Rust does", ({ client, ask, expect: address }) => {
  expect(companyAddress(client, ask)).toBe(address);
});

it.each(services.issuers)("takes $issuer with $domain as Rust does", (given) => {
  expect(refusedIssuer(given.issuer, given.domain) !== null).toBe(given.refused);
});
