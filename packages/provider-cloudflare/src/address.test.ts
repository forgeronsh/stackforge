import { describe, expect, it } from "vitest";

import { addressOf, appOrigin, orgOrigin } from "./address.ts";

describe("addresses", () => {
  it("reads the console, an Organization and an app, one label under the domain", () => {
    expect(addressOf("console.forgeron.sh", "forgeron.sh")).toEqual({ kind: "console" });
    expect(addressOf("edicia.forgeron.sh", "forgeron.sh")).toEqual({ kind: "org", org: "edicia" });
    expect(addressOf("crm-edicia.forgeron.sh", "forgeron.sh")).toEqual({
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
      expect({ host, address: addressOf(host, "forgeron.sh") }).toEqual({ host, address: null });
  });

  it("writes the addresses it reads", () => {
    expect(orgOrigin("edicia", "forgeron.sh")).toBe("https://edicia.forgeron.sh");
    expect(appOrigin("crm", "edicia", "forgeron.sh")).toBe("https://crm-edicia.forgeron.sh");
  });
});
