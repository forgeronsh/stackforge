import { describe, expect, it } from "vitest";

import { addressOf, appOrigin, orgOrigin, readPlace } from "./address.ts";

describe("addresses", () => {
  it("reads the console, an Organization and an app, one label under the domain", () => {
    expect(addressOf("console.forgeron.sh", { domain: "forgeron.sh" })).toEqual({
      kind: "console",
    });
    expect(addressOf("edicia.forgeron.sh", { domain: "forgeron.sh" })).toEqual({
      kind: "org",
      org: "edicia",
    });
    expect(addressOf("crm-edicia.forgeron.sh", { domain: "forgeron.sh" })).toEqual({
      kind: "app",
      app: "crm",
      org: "edicia",
    });
  });

  it("refuses two labels, a second hyphen, and what is not a name", () => {
    for (const host of [
      "crm.edicia.forgeron.sh",
      "crm-edicia-x.forgeron.sh",
      "-edicia.forgeron.sh",
      "crm-.forgeron.sh",
      "1crm-edicia.forgeron.sh",
      "forgeron.sh",
      "edicia.forgeron.dev",
    ])
      expect({ host, address: addressOf(host, { domain: "forgeron.sh" }) }).toEqual({
        host,
        address: null,
      });
  });

  it("reads the public address of an app", () => {
    const read = (host: string) => addressOf(`${host}.forgeron.run`, { domain: "forgeron.run" });
    expect(read("help-public-moreau")).toEqual({ kind: "public", app: "help", org: "moreau" });
    expect(read("help-public-moreau--lyon")).toEqual({
      kind: "public",
      app: "help",
      org: "moreau--lyon",
    });
    // An Organization may have this very name.
    expect(read("help-public")).toEqual({ kind: "app", app: "help", org: "public" });
    expect(read("help-public-x-y")).toBeNull();
    expect(read("public-moreau")).toEqual({ kind: "app", app: "public", org: "moreau" });
  });

  it("reads an instance of an Organization, after two hyphens", () => {
    const read = (host: string) => addressOf(`${host}.forgeron.run`, { domain: "forgeron.run" });
    expect(read("moreau--lyon")).toEqual({ kind: "org", org: "moreau--lyon" });
    expect(read("crm-moreau--lyon")).toEqual({ kind: "app", app: "crm", org: "moreau--lyon" });
    expect(readPlace("moreau--lyon")).toEqual({ organization: "moreau", instance: "lyon" });
    expect(readPlace("moreau")).toEqual({ organization: "moreau", instance: null });
    for (const host of [
      "moreau--",
      "--lyon",
      "moreau---lyon",
      "moreau--lyon--b",
      "moreau--ly-on",
      "crm--moreau--lyon",
      "crm-x-moreau--lyon",
      `moreau--${"a".repeat(21)}`,
    ])
      expect({ host, address: read(host) }).toEqual({ host, address: null });
  });

  it("keeps the console on its own domain, and leads a former address to the new one", () => {
    const domains = {
      domain: "forgeron.run",
      consoleDomain: "forgeron.sh",
      formerDomains: ["forgeron.sh"],
    };
    const read = (host: string) => addressOf(host, domains);
    expect(read("console.forgeron.sh")).toEqual({ kind: "console" });
    expect(read("edicia.forgeron.run")).toEqual({ kind: "org", org: "edicia" });
    expect(read("crm-edicia.forgeron.run")).toEqual({ kind: "app", app: "crm", org: "edicia" });
    expect(read("forgeron.run")).toEqual({ kind: "apex" });
    expect(read("edicia.forgeron.sh")).toEqual({
      kind: "moved",
      org: "edicia",
      hostname: "edicia.forgeron.run",
    });
    expect(read("crm-edicia.forgeron.sh")).toEqual({
      kind: "moved",
      org: "edicia",
      hostname: "crm-edicia.forgeron.run",
    });
    // Nothing under the Organizations' domain passes for the console.
    expect(read("console.forgeron.run")).toBeNull();
    expect(read("forgeron.sh")).toBeNull();
  });

  it("writes the addresses it reads", () => {
    expect(orgOrigin("edicia", "forgeron.sh")).toBe("https://edicia.forgeron.sh");
    expect(appOrigin("crm", "edicia", "forgeron.sh")).toBe("https://crm-edicia.forgeron.sh");
  });
});
