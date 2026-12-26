import { expect, test } from "vitest";

import fixtures from "../../../fixtures/connectors/addresses.json" with { type: "json" };
import { connectionAddress, databaseAddress, refusedConnection, withProof } from "./connectors.ts";

test.each(fixtures.addresses)("$path under $base", ({ base, path, url }) => {
  expect(connectionAddress(new URL(base), path)?.href ?? null).toBe(url);
});

test.each(fixtures.bases)("an admin connects to $url: $accepted", ({ type, url, accepted }) => {
  expect(refusedConnection(url, { development: false }, type) === null).toBe(accepted);
});

test.each(fixtures.databases)("where $url leads", ({ url, address }) => {
  expect(databaseAddress(url)).toEqual(address);
});

test("a development host reaches its own machine, no host its own platform", () => {
  expect(refusedConnection("http://localhost:4000", { development: true })).toBeNull();
  expect(
    refusedConnection("https://moreau.forgeron.run", {
      development: false,
      ownDomains: ["forgeron.run"],
    }),
  ).toContain("bridge");
});

test("the proof takes the place of what the app wrote", () => {
  const app = [
    { name: "authorization", value: "Bearer mine" },
    { name: "x-api-key", value: "mine" },
  ];
  expect(withProof(app, { kind: "basic", username: "é", password: "p" })).toEqual([
    { name: "x-api-key", value: "mine" },
    { name: "authorization", value: "Basic w6k6cA==" },
  ]);
  expect(withProof(app, { kind: "header", name: "X-Api-Key", value: "k" })).toEqual([
    { name: "authorization", value: "Bearer mine" },
    { name: "x-api-key", value: "k" },
  ]);
  expect(withProof(app, { kind: "none" })).toEqual(app);
});
