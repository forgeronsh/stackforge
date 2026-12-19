import { describe, expect, it } from "vitest";

import {
  CARD_URI,
  OPEN_TOOL,
  PANEL_URI,
  SHOW_TOOL,
  VIEW_TOOLS,
  loaderHtml,
  parseViewIndex,
  shownResult,
  viewsInstructions,
} from "./views.ts";

const entry = {
  name: "issue-card",
  kind: "card" as const,
  title: "Issue",
  description: "One issue.",
  access: "read",
};

describe("views of the Organization's address", () => {
  it("names one loader per kind, on the tool the assistant picks", () => {
    expect(SHOW_TOOL._meta.ui.resourceUri).toBe(CARD_URI);
    expect(OPEN_TOOL._meta.ui.resourceUri).toBe(PANEL_URI);
    expect(SHOW_TOOL._meta["ui/resourceUri"]).toBe(CARD_URI);
  });

  it("keeps the two tools of the view itself away from the assistant", () => {
    const hidden = VIEW_TOOLS.filter((t) => t._meta.ui.visibility?.join() === "app").map(
      (t) => t.name,
    );
    expect(hidden).toEqual(["forgeron_view_source", "forgeron_call"]);
  });

  it("reads an index and drops what is not a view", () => {
    const text = JSON.stringify({
      format: "stackforge.views/1",
      views: [entry, { name: "x" }, "no"],
    });
    expect(parseViewIndex(text)).toEqual([entry]);
    expect(parseViewIndex("not json")).toEqual([]);
    expect(parseViewIndex('{"format":"other","views":[]}')).toEqual([]);
  });

  it("says each view in the instructions, and nothing without views", () => {
    expect(viewsInstructions([])).toBe("");
    const text = viewsInstructions([{ app: "tasks", name: "Tasks", views: [entry] }]);
    expect(text).toContain("tasks / issue-card (card): Issue. One issue.");
  });

  it("answers a show with what the loader needs", () => {
    expect(shownResult("card", "tasks", entry, { key: "OPS-1" }).structuredContent).toEqual({
      app: "tasks",
      view: "issue-card",
      params: { key: "OPS-1" },
    });
  });

  it("gives a loader that is a script the host can run", () => {
    const html = loaderHtml("panel");
    expect(html).toContain("forgeron_view_source");
    const open = html.indexOf("<script>") + "<script>".length;
    const script = html.slice(open, html.lastIndexOf("</script>"));
    expect(() => new Function(script)).not.toThrow();
  });
});
