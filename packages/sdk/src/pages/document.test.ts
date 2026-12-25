// Several people on the same document, each with the real page side, on a real app (testApp).
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { action, app, document, table, z } from "../index.ts";
import { FIELD, richTextOf, wordsOf } from "../runtime/document-text.ts";
import { isStackforgeError } from "../errors.ts";
import { testApp, type TestApp } from "../testing.ts";
import { ApiError } from "./client.ts";
import { DocumentConnection } from "./document.ts";
import type { RealtimeFrame } from "./realtime.ts";

const wiki = app({ id: "moreau.wiki", name: "Wiki", modules: ["pages"] } as never);
const pages = table("pages", { row: z.object({ id: z.string(), only: z.string().nullable() }) });
const body = document(
  { name: "pages.body", description: "The text.", access: "read", write: "write", table: "pages" },
  {
    open: async ({ id }, ctx) => {
      const { only } = await ctx["pages"].get(id);
      return only === null || only === ctx.person.id ? "write" : false;
    },
  },
);
const keepFor = action(
  {
    name: "pages.keepFor",
    description: "Shares it with one person.",
    access: "write",
    input: z.object({ id: z.string(), only: z.string() }),
  },
  async ({ id, only }, ctx) => {
    await ctx["pages"].patch(id, { only });
    await body.recheck(ctx, id);
  },
);

const DELAYS = { together: 5, alone: 5, cursor: 2, refresh: 100_000, retry: 10 };
const opened: { close(): void }[] = [];
afterEach(() => {
  for (const page of opened.splice(0)) page.close();
});

async function mount(): Promise<TestApp> {
  const t = testApp({ app: wiki, definitions: [{ pages, body, keepFor }] });
  await t.seed(pages as never, { id: "p1", only: null } as never);
  return t;
}

/** A page of this person, whose network can be cut. */
function pageOf(t: TestApp, id: string, levels = ["read", "write"]) {
  const as = t.as({ id, levels });
  const network = { up: true, calls: [] as string[], lost: 0, refuses: false };
  const connection = new DocumentConnection(
    "pages.body",
    "p1",
    {
      call: async (input) => {
        network.calls.push(String(input["do"]));
        if (!network.up) throw new TypeError("Failed to fetch");
        if (network.refuses && input["do"] === "edit")
          throw new ApiError("FORBIDDEN", "Not declared.", 403);
        try {
          const answer = await as.run(body, input as never);
          if (network.lost > 0 && input["do"] === "edit") {
            network.lost -= 1;
            throw new TypeError("The answer was lost");
          }
          return answer;
        } catch (error) {
          if (isStackforgeError(error)) throw new ApiError(error.code, error.message, error.status);
          throw error;
        }
      },
      subscribe: ({ channel, key = "" }, listener) => {
        let stopped = false;
        let stop = () => {
          stopped = true;
        };
        const where = { ch: channel, key };
        void as.join(channel, { key }).then(
          (page) => {
            if (stopped) return page.close();
            sockets.set(connection, page);
            let read = 0;
            let members: unknown = page.members;
            listener({ t: "joined", ...where, members: [...page.members] });
            const timer = setInterval(() => {
              const lost = !network.up;
              for (const message of page.messages.slice(read))
                if (!lost) listener({ t: "message", ...where, ...message } as RealtimeFrame);
              read = page.messages.length;
              if (page.members === members || lost) return;
              members = page.members;
              listener({ t: "presence", ...where, members: [...page.members] });
            }, 1);
            stop = () => {
              clearInterval(timer);
              page.close();
            };
          },
          () => listener({ t: "error", ...where, code: "forbidden", message: "" }),
        );
        return () => stop();
      },
      send: (_, event, data) => {
        void sockets.get(connection)?.send(event, data);
      },
    },
    undefined,
    DELAYS,
  );
  opened.push(connection);
  return { connection, network, doc: connection.doc };
}
const sockets = new Map<unknown, Awaited<ReturnType<TestApp["join"]>>>();

const write = (doc: Y.Doc, text: string) => {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(FIELD).push([p]);
};
const words = (doc: Y.Doc) => wordsOf(richTextOf(doc)).split("\n").filter(Boolean).toSorted();
const until = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 5 });
const ready = (...all: ReturnType<typeof pageOf>[]) =>
  until(() => {
    for (const { connection } of all) {
      expect(connection.state.status).toBe("saved");
      expect(connection.state.people).toHaveLength(all.length);
    }
  });

