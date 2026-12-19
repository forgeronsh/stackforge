import { describe, expect, it } from "vitest";

import { Button, Row, Section, Stack, Text, go, parseScreen, run, type Block } from "./index.ts";
import { renderScreenHtml } from "./preview.ts";

describe("components", () => {
  it("builds blocks and drops false, null and undefined children", () => {
    const tree = Stack({
      gap: "sm",
      children: [Text({ value: "Hi" }), false, null, undefined, [Row({ title: "A" })]],
    });
    expect(tree.children.map((b) => b.type)).toEqual(["text", "row"]);
  });

  it("writes the three actions", () => {
    expect(run("tasks.close", { id: "t1" }, { confirm: "Close it?" })).toEqual({
      run: "tasks.close",
      input: { id: "t1" },
      confirm: "Close it?",
    });
    expect(go("tasks.detail", { id: "t1" })).toEqual({ go: "tasks.detail", params: { id: "t1" } });
  });
});

describe("blocks/1", () => {
  const body = (blocks: Block[]) => ({ format: "blocks/1", title: "Inbox", blocks });

  it("accepts a screen of nested blocks", () => {
    const screen = parseScreen(
      body([
        Section({
          title: "Today",
          children: [Row({ title: "Fix login", onPress: go("tasks.detail", { id: "t1" }) })],
        }),
        Button({ label: "New", onPress: run("tasks.create") }),
      ]),
    );
    expect(screen.blocks).toHaveLength(2);
  });

  it("names the path of the first mistake", () => {
    expect(() => parseScreen(body([{ type: "row" } as never]))).toThrow(/blocks\.0/);
    expect(() => parseScreen({ ...body([]), format: "blocks/2" })).toThrow(/format/);
  });

  it("refuses an unknown field, an unknown block and a plain http link", () => {
    expect(() => parseScreen(body([{ type: "text", value: "x", color: "red" } as never]))).toThrow(
      /blocks\.0/,
    );
    expect(() => parseScreen(body([{ type: "webview" } as never]))).toThrow(/blocks\.0/);
    expect(() =>
      parseScreen(body([Button({ label: "Go", onPress: { open: "http://example.com" } })])),
    ).toThrow(/blocks\.0/);
  });

  it("refuses an action name that is not module.verb", () => {
    expect(() => parseScreen(body([Button({ label: "x", onPress: { run: "close" } })]))).toThrow(
      /blocks\.0/,
    );
  });
});

describe("preview", () => {
  it("renders the page and escapes every text", () => {
    const html = renderScreenHtml(
      parseScreen({
        format: "blocks/1",
        title: "<b>Inbox</b>",
        blocks: [Text({ value: '"><script>alert(1)</script>' })],
      }),
    );
    expect(html).toContain("&lt;b&gt;Inbox&lt;/b&gt;");
    expect(html).not.toContain("<script>");
  });
});
