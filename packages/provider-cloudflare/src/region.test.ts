import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { regionStub } from "./jurisdiction.ts";
import { Flag, REGIONS, REGION_IDS, RegionPicker, parseRegion } from "./region.tsx";

describe("regions", () => {
  it("opens Europe only, kept by the EU jurisdiction", () => {
    expect(REGION_IDS.filter((id) => REGIONS[id].available)).toEqual(["eu"]);
    expect(REGIONS.eu.jurisdiction).toBe("eu");
    expect(REGIONS.us.jurisdiction).toBeUndefined();
    expect(REGIONS.asia.jurisdiction).toBeUndefined();
  });

  it("reads a region, and nothing else", () => {
    expect(parseRegion("eu")).toBe("eu");
    expect(parseRegion("mars")).toBeNull();
    expect(parseRegion(undefined)).toBeNull();
  });

  it("draws a pixel flag and a picker on one line", () => {
    for (const id of REGION_IDS)
      expect(renderToStaticMarkup(createElement(Flag, { region: id }))).toContain("crispEdges");
    const picker = renderToStaticMarkup(createElement(RegionPicker, {}));
    expect(picker.match(/type="radio"/g)).toHaveLength(3);
    expect(picker).not.toMatch(/value="us"[^>]*checked/);
  });

  it("places an object by jurisdiction in Europe and by hint elsewhere", () => {
    const seen: unknown[] = [];
    const ns = {
      jurisdiction: () => ({ idFromName: (n: string) => `eu:${n}`, get: (id: string) => id }),
      idFromName: (n: string) => n,
      get: (id: string, options?: unknown) => {
        seen.push(options);
        return id;
      },
    };
    expect(regionStub(ns as never, "acme", "eu")).toBe("eu:acme");
    expect(regionStub(ns as never, "acme", "asia")).toBe("acme");
    expect(regionStub(ns as never, "acme", "us")).toBe("acme");
    expect(seen).toEqual([{ locationHint: "apac" }, { locationHint: "enam" }]);
  });
});
