import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LauncherPanel, ShellBar, hueOf, initials, loadLauncher, type Launcher } from "./shell.ts";

const launcher: Launcher = {
  organization: { name: "Acme" },
  person: { id: "per_1", name: "Ada Lovelace", email: "ada@acme.test", teams: [] },
  current: "notes",
  hub: "https://hub.acme.example/",
  account: "https://hub.acme.example/account",
  signOut: "/_sf/sign-out",
  apps: [
    { id: "notes", name: "Notes", summary: "Write notes.", url: "https://notes.acme.example/" },
    {
      id: "tasks",
      name: "Tasks",
      summary: null,
      url: "https://tasks.acme.example/",
      icon: "/_sf/icons/tasks",
    },
  ],
};

describe("the launcher", () => {
  it("lists the apps of the person, marks the current one and leads back to the hub", () => {
    const html = renderToString(createElement(LauncherPanel, { launcher }));
    expect(html).toContain('href="https://notes.acme.example/"');
    expect(html).toContain('href="https://tasks.acme.example/"');
    expect(html).toMatch(/aria-current="page"[^>]*>.*Notes/);
    expect(html).toContain("Back to the hub");
    expect(html).toContain('src="/_sf/icons/tasks"');
  });

  it("says so when no app is open, and has no way back on the hub itself", () => {
    const html = renderToString(
      createElement(LauncherPanel, { launcher: { ...launcher, current: "hub", apps: [] } }),
    );
    expect(html).toContain("No app is open to you yet.");
    expect(html).not.toContain("Back to the hub");
  });

  it("shows the organization, the app and the person in the bar", () => {
    const html = renderToString(createElement(ShellBar, { launcher }));
    expect(html).toContain("Acme");
    expect(html).toContain("Notes");
    expect(html).toContain(">AL<");
  });
});

describe("loadLauncher", () => {
  it("reads the front's data, and gives null where there is none", async () => {
    const ok = (async () => Response.json(launcher)) as unknown as typeof fetch;
    expect(await loadLauncher(ok)).toEqual(launcher);
    const missing = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    expect(await loadLauncher(missing)).toBeNull();
    const html = (async () => new Response("<!doctype html>")) as unknown as typeof fetch;
    expect(await loadLauncher(html)).toBeNull();
    const down = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await loadLauncher(down)).toBeNull();
  });
});

describe("marks", () => {
  it("takes initials and a stable hue", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("notes")).toBe("N");
    expect(initials("  ")).toBe("?");
    expect(hueOf("notes")).toBe(hueOf("notes"));
    expect(hueOf("notes")).not.toBe(hueOf("tasks"));
  });
});