describe("a document open in several pages", () => {
  it("shows each one what the others write, and says when it is saved", async () => {
    const t = await mount();
    const [ada, bob, eve] = ["ada", "bob", "eve"].map((id) => pageOf(t, id)) as [
      ReturnType<typeof pageOf>,
      ReturnType<typeof pageOf>,
      ReturnType<typeof pageOf>,
    ];
    await ready(ada, bob, eve);
    for (let i = 0; i < 20; i += 1) {
      write(ada.doc, `ada ${i}`);
      write(bob.doc, `bob ${i}`);
      write(eve.doc, `eve ${i}`);
      if (i % 5 === 0) await new Promise((done) => setTimeout(done, 8));
    }
    expect(ada.connection.state.status).toBe("saving");
    expect(ada.connection.unsaved).toBe(true);
    await until(() => {
      for (const { doc, connection } of [ada, bob, eve]) {
        expect(words(doc)).toHaveLength(60);
        expect(connection.state.status).toBe("saved");
      }
    });
    expect(richTextOf(ada.doc)).toEqual(richTextOf(bob.doc));
    expect(richTextOf(ada.doc)).toEqual(richTextOf(eve.doc));
    // Several changes go in one sending.
    expect(ada.network.calls.filter((c) => c === "edit").length).toBeLessThan(20);
  });

  it("lets a person write without a network, and puts everyone together after", async () => {
    const t = await mount();
    const [ada, bob] = [pageOf(t, "ada"), pageOf(t, "bob")];
    await ready(ada, bob);
    ada.network.up = false;
    write(ada.doc, "in the train");
    write(bob.doc, "at the office");
    await until(() => expect(ada.connection.state.status).toBe("offline"));
    write(ada.doc, "still in the train");
    expect(words(ada.doc)).toEqual(["in the train", "still in the train"]);
    ada.network.up = true;
    await until(() => {
      expect(words(ada.doc)).toEqual(["at the office", "in the train", "still in the train"]);
      expect(words(bob.doc)).toEqual(words(ada.doc));
      expect(ada.connection.state).toMatchObject({ status: "saved", error: undefined });
    });
  });

  it("sends again a change whose answer was lost, which counts once", async () => {
    const t = await mount();
    const ada = pageOf(t, "ada");
    await ready(ada);
    ada.network.lost = 1;
    write(ada.doc, "once");
    await until(() => expect(ada.network.calls.filter((c) => c === "edit")).toHaveLength(2));
    await ready(ada);
    const bob = pageOf(t, "bob");
    await until(() => expect(words(bob.doc)).toEqual(["once"]));
  });

  it("carries a text too long for a message", async () => {
    const t = await mount();
    const [ada, bob] = [pageOf(t, "ada"), pageOf(t, "bob")];
    await ready(ada, bob);
    write(ada.doc, "x".repeat(100_000));
    await until(() => expect(words(bob.doc)[0]).toHaveLength(100_000));
  });

  it("shows where the others are, under the name the host gives them", async () => {
    const t = await mount();
    const [ada, bob] = [pageOf(t, "ada"), pageOf(t, "bob")];
    await ready(ada, bob);
    ada.connection.awareness.setLocalState({ user: { name: "The boss" }, cursor: { at: 3 } });
    const seen = () => bob.connection.awareness.getStates().get(ada.doc.clientID);
    await until(() => expect(seen()).toMatchObject({ cursor: { at: 3 }, user: { id: "ada" } }));
    expect(seen()?.["user"].name).not.toBe("The boss");
    expect(seen()?.["user"].color).toMatch(/^#[0-9a-f]{6}$/);
    // Someone who comes later sees it too.
    const eve = pageOf(t, "eve");
    await until(() =>
      expect(eve.connection.awareness.getStates().has(ada.doc.clientID)).toBe(true),
    );
    ada.connection.close();
    await until(() => expect(seen()).toBeUndefined());
  });

  it("sends what waits when the page closes", async () => {
    const t = await mount();
    const ada = pageOf(t, "ada");
    await ready(ada);
    write(ada.doc, "last words");
    ada.connection.close();
    const bob = pageOf(t, "bob");
    await ready(bob);
    await bob.connection.read();
    expect(words(bob.doc)).toEqual(["last words"]);
  });

  it("closes for someone it is no longer shared with, and goes on for the others", async () => {
    const t = await mount();
    const [ada, bob] = [pageOf(t, "ada"), pageOf(t, "bob")];
    await ready(ada, bob);
    await t.run(keepFor, { id: "p1", only: "ada" });
    await until(() => expect(bob.connection.state.status).toBe("closed"));
    await until(() => expect(ada.connection.state.people.map((p) => p.id)).toEqual(["ada"]));
    write(ada.doc, "secret");
    await ready(ada);
    expect(words(bob.doc)).toEqual([]);
  });

  it("sends nothing of a person who may only read", async () => {
    const t = await mount();
    const rea = pageOf(t, "rea", ["read"]);
    await ready(rea);
    expect(rea.connection.state.write).toBe(false);
    write(rea.doc, "mine only");
    await new Promise((done) => setTimeout(done, 30));
    expect(rea.network.calls).not.toContain("edit");
    expect(rea.connection.unsaved).toBe(false);
  });

  it("asks less and less often when the app keeps refusing what it said it takes", async () => {
    const t = await mount();
    const ada = pageOf(t, "ada");
    await ready(ada);
    ada.network.refuses = true;
    write(ada.doc, "kept");
    await until(() => expect(ada.connection.state.status).toBe("refused"));
    await new Promise((done) => setTimeout(done, 200));
    expect(ada.network.calls.filter((c) => c === "edit").length).toBeLessThan(8);
    ada.network.refuses = false;
    await ready(ada);
    expect(ada.connection.unsaved).toBe(false);
  });

  it("does not take a change from another page for one of the app", async () => {
    const t = await mount();
    const ada = pageOf(t, "ada");
    await ready(ada);
    const eve = await t.as({ id: "eve", levels: ["read"] }).join("pages-body", { key: "0.p1" });
    const forged = new Y.Doc();
    write(forged, "forged");
    const update = Buffer.from(Y.encodeStateAsUpdate(forged)).toString("base64");
    await eve.send("edit", { update });
    await eve.send("cursor", { update: "AAAA!" });
    await new Promise((done) => setTimeout(done, 30));
    expect(words(ada.doc)).toEqual([]);
  });
});
