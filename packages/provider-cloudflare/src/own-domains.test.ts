/**
 * The domains of an Organization's own: the proof by the DNS, the certificate, what is watched
 * and forgotten (on a SQLite and a clock of the test); then in workerd, from the control plane
 * to the app a person signs in to at that domain.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { deployCloud } from "../test/deploy.ts";
import {
  OwnDomains,
  cloudflareHostnames,
  domainName,
  publicDns,
  type HostnameStatus,
  type ServedDomain,
} from "./own-domains.ts";
import type { Workerd } from "./testing.ts";

const PLATFORM = {
  domain: "forgeron.test",
  consoleDomain: "forgeron-sh.test",
  formerDomains: ["old.test"],
};
const HOST = "support.moreau.test";
const DAY = 24 * 60 * 60 * 1000;

describe("the name of a domain", () => {
  it("is a name under a domain of the Organization's", () => {
    expect(domainName(" Support.Moreau.fr. ", PLATFORM)).toEqual({
      ok: true,
      host: "support.moreau.fr",
    });
    expect(domainName("équipe.moreau.fr", PLATFORM)).toEqual({
      ok: true,
      host: "xn--quipe-9ra.moreau.fr",
    });
    for (const wrong of [
      "",
      "localhost",
      "moreau.fr",
      "10.0.0.1",
      "a.b.c:8080",
      "https://support.moreau.fr",
      "support.moreau.fr/x",
      "me@support.moreau.fr",
      "*.moreau.fr",
      "crm-other.forgeron.test",
      "a.b.forgeron-sh.test",
      "x.old.test",
    ])
      expect({ wrong, ok: domainName(wrong, PLATFORM).ok }).toEqual({ wrong, ok: false });
  });
});

describe("the domains of the instances", () => {
  let clock = 0;
  let dns: Record<string, string[] | Error> = {};
  let certificate: Partial<HostnameStatus> = {};
  let removed: string[] = [];
  let served: Record<string, ServedDomain[]> = {};
  let domains: OwnDomains;

  beforeEach(() => {
    const db = new DatabaseSync(":memory:");
    const sql = {
      exec: (text: string, ...bound: SQLInputValue[]) => {
        const rows = db.prepare(text).all(...bound);
        return { toArray: () => rows };
      },
    } as unknown as SqlStorage;
    clock = Date.parse("2026-12-25T00:00:00Z");
    dns = {};
    certificate = { routed: true, certificate: "active" };
    removed = [];
    served = {};
    OwnDomains.create(sql);
    domains = new OwnDomains(sql, {
      platform: PLATFORM,
      now: () => clock,
      dns: async (name, type) => {
        const found = dns[`${name} ${type}`] ?? [];
        if (found instanceof Error) throw found;
        return found;
      },
      hostnames: {
        ensure: async (host) => ({
          id: `ch_${host}`,
          routed: false,
          certificate: "pending",
          errors: [],
          ...certificate,
        }),
        remove: async (id) => void removed.push(id),
      },
      serve: async (address, list) => {
        served[address] = list;
      },
    });
  });
  afterEach(() => vi.restoreAllMocks());

  /** What the DNS of `host` must say for the instance at `address`. */
  const target = (address: string, host = HOST) =>
    domains.list(address).find((d) => d.host === host)?.dns[0]?.value ?? "";
  const point = (address: string, host = HOST) => {
    dns[`${host} CNAME`] = [target(address, host)];
  };
  /** The alarm as it rings, until `until`. */
  const watchUntil = async (until: number) => {
    let rings = 0;
    for (let next = domains.next(); next !== null && next <= until; next = domains.next()) {
      clock = Math.max(clock + 1, next);
      await domains.watch();
      rings += 1;
    }
    clock = until;
    return rings;
  };

  it("goes live with its DNS line, and is the app's address from then on", async () => {
    expect(domains.add("moreau", "lea.notes", HOST)).toEqual({ ok: true, host: HOST, added: true });
    expect(target("moreau")).toMatch(/^[a-z2-9]{12}\.domains\.forgeron\.test$/);
    const waiting = await domains.check("moreau", HOST);
    expect(waiting).toMatchObject({ state: "waiting", main: true });
    expect(waiting?.reason).toContain("has no CNAME line");
    expect(served.moreau).toEqual([]);
    expect(domains.at(HOST)).toBeNull();

    // It is looked at again by itself once the line is there.
    point("moreau");
    certificate = { routed: true, certificate: "pending" };
    clock = domains.next() ?? 0;
    await domains.watch();
    expect(domains.list("moreau")[0]).toMatchObject({ state: "checking" });
    expect(served.moreau).toEqual([{ host: HOST, app: "lea.notes", main: false }]);
    certificate = { routed: true, certificate: "active" };
    expect(await domains.check("moreau", HOST)).toMatchObject({ state: "live", reason: null });
    expect(served.moreau).toEqual([{ host: HOST, app: "lea.notes", main: true }]);
    expect(domains.at(HOST)).toBe("moreau");
    // A renewal of its certificate changes nothing for people.
    certificate = { routed: true, certificate: "pending" };
    expect(await domains.check("moreau", HOST)).toMatchObject({ state: "live" });
  });

  it("says what is in the way", async () => {
    domains.add("moreau", "lea.notes", HOST);
    dns[`${HOST} CNAME`] = ["old-tool.example.com"];
    expect((await domains.check("moreau", HOST))?.reason).toContain("gives old-tool.example.com");
    dns = { [`${HOST} A`]: ["192.0.2.1"] };
    expect((await domains.check("moreau", HOST))?.reason).toContain(`_forgeron.${HOST} TXT`);
    // Behind the Organization's own Cloudflare, no CNAME is seen: the TXT line is the proof.
    dns[`_forgeron.${HOST} TXT`] = [target("moreau")];
    certificate = { errors: ["CAA records block issuance. Please remove all CAA records."] };
    const blocked = await domains.check("moreau", HOST);
    expect(blocked).toMatchObject({ state: "checking" });
    expect(blocked?.reason).toContain("CAA");
    expect(domains.add("moreau", "lea.crm", HOST)).toMatchObject({ ok: false });
  });

  it("belongs to who holds the DNS, not to who asked first", async () => {
    domains.add("squatter", "eve.notes", HOST);
    await domains.check("squatter", HOST);
    domains.add("moreau", "lea.notes", HOST);
    point("moreau");
    expect(await domains.check("moreau", HOST)).toMatchObject({ state: "live" });
    expect(await domains.check("squatter", HOST)).toMatchObject({ state: "waiting" });
    expect(domains.at(HOST)).toBe("moreau");
    // The line changes hands, and the domain with it: the certificate stays.
    point("squatter");
    expect(await domains.check("squatter", HOST)).toMatchObject({ state: "live" });
    expect(domains.at(HOST)).toBe("squatter");
    expect(served.moreau).toEqual([]);
    expect(domains.list("moreau")[0]).toMatchObject({ state: "waiting" });
    expect(removed).toEqual([]);
    // Still proved for the one it serves: another does not take it.
    dns[`_forgeron.${HOST} TXT`] = [target("moreau")];
    expect((await domains.check("moreau", HOST))?.reason).toContain("in another Organization");
  });

  it("goes back to the first address when its line is gone, and is forgotten after 30 days", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    domains.add("moreau", "lea.notes", HOST);
    point("moreau");
    await domains.check("moreau", HOST);
    // A DNS that does not answer says nothing.
    const line = dns[`${HOST} CNAME`] ?? [];
    dns[`${HOST} CNAME`] = new Error("SERVFAIL");
    await domains.check("moreau", HOST);
    expect(served.moreau).toMatchObject([{ main: true }]);
    dns = {};
    await watchUntil(clock + 2 * DAY);
    expect(domains.list("moreau")[0]).toMatchObject({ state: "broken" });
    expect(served.moreau).toEqual([{ host: HOST, app: "lea.notes", main: false }]);
    dns[`${HOST} CNAME`] = line;
    await watchUntil(clock + 2 * DAY);
    expect(domains.list("moreau")[0]).toMatchObject({ state: "live" });
    dns = {};
    await watchUntil(clock + 29 * DAY);
    expect(domains.list("moreau")).toHaveLength(1);
    const rings = await watchUntil(clock + 4 * DAY);
    expect(rings).toBeLessThan(10);
    expect(domains.list("moreau")).toEqual([]);
    expect(removed).toEqual([`ch_${HOST}`]);
    expect(domains.next()).toBeNull();
  });

  it("has one main domain for each app, and leaves nothing behind", async () => {
    const other = "aide.moreau.test";
    for (const host of [HOST, other]) {
      domains.add("moreau", "lea.notes", host);
      point("moreau", host);
      await domains.check("moreau", host);
      clock += 1000;
    }
    const mains = () => served.moreau?.filter((d) => d.main).map((d) => d.host);
    expect(mains()).toEqual([HOST]);
    expect(await domains.primary("moreau", other)).toEqual({ app: "lea.notes" });
    expect(mains()).toEqual([other]);
    // The main one breaks: the one still live takes over.
    delete dns[`${other} CNAME`];
    await domains.check("moreau", other);
    expect(mains()).toEqual([HOST]);
    expect(await domains.remove("moreau", other)).toEqual({ app: "lea.notes" });
    expect(domains.list("moreau")).toMatchObject([{ host: HOST, main: true }]);
    const code = target("moreau");
    await domains.forget("moreau");
    expect(removed).toEqual([`ch_${other}`, `ch_${HOST}`]);
    // Another Organization of the same name does not get the names left in the DNS.
    domains.add("moreau", "eve.notes", HOST);
    expect(target("moreau")).not.toBe(code);
    expect(await domains.primary("moreau", "nothing.moreau.test")).toBeNull();
  });

  it("stops at ten domains", () => {
    for (let i = 0; i < 10; i += 1)
      expect(domains.add("moreau", "lea.notes", `a${i}.moreau.test`).ok).toBe(true);
    expect(domains.add("moreau", "lea.notes", HOST)).toMatchObject({ ok: false });
  });
});

