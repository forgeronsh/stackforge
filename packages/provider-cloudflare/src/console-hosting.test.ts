import { describe, expect, it } from "vitest";
import {
  HostingPage,
  bytesOf,
  eventsOf,
  relative,
  stampOf,
  storedOf,
  type AppFactsView,
  type HostingData,
  type HostingFactsView,
  type HostingOrg,
  type HostingTab,
} from "./console-hosting.tsx";
import { doc } from "./console-ui.tsx";

const now = Date.parse("2026-12-20T12:00:00Z");
const created = Date.parse("2026-12-18T09:00:00Z") / 1000;

const org: HostingOrg = {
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
  members: [{ disabled: false }, { disabled: false }, { disabled: true }],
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

const empty: HostingOrg = { ...org, apps: [], members: [{ disabled: false }] };
const noFacts: HostingFactsView = { server: 4096, apps: [], backups: [], history: [] };

const render = (o: HostingOrg, data: HostingData, tab: HostingTab = "overview") =>
  doc(HostingPage({ org: o, data, tab, now }));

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

describe("hosting formats", () => {
  it("says sizes, times and spans plainly", () => {
    expect(bytesOf(0)).toBe("0 B");
    expect(bytesOf(212_000)).toBe("207 KB");
    expect(bytesOf(6_800_000)).toBe("6.5 MB");
    expect(bytesOf(null)).toBe("—");
    expect(stampOf("2026-12-20T12:31:00Z")).toBe("Dec 20, 12:31");
    expect(relative(now + 13 * 3600_000, now)).toBe("in 13 h");
    expect(relative(now - 9 * 3600_000, now)).toBe("9 h ago");
  });
  it("counts what is stored, by kind", () => {
    expect(storedOf(facts)).toMatchObject({
      databases: 8_412_000,
      files: 3_000_000,
      backups: 2_600_000,
    });
  });
  it("orders the events newest first, and tells an install from an update", () => {
    const titles = eventsOf(org, facts).map((e) => e.title);
    expect(titles[0]).toBe("Tasks updated to 0.1.5");
    expect(titles[1]).toBe("Tasks 0.1.1 installed");
    expect(titles.at(-1)).toBe("Organization created in Europe");
    expect(titles).toContain("Hub 0.3.2 installed");
    expect(titles.filter((t) => t === "Nightly backup")).toHaveLength(2);
  });
});

describe("hosting overview", () => {
  const html = render(org, { facts });
  it("frames the map by the region, with its guarantee, and the other regions as Soon", () => {
    expect(html).toContain("Hosting");
    expect(html).toContain("Europe");
    expect(html).toContain("Servers and data stay in the European Union.");
    expect(html).toContain("Kept inside it: stored and run there.");
    expect(html).toContain("USA");
    expect(html).toContain("Asia");
    expect(html).toContain("Soon");
  });
  it("draws Addresses, Organization server and Backups, with the server naming its apps", () => {
    for (const column of ["Addresses", "Organization server", "Backups"])
      expect(html).toContain(column);
    expect(html).toContain("Hub, Administration, Tasks");
    expect(html).toContain("2 members");
    expect(html).toContain("acme.forgeron.sh");
    // Hub and Administration open on the Organization's own address.
    expect(html).toContain(">/admin<");
    expect(html).toContain("Your own domain");
  });
  it("has no box per app: the apps are in their own tab", () => {
    expect(html).not.toContain("fc-click");
    expect(html).not.toContain("/hosting/apps/tasks");
  });
  it("shows sizes without a ceiling, a facts row and the recent events", () => {
    expect(html).toContain("No limit yet");
    expect(html).toContain("Resources");
    expect(html).toContain("Recent events");
    expect(html).toContain("Tasks updated to 0.1.5");
    expect(html).toContain("Preview, no limit yet");
    expect(html).toContain("3 installed, all live");
    expect(html).toContain("2.5 MB");
  });
  it("shows no figure that nothing counts", () => {
    for (const word of ["Requests", "Median", "CPU time", "p95"]) expect(html).not.toContain(word);
  });
  it("never names the platform underneath", () => {
    for (const tab of ["overview", "apps", "domains", "backups"] as const)
      expect(render(org, { facts }, tab)).not.toMatch(/cloudflare/i);
  });
  it("renders for an Organization with no app and no backup", () => {
    const html = render(empty, { facts: noFacts });
    expect(html).toContain("None yet");
    expect(html).toContain("Organization created in Europe");
    expect(html).toContain("0 B");
  });
  it("links its tabs to their own paths and lights the one it is", () => {
    expect(html).toContain('href="/orgs/acme/hosting"');
    expect(html).toContain('href="/orgs/acme/hosting/apps"');
    expect(html).toContain('href="/orgs/acme/hosting/domains"');
    expect(html).toContain('href="/orgs/acme/hosting/backups"');
    expect(html).toMatch(
      /<a class="fg-tab" href="\/orgs\/acme\/hosting" aria-current="page">Overview/,
    );
  });
});

describe("hosting apps, domains and backups", () => {
  it("lists the apps with version, state, sizes and a link to each detail", () => {
    const html = render(org, { facts }, "apps");
    expect(html).toContain('href="/orgs/acme/hosting/apps/tasks"');
    expect(html).toContain("0.1.5");
    expect(html).toContain("Live");
    expect(html).toContain("6.5 MB");
    expect(html).toContain("System");
    expect(html).toContain("Dec 20, 10:33");
  });
  it("says there is no app", () => {
    expect(render(empty, { facts: noFacts }, "apps")).toContain("No app yet");
  });
  it("shows the organization address, each app's address and the own domain as Soon", () => {
    const html = render(org, { facts }, "domains");
    expect(html).toContain("https://acme.forgeron.sh");
    expect(html).toContain("tasks-acme.forgeron.sh");
    expect(html).toContain("Certificate covered by forgeron.sh");
    expect(html).toContain("Your own domain");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Add domain/);
  });
  it("lists the backups with size and what they hold, and Restore waits as Soon", () => {
    const html = render(org, { facts }, "backups");
    expect(html).toContain("Dec 20, 03:14");
    expect(html).toContain("2.5 MB");
    expect(html).toContain("3 apps · 4 files");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Restore/);
    expect(html).toContain("Soon");
    expect(html).toContain("what changed");
    expect(html).toContain("30 days");
    expect(html).toContain("Full export");
  });
  it("says when the first backup comes, with no backup yet", () => {
    const html = render(empty, { facts: noFacts }, "backups");
    expect(html).toContain("No backup yet");
    expect(html).toContain("between 01:00 and 04:00 UTC");
    expect(html).not.toMatch(/<button[^>]*>Restore/);
  });
});

