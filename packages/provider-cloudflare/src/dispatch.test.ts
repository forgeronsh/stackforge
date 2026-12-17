import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const hello = join(root, "examples/hello");

/** examples/hello, every definition then createWorker. */
function bundleHello(): Promise<string> {
  const files = [
    join(hello, "app.ts"),
    ...readdirSync(join(hello, "modules"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"))
      .map((f) => join(hello, "modules", f)),
  ];
  return bundle({ "sf-entry": entryOf(files) });
}

let worker: Workerd;
let size = 0;

beforeAll(async () => {
  const app = await bundleHello();
  size = app.length;
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: { SF_APP_HOST: "AppHostObject", SF_DATABASE: "DatabaseObject" },
    text: { APP: app },
    loaders: ["LOADER"],
  });
  const migrations = readdirSync(join(hello, "migrations"))
    .sort()
    .map((f) => readFileSync(join(hello, "migrations", f), "utf8"));
  const opened = await worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "hello",
      description: "examples/hello on the cloud hosts",
      now: "2027-01-10T10:00:00Z",
      app: { id: "local.hello", version: "0.1.0" },
      resources: [{ kind: "database", name: "main", migrations }],
    }),
  });
  if (opened.status !== 200) throw new Error(`open: ${opened.status} ${await opened.text()}`);
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

describe("examples/hello on Forgeron Cloud's hosts, in workerd", () => {
  it("answers an action and a query as it does on the Local Runtime", async () => {
    const said = await worker.fetch("/api/greetings.sayHello", {
      method: "POST",
      body: JSON.stringify({ name: "Ada" }),
      headers: { "x-stackforge-actor": JSON.stringify({ kind: "user", id: "eve", levels: [] }) },
    });
    const body = (await said.json()) as { ok: boolean; result: { name: string; message: string } };
    expect(body).toMatchObject({ ok: true, result: { name: "Ada", message: "Hello, Ada!" } });

    const listed = await worker.fetch(
      `/api/greetings.list?input=${encodeURIComponent(JSON.stringify({}))}`,
    );
    const list = (await listed.json()) as { ok: boolean; result: unknown[] };
    expect(list.ok).toBe(true);
    expect(list.result).toHaveLength(1);
    // The first request loaded the app; later ones reuse the isolate.
    console.log(
      `hello bundle ${(size / 1024).toFixed(0)} KiB, first request ${said.headers.get("x-sf-ms")} ms, second ${listed.headers.get("x-sf-ms")} ms`,
    );
  });
});