describe("Cloudflare for SaaS", () => {
  const answers: unknown[] = [];
  const calls: [string, string, unknown][] = [];
  const hostnames = cloudflareHostnames("zone1", "token", async (url, init) => {
    const body = init?.body as string | undefined;
    calls.push([init?.method ?? "", String(url).split("zone1")[1] ?? "", body && JSON.parse(body)]);
    return Response.json(answers.shift());
  });
  const ssl = { method: "http", type: "dv", settings: { min_tls_version: "1.2" } };
  const answer = (...results: unknown[]) => {
    calls.length = 0;
    answers.push(...results.map((result) => ({ success: true, result })));
  };

  it("asks for a name once, and again when it stopped", async () => {
    answer([], { id: "1", status: "pending", ssl: { status: "initializing" } });
    expect(await hostnames.ensure(HOST)).toEqual({
      id: "1",
      routed: false,
      certificate: "pending",
      errors: [],
    });
    expect(calls).toEqual([
      ["GET", `/custom_hostnames?hostname=${HOST}`, undefined],
      ["POST", "/custom_hostnames", { hostname: HOST, ssl }],
    ]);
    answer([{ id: "1", status: "active", ssl: { status: "active" } }]);
    expect(await hostnames.ensure(HOST)).toMatchObject({ routed: true, certificate: "active" });
    expect(calls).toHaveLength(1);
    answer([{ id: "1", status: "moved", ssl: { status: "validation_timed_out" } }], {
      id: "1",
      status: "pending",
      ssl: { status: "pending_validation", validation_errors: [{ message: "no" }] },
    });
    expect(await hostnames.ensure(HOST)).toMatchObject({ certificate: "pending", errors: ["no"] });
    expect(calls[1]).toEqual(["PATCH", "/custom_hostnames/1", { ssl }]);
  });

  it("does not take a refusal for an answer", async () => {
    answers.push({ success: false, errors: [{ message: "Authentication error" }] });
    await expect(hostnames.ensure(HOST)).rejects.toThrow("Authentication error");
  });

  it("reads the public DNS", async () => {
    const reply = (body: unknown) =>
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(body));
    reply({ Status: 0, Answer: [{ type: 5, data: "x.domains.forgeron.test." }] });
    expect(await publicDns(HOST, "CNAME")).toEqual(["x.domains.forgeron.test"]);
    reply({ Status: 0, Answer: [{ type: 16, data: '"one" "two"' }] });
    expect(await publicDns(HOST, "TXT")).toEqual(["onetwo"]);
    // An A question also answers with the CNAME on the way.
    reply({
      Status: 0,
      Answer: [
        { type: 5, data: "x." },
        { type: 1, data: "192.0.2.1" },
      ],
    });
    expect(await publicDns(HOST, "A")).toEqual(["192.0.2.1"]);
    reply({ Status: 3 });
    expect(await publicDns(HOST, "A")).toEqual([]);
    reply({ Status: 2 });
    await expect(publicDns(HOST, "A")).rejects.toThrow("error 2");
    vi.restoreAllMocks();
  });
});

