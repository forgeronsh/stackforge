/**
 * The company's directory (SCIM 2.0) at the front door of the cloud in workerd: the conversation
 * of `fixtures/scim`, which the server in Rust holds too, and what it changes for the members.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, entryOf } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

interface Step {
  name: string;
  method: string;
  path: string;
  body?: unknown;
  status: number;
  reply: unknown;
}

const { steps } = JSON.parse(
  readFileSync(new URL("../../../fixtures/scim/conversation.json", import.meta.url), "utf8"),
) as { steps: Step[] };

let worker: Workerd;
/** Each test has an Organization of its own. */
const organization = async (name: string) => {
  const org = async (method: string, ...args: unknown[]): Promise<any> => {
    const reply = await worker.fetch(`/__test/org?org=${name}`, {
      method: "POST",
      body: JSON.stringify({ method, args }),
    });
    return ((await reply.json()) as { result: unknown }).result;
  };
  await org("configureOrganization", { handle: name, root: trustRoot(name) });
  const ask = (token: string, method: string, path: string, body?: unknown) =>
    worker.fetch("/", {
      method,
      headers: {
        "x-test-url": `https://${name}.forgeron.test/scim/v2${path}`,
        authorization: `Bearer ${token}`,
        "content-type": "application/scim+json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const newToken = async (): Promise<string> =>
    (await org("changeCompany", { do: "directory", on: true }, "acct_owner")).directory_token;
  return { org, ask, newToken };
};

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf([]) }),
      SF_DOMAIN: "forgeron.test",
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

it("answers a directory as the server in Rust does", async () => {
  const { org, ask, newToken } = await organization("acme");
  const ids = new Map<string, string>();
  ids.set("$ada", await org("addPerson", { name: "Ada", email: "ada@example.org" }));
  await org("addToTeam", ids.get("$ada"), "admin");
  await org("putTeam", "sales", "Sales");
  await org("addToTeam", ids.get("$ada"), "sales");
  await org("invite", "tom@example.org", ["sales"], null);
  const token = await newToken();
  const known = (text: string) =>
    [...ids].reduce((all, [name, id]) => all.replaceAll(name, id), text);
  const named = (text: string) =>
    [...ids].reduce((all, [name, id]) => all.replaceAll(id, name), text);
  for (const { name, method, path, body, status, reply } of steps) {
    const given = body === undefined ? undefined : JSON.parse(known(JSON.stringify(body)));
    const answer = await ask(token, method, known(path.replaceAll("%24", "$")), given);
    const said = await answer.text();
    const wanted = (reply as { id?: string } | null)?.id ?? "";
    if (answer.status === 201 && wanted.startsWith("$"))
      ids.set(wanted, (JSON.parse(said) as { id: string }).id);
    const read =
      said === ""
        ? null
        : JSON.parse(named(said).replaceAll("https://acme.forgeron.test", "https://acme.example"));
    // Ids made in the same millisecond come in any order.
    read?.members?.sort((a: { value: string }, b: { value: string }) =>
      a.value < b.value ? -1 : 1,
    );
    expect({ name, status: answer.status, reply: read }).toEqual({ name, status, reply });
  }
  // The invitation that waited is taken up, with its teams.
  expect(await org("waitingInvitations")).toEqual([]);
  expect((await org("person", ids.get("$tom"))).teams).toContain("sales");
}, 60_000);

it("only listens to its own token, and a new one replaces it at its first use", async () => {
  const { org, ask, newToken } = await organization("borel");
  const status = async (token: string) => (await ask(token, "GET", "/Users")).status;
  expect(await status("sfd_guess")).toBe(401);
  const first = await newToken();
  expect(await status(first)).toBe(200);
  const second = await newToken();
  expect(await status(first)).toBe(200);
  expect(await status(second)).toBe(200);
  expect(await status(first)).toBe(401);
  const { directory, directory_address } = await org("companySignIn");
  expect(directory_address).toBe("https://borel.forgeron.test/scim/v2");
  expect(directory).toMatchObject({ people: 0, teams: 0 });
  await org("changeCompany", { do: "directory", on: false }, "acct_owner");
  expect(await status(second)).toBe(401);
  expect((await org("companySignIn")).directory).toBeNull();
});

it("ends the sessions of someone it turns off, and gives a removed team's access to nobody", async () => {
  const { org, ask, newToken } = await organization("carel");
  const token = await newToken();
  const lea = { userName: "lea@example.org", displayName: "Léa" };
  const { id } = (await (await ask(token, "POST", "/Users", lea)).json()) as { id: string };
  const opened = await org("startSession", id, "email_code");
  const whoIs = () => org("whoIs", opened.token, "carel.forgeron.test");
  expect(await whoIs()).toMatchObject({ email: "lea@example.org" });
  const off = { Operations: [{ op: "Replace", path: "active", value: "False" }] };
  expect((await ask(token, "PATCH", `/Users/${id}`, off)).status).toBe(200);
  expect(await whoIs()).toBeNull();

  await ask(token, "POST", "/Groups", { displayName: "Sales", members: [{ value: id }] });
  await org("installApp", "local.hello", {});
  await org("setGrant", "local.hello", "team:sales", { kind: "all" });
  expect((await ask(token, "DELETE", "/Groups/sales")).status).toBe(204);
  await ask(token, "POST", "/Groups", { displayName: "Sales" });
  expect((await org("appAccess", "local.hello")).grants).not.toHaveProperty("team:sales");
});

it("refuses what is not JSON", async () => {
  const { newToken } = await organization("doriot");
  const reply = await worker.fetch("/", {
    method: "POST",
    headers: {
      "x-test-url": "https://doriot.forgeron.test/scim/v2/Users",
      authorization: `Bearer ${await newToken()}`,
    },
    body: "{",
  });
  expect(reply.status).toBe(400);
  expect(await reply.json()).toMatchObject({ scimType: "invalidSyntax" });
});
