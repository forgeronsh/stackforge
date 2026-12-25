import { pbkdf2Sync } from "node:crypto";

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { page, z } from "../index.ts";
import { ApiError, Pages, action, query, useParams, type PageProps } from "./index.ts";

const Home = () => createElement("h1", null, "Home");
const Note = (props: PageProps<{ id: number }>) =>
  createElement("p", null, `note ${props.params.id + 1}`);
const Nested = () => createElement("span", null, `file ${useParams<{ "*": string }>()["*"]}`);

const home = page({ name: "home", path: "/", title: "Home", access: "read" }, Home);
const note = page(
  {
    name: "notes.open",
    path: "/notes/:id",
    title: "Note",
    access: "read",
    params: z.object({ id: z.coerce.number().int() }),
  },
  Note,
);
const files = page({ name: "files", path: "/files/*", title: "Files", access: "read" }, Nested);
const pages = [home, note, files];

const render = (location: string) => renderToString(createElement(Pages, { pages, location }));

describe("Pages", () => {
  it("draws the page of the path, with its params read by its schema", () => {
    expect(render("/")).toContain("Home");
    expect(render("/notes/41")).toContain("note 42");
    expect(render("/files/a/b")).toContain("file a/b");
  });

  it("draws the not found page for an unknown path or params its schema refuses", () => {
    expect(render("/nowhere")).toContain("Nothing at /nowhere.");
    expect(render("/notes/abc")).toContain("Page not found");
  });
});

describe("query and action", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("call the app's API and return the result", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return Response.json({ ok: true, result: { said: true } });
    });
    expect(await query("greetings.list", { limit: 2 })).toEqual({ said: true });
    expect(await action("greetings.sayHello", { name: "Ada" })).toEqual({ said: true });
    expect(calls[0]?.[0]).toBe(`/api/greetings.list?input=${encodeURIComponent('{"limit":2}')}`);
    expect(calls[1]?.[0]).toBe("/api/greetings.sayHello");
    expect(calls[1]?.[1]?.method).toBe("POST");
    expect(calls[1]?.[1]?.body).toBe('{"name":"Ada"}');
  });

  it("give the proof of work the public address asks for, and send the action again", async () => {
    const target = pbkdf2Sync("37", "salt", 5000, 32, "sha256").toString("hex");
    const challenge = `9999999999.50.salt.${target}.mac`;
    const proofs: Array<string | null> = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const proof = new Headers(init?.headers).get("x-stackforge-proof");
      proofs.push(proof);
      return proof === null
        ? Response.json(
            { ok: false, error: { code: "PROOF_REQUIRED", message: "Work.", challenge } },
            { status: 428 },
          )
        : Response.json({ ok: true, result: "sent" });
    });
    expect(await action("site.send", {})).toBe("sent");
    expect(proofs).toEqual([null, `${challenge}.37`]);
  });

  it("give the secret of the link that led to the page", async () => {
    const secret = "s".repeat(43);
    vi.resetModules();
    vi.stubGlobal("location", { hash: `#link=${secret}` });
    const links: Array<string | null> = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      links.push(new Headers(init?.headers).get("x-stackforge-link"));
      return Response.json({ ok: true, result: null });
    });
    const page = await import("./client.ts");
    await page.query("quotes.read");
    await page.action("quotes.accept");
    await query("quotes.read");
    expect(links).toEqual([secret, secret, null]);
  });

  it("turn an error reply into an ApiError with its code", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, error: { code: "FORBIDDEN", message: "No." } }, { status: 403 }),
    );
    const error = await action("greetings.sayHello").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "FORBIDDEN", message: "No.", status: 403 });
  });
});
