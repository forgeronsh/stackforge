import { describe, expect, it } from "vitest";
import { here as consoleHere, metricsOf } from "../test/console.ts";
import {
  bytesOf,
  eventsOf,
  relative,
  stampOf,
  storedOf,
  type AppFactsView,
  type HostingFactsView,
} from "./console-facts.ts";
import { hostedAppPage, hostingPage, type HostingTab } from "./console-hosting.tsx";
import type { OrganizationView } from "./console-model.ts";
import type { DomainView } from "./own-domains.ts";

const now = Date.parse("2026-12-20T12:00:00Z");
const created = Date.parse("2026-12-18T09:00:00Z") / 1000;

const org: Partial<OrganizationView> = {
  handle: "acme",
  name: "Acme",
  region: "eu",
  signIn: "https://acme.forgeron.sh",
  created,
  apps: [
    {
      app: "forgeron.hub",
      slug: "hub",
      url: "https://hub-acme.forgeron.sh/",
      version: "0.3.2",
      live: true,
      pending: false,
    },
    {
      app: "forgeron.admin",
      slug: "admin",
      url: "https://admin-acme.forgeron.sh/",
      version: "0.3.2",
      live: true,
      pending: false,
    },
    {
      app: "acme.tasks",
      slug: "tasks",
      url: "https://tasks-acme.forgeron.sh/",
      version: "0.1.5",
      live: true,
      pending: false,
    },
  ],
};

const facts: HostingFactsView = {
  server: 262_144,
  apps: [
    { app: "forgeron.hub", slug: "hub", database: 212_000, files: 0, paths: ["/"] },
    { app: "forgeron.admin", slug: "admin", database: 1_400_000, files: 0, paths: ["/admin"] },
    { app: "acme.tasks", slug: "tasks", database: 6_800_000, files: 3_000_000, paths: [] },
  ],
  backups: [
    {
      key: "acme/2026-12-20T03-14-00-000Z.sfb",
      at: Date.parse("2026-12-20T03:14:00Z"),
      bytes: 2_600_000,
      apps: ["forgeron.hub", "forgeron.admin", "acme.tasks"],
      files: 4,
    },
    {
      key: "acme/2026-12-19T03-14-00-000Z.sfb",
      at: Date.parse("2026-12-19T03:14:00Z"),
      bytes: null,
      apps: null,
      files: null,
    },
  ],
  history: [
    {
      app: "acme.tasks",
      at: "2026-12-20T10:33:00Z",
      action: "live",
      version: "0.1.5",
      first: false,
    },
    {
      app: "acme.tasks",
      at: "2026-12-20T09:00:00Z",
      action: "live",
      version: "0.1.1",
      first: true,
    },
    {
      app: "forgeron.hub",
      at: "2026-12-19T09:01:00Z",
      action: "live",
      version: "0.3.2",
      first: true,
    },
  ],
};

const noFacts: HostingFactsView = { server: 4096, apps: [], backups: [], history: [] };
const day = [
  metricsOf("acme.tasks", "tasks", { runs: 1200, errors: 3, p50: 41, p95: 230 }),
  { app: "forgeron.hub", slug: "hub", metrics: null },
];

const render = (over: Partial<OrganizationView>, data = facts, tab: HostingTab = "overview") =>
  hostingPage(consoleHere(over, now), tab, { facts: data, day }).html;

const tasks: AppFactsView = {
  app: "acme.tasks",
  slug: "tasks",
  paths: [],
  live: {
    version: "0.1.5",
    name: "Tasks",
    receivedAt: "2026-12-20T10:33:00Z",
    liveSince: "2026-12-20T10:33:05Z",
    sealedBy: ["forgeron-release"],
    trust: "official",
    permissions: {
      "jobs.background": { level: "standard", why: "Roll the cycles over." },
      "mcp.expose": { level: "sensitive", why: "Let an assistant file issues." },
    },
    bridges: { provides: ["issues.create"], consumes: [] },
    resources: [
      { kind: "database", name: "main" },
      { kind: "realtime", name: "issues" },
      { kind: "job", name: "roll" },
    ],
    crons: [{ name: "roll", cron: "5 * * * *", timezone: "Europe/Paris" }],
    realtime: [{ name: "issues", presence: true }],
    files: null,
    profiles: ["Viewer", "Member", "Admin"],
    outline: {
      interfaces: { web: true, api: true, mcp: true, cli: true },
      pages: [{ name: "home", title: "Issues", path: "/", access: "read" }],
      actions: [
        {
          name: "issues.list",
          effect: "read",
          confirm: false,
          access: "read",
          interfaces: ["web", "mcp"],
        },
        {
          name: "issues.remove",
          effect: "write",
          confirm: true,
          access: "delete",
          interfaces: ["web", "cli"],
        },
      ],
      views: [{ name: "card", kind: "card", title: "Issue card" }],
      handlers: [],
      emits: [],
      schedules: [],
      secrets: [],
      personSecrets: [],
    },
  },
  pending: null,
  versions: [
    { version: "0.1.5", at: "2026-12-20T10:33:05Z", live: true },
    { version: "0.1.1", at: "2026-12-20T09:00:00Z", live: false },
  ],
  sizes: { database: 6_000_000, host: 800_000, files: 0 },
};

