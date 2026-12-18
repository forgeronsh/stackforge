/**
 * Forgeron Cloud on this computer, for the end-to-end test of `stackforge deploy`
 * (crates/sf-cli/tests/deploy_cloud.rs): it starts the cloud, makes the developer's account with
 * a software passkey, prints `{"url": ...}`, then answers one command per line of stdin, as a
 * person at a browser would:
 *
 *   approve <code>            approves the device code `stackforge login` shows
 *   bundle <version> <path>   writes the notes bundle at <version> (the builder of the tests
 *                             builds a project into its `bundle.sfb`)
 *   get <url>                 the status of a page of the cloud, as a browser asks it
 *
 * Each answer is one JSON line. The cloud stops when stdin closes.
 */
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { create } from "./authenticator.ts";
import { deployCloud, notesBundle } from "./deploy.ts";

const ACCOUNT = "https://console.forgeron.test";
const [handle = "lea", org = "moreau"] = process.argv.slice(2);
const worker = await deployCloud(org);

const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });
const page = (path: string, body: unknown) =>
  at(`${ACCOUNT}${path}`, {
    method: "POST",
    headers: { origin: ACCOUNT, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const options = (await (
  await page("/passkey/create/options", { handle, name: handle })
).json()) as {
  challenge: string;
  rpId: string;
};
const made = await create("ES256", {
  origin: ACCOUNT,
  rpId: options.rpId,
  challenge: options.challenge,
});
const created = await page("/passkey/create", { credential: made.response });
const cookie = (created.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
say({ url: worker.url });

for await (const line of createInterface({ input: process.stdin })) {
  const [command, ...args] = line.trim().split(/\s+/);
  if (command === "approve") {
    const answered = await at(`${ACCOUNT}/device/answer`, {
      method: "POST",
      cookie,
      headers: { origin: ACCOUNT, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: args[0] ?? "", answer: "approve" }).toString(),
    });
    say({ approved: (await answered.text()).includes("Device signed in") });
  } else if (command === "bundle") {
    writeFileSync(args[1] ?? "", await notesBundle(args[0] ?? "1.0.0"));
    say({ written: args[1] });
  } else if (command === "get") {
    const response = await at(args[0] ?? "", { headers: { accept: "text/html" } });
    say({ status: response.status, location: response.headers.get("location") });
  }
}
await worker.dispose();
