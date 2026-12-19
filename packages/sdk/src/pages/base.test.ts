import { describe, expect, it } from "vitest";

import { withBase, withoutBase } from "./base.ts";

describe("the path an app lives under", () => {
  it("adds it to the app's paths, and only to them", () => {
    expect(withBase("/members", "/admin")).toBe("/admin/members");
    expect(withBase("/", "/admin")).toBe("/admin/");
    expect(withBase("/api/x?y=1", "/admin")).toBe("/admin/api/x?y=1");
    expect(withBase("https://crm-acme.forgeron.sh/", "/admin")).toBe(
      "https://crm-acme.forgeron.sh/",
    );
    expect(withBase("//evil.test/", "/admin")).toBe("//evil.test/");
    expect(withBase("/members", "")).toBe("/members");
  });

  it("takes it off the address bar's path", () => {
    expect(withoutBase("/admin/members", "/admin")).toBe("/members");
    expect(withoutBase("/admin", "/admin")).toBe("/");
    expect(withoutBase("/admin/", "/admin")).toBe("/");
    expect(withoutBase("/administration", "/admin")).toBe("/administration");
    expect(withoutBase("/members", "")).toBe("/members");
  });
});
