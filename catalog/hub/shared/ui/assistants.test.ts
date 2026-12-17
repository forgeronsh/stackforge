import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Assistants } from "./assistants.tsx";

describe("the hub's home", () => {
  it("gives the Organization's MCP address and the command for Claude Code", () => {
    const html = renderToString(
      createElement(Assistants, {
        mcp: { url: "https://mcp.acme.example/mcp", name: "acme" },
      }),
    );
    expect(html).toContain("https://mcp.acme.example/mcp");
    expect(html).toContain("claude mcp add --transport http acme https://mcp.acme.example/mcp");
  });
});
