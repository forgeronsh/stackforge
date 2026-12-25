/**
 * Forgeron Cloud on this computer, for the end-to-end test of `stackforge deploy`
 * (crates/sf-cli/tests/deploy_cloud.rs): it starts the cloud, makes the developer's account with
 * a software passkey, prints `{"url": ...}`, then answers one command per line of stdin, as a
 * person at a browser would:
 *
 *   approve <code>            approves the device code `stackforge login` shows
 *   revoke <digest>           Forgeron revokes a bundle
 *   get <url>                 the status of a page of the cloud, as a browser asks it
 *
 * Builds are real (test/builder.ts): `STACKFORGE_BIN` is the `stackforge` the builder runs.
 *
 * Each answer is one JSON line. The cloud stops when stdin closes.
 */
import { createInterface } from "node:readline";

import { create } from "./authenticator.ts";
import { localBuilders } from "./builder.ts";
import { deployCloud } from "./deploy.ts";

const ACCOUNT = "https://console.forgeron.test";
const OPERATOR = "operator-token-of-the-tests-0123456789abcdef";
const [handle = "lea", org = "moreau"] = process.argv.slice(2);
const stackforge = process.env.STACKFORGE_BIN;
if (stackforge === undefined) throw new Error("Set STACKFORGE_BIN, the CLI the builder runs.");
const builders = await localBuilders(stackforge);
const worker = await deployCloud(
  org,
  { SF_OPERATOR_TOKEN: OPERATOR, SF_DOMAIN: "forgeron.test", SF_DOMAINS_ZONE: "zone" },
  builders.address,
);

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
  } else if (command === "revoke") {
    const answered = await at(`${ACCOUNT}/v1/operator/revocations/add`, {
      method: "POST",
      headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "bundle", subject: args[0], reason: "malware" }),
    });
    say(await answered.json());
  } else if (command === "get") {
    const response = await at(args[0] ?? "", { headers: { accept: "text/html" } });
    say({ status: response.status, location: response.headers.get("location") });
  }
}
await worker.dispose();
builders.dispose();
process.exit(0);