const bare: AppFactsView = {
  app: "acme.notes",
  slug: "notes",
  paths: [],
  live: {
    version: "1.0.0",
    name: "Notes",
    receivedAt: "2026-12-20T10:00:00Z",
    liveSince: null,
    sealedBy: [],
    trust: null,
    permissions: {},
    bridges: { provides: [], consumes: [] },
    resources: [],
    crons: [],
    realtime: [],
    files: null,
    profiles: [],
    outline: null,
  },
  pending: null,
  versions: [{ version: "1.0.0", at: "2026-12-20T10:00:00Z", live: true }],
  sizes: null,
};

const notes = {
  app: "acme.notes",
  slug: "notes",
  url: "https://notes-acme.forgeron.sh/",
  version: "1.0.0",
  live: true,
  pending: false,
};

describe("the figures of the console", () => {
  it("says sizes, times and spans plainly", () => {
    expect(bytesOf(0)).toBe("0 B");
    expect(bytesOf(212_000)).toBe("207 KB");
    expect(bytesOf(6_800_000)).toBe("6.5 MB");
    expect(bytesOf(null)).toBe("Not measured");
    expect(stampOf("2026-12-20T12:31:00Z")).toBe("Dec 20, 12:31");
    expect(relative(now + 13 * 3600_000, now)).toBe("in 13 h");
    expect(relative(now - 9 * 3600_000, now)).toBe("9 h ago");
  });
  it("counts what is stored, by kind", () => {
    expect(storedOf(facts)).toMatchObject({
      databases: 8_412_000,
      files: 3_000_000,
      server: facts.server,
    });
  });
  it("orders the events newest first, and tells an install from an update", () => {
    const titles = eventsOf(consoleHere(org, now).org, facts).map((e) => e.title);
    expect(titles[0]).toBe("Tasks 0.1.5 is live");
    expect(titles[1]).toBe("Tasks 0.1.1 is installed");
    expect(titles.at(-1)).toBe("Organization created");
    expect(titles).toContain("Hub 0.3.2 is installed");
    expect(titles.filter((t) => t.startsWith("Backup"))).toHaveLength(2);
  });
});

describe("the Hosting pages", () => {
  it("draws what leads to the server, what it runs, and its backups", () => {
    const html = render(org);
    for (const column of ["Addresses", "Organization server", "Backups"])
      expect(html).toContain(`<h3>${column}</h3>`);
    expect(html).toContain("<b>Europe</b>");
    expect(html).toContain("1,200");
    expect(html).toContain("Median, Tasks");
    expect(html).toContain("41 ms");
    expect(html).toContain("Databases by app");
  });
  it("links its views to their own paths and lights the one it is", () => {
    const html = render(org, facts, "domains");
    for (const path of ["", "/apps", "/domains", "/backups"])
      expect(html).toContain(`href="/orgs/acme/hosting${path}"`);
    expect(html).toContain(
      '<a href="/orgs/acme/hosting/domains" class="fg-pill fg-on" aria-current="page">Domains</a>',
    );
  });
  it("lists the apps, and says it when a host did not answer", () => {
    const html = render(org, facts, "apps");
    expect(html).toContain('href="/orgs/acme/hosting/apps/tasks"');
    expect(html).toContain("6.5 MB");
    expect(html).toContain("Unknown");
  });
  it("gives each app its address: Hub and Administration open on the Organization's", () => {
    const html = render(org, facts, "domains");
    expect(html).toContain("tasks-acme.forgeron.sh");
    expect(html).toContain(">acme.forgeron.sh/admin<");
  });
  it("lists the backups with what they hold; one that was not measured says so", () => {
    const html = render(org, facts, "backups");
    expect(html).toContain("Dec 20, 03:14");
    expect(html).toContain("2.5 MB");
    expect(html).toContain("3 apps");
    expect(html).toContain("Not measured");
    expect(html).toContain("30 days");
  });
  it("offers nothing that does not exist, and never names the platform underneath", () => {
    for (const tab of ["overview", "apps", "domains", "backups"] as const) {
      const html = render(org, facts, tab);
      expect(html).not.toMatch(/cloudflare/i);
      expect(html).not.toMatch(/>Soon<|>Restore<|Add domain/);
    }
  });
  it("draws a new Organization, before its first backup", () => {
    expect(render({ ...org, apps: [] }, noFacts)).toContain("None yet");
    expect(render({ ...org, apps: [] }, noFacts, "backups")).toContain(
      "The first backup runs tonight",
    );
  });
});

