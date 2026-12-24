import { describe, expect, it } from "vitest";

import { refusedAddress } from "./http.ts";

describe("refusedAddress", () => {
  it("refuses every domain of the platform, declared or not", () => {
    const targets = ["*.forgeron.run", "console.forgeron.sh", "forgeron.sh", "api.example.com"];
    const options = { development: false, ownDomains: ["forgeron.run", "Forgeron.sh", ""] };
    const why = (url: string) => refusedAddress(new URL(url), targets, options);
    for (const url of [
      "https://crm-edicia.forgeron.run/",
      "https://console.forgeron.sh/v1/apps",
      "https://forgeron.sh/",
    ])
      expect(why(url)).toContain("belongs to this platform");
    expect(why("https://api.example.com/")).toBeNull();
  });
});
