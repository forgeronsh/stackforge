import { describe, expect, it } from "vitest";

import { eu, euStub } from "./jurisdiction.ts";

describe("eu", () => {
  it("restricts a namespace to the EU jurisdiction", () => {
    const seen: string[] = [];
    const scoped = {
      idFromName: (name: string) => `eu:${name}`,
      get: (id: string) => id,
    };
    const ns = {
      jurisdiction: (j: string) => {
        seen.push(j);
        return scoped;
      },
    };
    expect(euStub(ns as never, "acme")).toBe("eu:acme");
    expect(seen).toEqual(["eu"]);
  });

  it("keeps a namespace as it is where the runtime has no jurisdictions", () => {
    const ns = {
      jurisdiction: () => {
        throw new Error("Jurisdiction restrictions are not implemented in workerd.");
      },
    };
    expect(eu(ns as never)).toBe(ns);
    expect(eu({} as never)).toEqual({});
  });
});