describe("an app at a domain of its Organization's", () => {
  const hello = join(root, "examples/hello");
  let worker: Workerd;

  const post = async (path: string, body: unknown) =>
    (await worker.fetch(path, { method: "POST", body: JSON.stringify(body) })).json();
  const control = (method: string, ...args: unknown[]) =>
    post("/__test/control", { method, args }) as Promise<Record<string, unknown>>;
  const org = async (method: string, ...args: unknown[]) =>
    ((await post("/__test/org?org=moreau", { method, args })) as { result: unknown }).result;
  const at = (url: string, init: { cookie?: string; accept?: string; method?: string } = {}) =>
    worker.fetch("/", {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: {
        "x-test-url": url,
        ...(init.accept === undefined ? {} : { accept: init.accept }),
        ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
      },
      ...(init.method === "POST" ? { body: JSON.stringify({ name: "Bob" }) } : {}),
    });
  const page = (url: string, cookie?: string) =>
    at(url, { accept: "text/html", ...(cookie === undefined ? {} : { cookie }) });

  beforeAll(async () => {
    const files = [
      join(hello, "app.ts"),
      ...readdirSync(join(hello, "modules"), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"))
        .map((f) => join(hello, "modules", f)),
    ];
    worker = await deployCloud("moreau", {
      APP: await bundle({ "sf-entry": entryOf(files) }),
      SF_DOMAIN: "forgeron.test",
      SF_DOMAINS_ZONE: "zone",
    });
    await control("create", {
      handle: "moreau",
      name: "Moreau",
      owner: "acc_lea",
      adminEmail: "lea@moreau.test",
    });
    await org("installApp", "local.hello", {});
    const migrations = readdirSync(join(hello, "migrations"))
      .sort()
      .map((f) => readFileSync(join(hello, "migrations", f), "utf8"));
    await post("/__test/open?host=moreau/local.hello", {
      recording: "host-api/1",
      name: "hello",
      description: "hello at a domain of its own",
      app: { id: "local.hello", version: "0.1.0" },
      resources: [{ kind: "database", name: "main", migrations }],
      grants: ["notifications.in-app", "network.fetch"],
      network: [HOST],
    });
  }, 60_000);

  afterAll(async () => {
    await worker?.dispose();
  });

  it("opens there, with the sign-in where it was", async () => {
    expect(await control("addDomain", "moreau", "gone", HOST, "@lea")).toMatchObject({ ok: false });
    const added = (await control("addDomain", "moreau", "hello", HOST, "@lea")) as {
      domain: { state: string; dns: { value: string }[] };
    };
    expect(added.domain).toMatchObject({ state: "waiting", app: "local.hello" });
    const lea = (await org("addPerson", { name: "Lea", email: "lea@moreau.test" })) as string;
    await org("addToTeam", lea, "admin");
    const { token } = (await org("startSession", lea, "passkey")) as { token: string };
    const first = "https://hello-moreau.forgeron.test";
    // Nothing changes for people before it is live.
    const before = await page(`${first}/greetings`);
    expect(before.headers.get("location")).toContain("https://moreau.forgeron.test/");

    await control("setDns", { [`${HOST} CNAME`]: [added.domain.dns[0]?.value] });
    expect(await control("checkDomain", "moreau", HOST)).toMatchObject({ state: "checking" });
    await control("setCertificate", HOST, { certificate: "active" });
    expect(await control("checkDomain", "moreau", HOST)).toMatchObject({ state: "live" });

    const moved = await page(`${first}/greetings?x=1`);
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`https://${HOST}/greetings?x=1`);
    const plain = await page(`http://${HOST}/greetings`);
    expect([plain.status, plain.headers.get("location")]).toEqual([
      308,
      `https://${HOST}/greetings`,
    ]);
    const asked = await page(`https://${HOST}/greetings?x=1`);
    const signIn = asked.headers.get("location") ?? "";
    expect(signIn).toMatch(/^https:\/\/moreau\.forgeron\.test\/\?app=hello/);
    // The form of the sign-in may land there.
    expect((await at(signIn)).headers.get("content-security-policy")).toContain(`https://${HOST};`);
    const coded = await at(signIn, { cookie: `__Host-sf_org=${token}` });
    const back = coded.headers.get("location") ?? "";
    expect(back.startsWith(`https://${HOST}/_sf/session?`)).toBe(true);
    const traded = await at(back);
    expect(traded.headers.get("location")).toBe("/greetings?x=1");
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const said = await at(`https://${HOST}/api/greetings.sayHello`, { method: "POST", cookie });
    expect(await said.json()).toMatchObject({ ok: true });
    // What calls the app at its first address is not sent elsewhere.
    expect((await at(`${first}/api/greetings.sayHello`, { method: "POST", cookie })).status).toBe(
      200,
    );
    // The bar and the app itself name it.
    const asking = {
      kind: "user",
      person: lea,
      session: "ses_01JF0000000000000000000ADA",
      access: ["read"],
      assurance: { method: "passkey", at: 0 },
    };
    const ticket = await post("/__test/app-host?host=moreau/local.hello", {
      method: "issueRequestTicket",
      args: [asking, "req_1"],
    });
    expect(ticket).toMatchObject({ result: { origin: `https://${HOST}` } });
    const launcher = await (await at(`https://${HOST}/_sf/launcher`, { cookie })).json();
    expect(launcher).toMatchObject({ current: "hello" });
    // Another app of the platform is called through a bridge, never at its domain.
    const outside = (url: string) =>
      post("/__test/app-host?host=moreau/local.hello", {
        method: "call",
        args: [
          {
            op: "http.fetch",
            resource: null,
            args: { method: "GET", url },
            ctx: { request_id: "req_2" },
          },
        ],
      });
    expect(JSON.stringify(await outside(`https://${HOST}/`))).toContain("belongs to this platform");
    const audit = (await post("/__test/app-host?host=moreau/local.hello", {
      method: "audit",
      args: [],
    })) as { result: { op: string; resource: string }[] };
    expect(audit.result).toContainEqual(
      expect.objectContaining({ op: "domains.add", resource: HOST }),
    );
    expect((await at("https://nobody.example.com/")).status).toBe(404);

    expect(await control("removeDomain", "moreau", HOST, "@lea")).toBe(true);
    expect(await control("domainAt", HOST)).toBeNull();
    expect((await page(`${first}/greetings`)).headers.get("location")).toContain(
      "https://moreau.forgeron.test/",
    );
  });
});