describe("hosting app detail", () => {
  const data = (item?: string, app: AppFactsView | null = tasks): HostingData => ({
    facts,
    app: { slug: app?.slug ?? "tasks", facts: app },
    ...(item === undefined ? {} : { item }),
  });
  it("draws the header and the three columns from the installed manifest", () => {
    const html = render(org, data());
    expect(html).toContain("Tasks");
    expect(html).toContain("0.1.5");
    expect(html).toContain("tasks-acme.forgeron.sh");
    for (const column of ["Entry points", "The app", "Resources"]) expect(html).toContain(column);
    for (const box of [
      "Pages",
      "Actions",
      "AI views",
      "Scheduled jobs",
      "Database",
      "Realtime",
      "Permissions",
    ])
      expect(html).toContain(box);
    expect(html).toContain("web, ai, cli");
    expect(html).toContain('href="/orgs/acme/logs"');
    expect(html).toContain("Open in Logs");
  });
  it("makes each box a link to ?item= and lights the one that is open", () => {
    const closed = render(org, data());
    expect(closed).toContain('href="/orgs/acme/hosting/apps/tasks?item=jobs#pick"');
    expect(closed).not.toContain('fc-on" href="/orgs/acme/hosting/apps/tasks?item=jobs');
    const open = render(org, data("jobs"));
    expect(open).toMatch(
      /fc-click fc-on" href="\/orgs\/acme\/hosting\/apps\/tasks\?item=jobs#pick"/,
    );
    expect(open).toContain("5 * * * * · Europe/Paris");
    // Opening a box does not light another.
    expect(open.match(/fc-on/g)?.length).toBeGreaterThanOrEqual(1);
    expect(open).not.toMatch(/fc-click fc-on" href="[^"]*item=actions/);
    const perms = render(org, data("perms"));
    expect(perms).toContain("mcp.expose");
    expect(perms).toContain("Let an assistant file issues.");
  });
  it("names what the app does not use, and gives the versions with the roll back as Soon", () => {
    const html = render(org, data());
    expect(html).toMatch(/Not used:<\/b> [^<]*Files/);
    expect(html).toContain("Cache");
    expect(html).toContain("Queue");
    expect(html).toContain("Current");
    expect(html).toContain("Roll back");
    expect(html).toContain("0.1.1");
    expect(html).toContain("Soon");
  });
  it("shows no figure of the last 24 hours, only the way to Logs", () => {
    const html = render(org, data());
    expect(html).toContain("Last 24 hours");
    expect(html).toContain("are not counted yet");
    for (const word of ["Median", "p95", "ms<"]) expect(html).not.toContain(word);
  });
  it("opens Hub and Administration on the Organization's own address", () => {
    const hub: AppFactsView = { ...bare, app: "forgeron.hub", slug: "hub", paths: ["/"] };
    const admin: AppFactsView = {
      ...bare,
      app: "forgeron.admin",
      slug: "admin",
      paths: ["/admin"],
    };
    const page = (a: AppFactsView) => render(org, { facts, app: { slug: a.slug, facts: a } });
    expect(page(hub)).toContain('href="https://acme.forgeron.sh/"');
    expect(page(admin)).toContain('href="https://acme.forgeron.sh/admin"');
    expect(page(admin)).toContain("acme.forgeron.sh/admin");
  });
  it("draws an app with nothing: no outline is said, not guessed", () => {
    const withNotes: HostingOrg = { ...org, apps: [...org.apps, notes] };
    const html = render(withNotes, { facts, app: { slug: "notes", facts: bare } });
    expect(html).toContain("Notes");
    expect(html).toContain("received before they were recorded");
    expect(html).toContain("Not used:");
    expect(html).toContain("Database");
    expect(html).not.toContain("Actions");
  });
  it("says so for an app the Organization does not have", () => {
    const html = render(org, { facts, app: { slug: "ghost", facts: null } });
    expect(html).toContain("No such app");
  });
});