describe("the Organization's own domains", () => {
  const line = { type: "CNAME", name: "help.acme.com", value: "k2x9.domains.forgeron.sh" } as const;
  const domain = (over: Partial<DomainView>): DomainView => ({
    host: "help.acme.com",
    app: "acme.tasks",
    state: "waiting",
    reason: "help.acme.com has no CNAME line in the DNS yet.",
    main: true,
    checkedAt: "2026-12-20T11:55:00Z",
    dns: [line],
    ...over,
  });
  const draw = (domains: DomainView[], takesDomains = true, error?: string) =>
    hostingPage(
      consoleHere(org, now),
      "domains",
      { facts, day, domains, takesDomains },
      error === undefined ? undefined : { error },
    );
  it("are not offered where the platform takes none", () => {
    expect(draw([], false).html).not.toContain("Your own domains");
  });
  it("connect to an app with an address of its own, not to Hub or Administration", () => {
    const { html } = draw([]);
    expect(html).toContain('action="/orgs/acme/domains/add"');
    const options = /<select[^>]*name="app".*?<\/select>/s.exec(html)?.[0] ?? "";
    expect(options).toContain("acme.tasks");
    expect(options).not.toMatch(/forgeron\.(hub|admin)/);
  });
  it("show the record to add while one is missing, and why", () => {
    const { html } = draw([domain({})]);
    expect(html).toContain("Waiting for its DNS record");
    for (const value of ["CNAME", line.name, line.value, "has no CNAME line"])
      expect(html).toContain(value);
    expect(html).toContain('action="/orgs/acme/domains/check"');
    expect(html).toContain("5 min ago");
  });
  it("show no record once live, and let another one become the main address", () => {
    const live = { state: "live", reason: null } as const;
    const { html } = draw([domain(live), domain({ ...live, host: "ask.acme.com", main: false })]);
    expect(html).not.toContain(line.value);
    expect(html.match(/domains\/primary/g)).toHaveLength(1);
    expect(html).toContain("Connected");
  });
  it("say why one was refused", () => {
    const { html, status } = draw([], true, "acme.com is a whole domain.");
    expect(status).toBe(400);
    expect(html).toContain("acme.com is a whole domain.");
  });
});

describe("an app that was paused, removed or put back", () => {
  it("is said paused, in the list of the apps", () => {
    const apps = (org.apps ?? []).map((a) =>
      a.app === "acme.tasks" ? { ...a, paused: { by: "forgeron" as const, message: null } } : a,
    );
    expect(render({ ...org, apps }, facts, "apps")).toContain("Paused");
  });
  it("is told in the events, with no version", () => {
    const at = "2026-12-20T11:00:00Z";
    const history = ["removed", "put-back", "erased"].map((action) => ({
      app: "acme.tasks",
      at,
      action,
      version: "",
      first: false,
    }));
    const titles = eventsOf(consoleHere(org, now).org, { ...facts, history }).map((e) => e.title);
    expect(titles.slice(0, 3)).toEqual([
      "Tasks was removed",
      "Tasks was put back",
      "Tasks was erased",
    ]);
  });
});

describe("how one app is hosted", () => {
  const quotas = [
    { name: "jobs", limit: 5000, ceiling: 20_000, used: 212, window_seconds: 86_400 },
  ] as const;
  const detail = (app: AppFactsView | null, item: string | null = null, slug = "tasks") =>
    hostedAppPage(consoleHere({ ...org, apps: [...(org.apps ?? []), notes] }, now), slug, {
      facts: app,
      day: day[0],
      quotas: [...quotas],
      item,
    });
  it("draws its ways in, the app and what it uses, from the version that runs", () => {
    const { html } = detail(tasks);
    for (const column of ["Ways in", "App", "What it uses"])
      expect(html).toContain(`<h3>${column}</h3>`);
    for (const box of [
      "Pages",
      "Actions",
      "AI views",
      "Scheduled jobs",
      "Database",
      "Realtime",
      "Permissions",
    ])
      expect(html).toContain(`<b>${box}</b>`);
    expect(html).toContain("212 of 5,000");
    expect(html).toContain("230 ms");
    expect(html).toContain('href="/orgs/acme/logs?app=tasks"');
  });
  it("opens the box its address names, and only that one", () => {
    const { html } = detail(tasks, "jobs");
    expect(html).toContain(
      'href="/orgs/acme/hosting/apps/tasks?item=jobs#open" aria-current="true"',
    );
    expect(html).toContain("5 * * * *");
    expect(html).toContain("Europe/Paris");
    expect(html).not.toContain("Let an assistant file issues.");
    expect(detail(tasks, "perms").html).toContain("Let an assistant file issues.");
  });
  it("draws an app that declares nothing without guessing", () => {
    const { html } = detail(bare, null, "notes");
    expect(html).toContain("Notes");
    expect(html).not.toContain("<b>Database</b>");
    expect(html).not.toContain("<b>Actions</b>");
  });
  it("is not found for an app the Organization does not have", () => {
    const page = detail(null, null, "ghost");
    expect(page.status).toBe(404);
    expect(page.html).toContain("No such app");
  });
});
