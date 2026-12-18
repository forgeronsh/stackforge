/**
 * The console of `console.<domain>`, once signed in: the kit's workspace frame (WorkspaceShell,
 * drawn here as HTML with the kit's classes), the Organizations in the sidebar, the person at its
 * foot. An Organization's page has its addresses, its apps and their state, its members and the
 * invitations waiting. Same policy as the sign-in: no script, forms only.
 */
import { CONSOLE_CSS } from "./console-css.ts";
import { escape, type Rendered } from "./sign-in-page.ts";

/** The signed-in account, as the console shows it. */
export interface ConsoleAccount {
  handle: string;
  name: string;
  email: string | null;
  devices: { id: string; name: string; used: number }[];
}

export interface ConsoleOrganization {
  handle: string;
  name: string;
}

/** One Organization's page, as account.ts reads it from its control plane and Org Host. */
export interface OrganizationView extends ConsoleOrganization {
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** Whether the account's own address is a member of it. */
  joined: boolean;
  /** Whether its members may sign in with their Forgeron account (on by default). */
  forgeron: boolean;
  apps: {
    app: string;
    url: string;
    version: string | null;
    live: boolean;
    pending: boolean;
  }[];
  members: {
    id: string;
    name: string;
    email: string;
    admin: boolean;
    disabled: boolean;
    /** Whether a Forgeron account is linked to this member (Sign in with Forgeron). */
    linked: boolean;
  }[];
  invitations: { id: string; email: string; admin: boolean; expires: number }[];
}

/** The ids of the apps the console names apart: the hub and the Administration. */
const HUB_APP = "forgeron.hub";
const ADMIN_APP = "forgeron.admin";

const HUES = ["vio", "green", "amber", "blue", "red"] as const;

/** The kit's Avatar: the same name always gets the same hue (avatar.tsx). */
function avatar(name: string, ink = false): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const words = (name.split("@")[0] ?? "").split(/[\s._-]+/).filter(Boolean);
  const letters =
    words.length > 1
      ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
      : (words[0] ?? "?").slice(0, 2);
  const tone = ink ? "fg-avatar-ink" : `fg-hue-${HUES[h % HUES.length] ?? "blue"}`;
  return `<span aria-hidden="true" data-slot="avatar" data-size="md" class="fg-avatar ${tone}">${escape(letters.toUpperCase())}</span>`;
}

type Tone = "green" | "amber" | "gray" | "red" | "blue";
const badge = (text: string, tone: Tone = "gray", dot = false) =>
  `<span data-slot="badge" class="fg-badge fg-c-${tone}">${dot ? '<span data-slot="led" class="fg-led fg-led-current" aria-hidden="true"></span>' : ""}${escape(text)}</span>`;

const button = (
  label: string,
  kind: "primary" | "secondary" | "ghost" = "secondary",
  attributes = 'type="submit"',
) =>
  `<button ${attributes} data-slot="button" class="fg-btn fg-btn-${kind} fg-btn-sm">${label}</button>`;

const link = (href: string, label: string, kind: "primary" | "secondary" | "ghost" = "secondary") =>
  `<a data-slot="button" href="${escape(href)}" class="fg-btn fg-btn-${kind} fg-btn-sm">${label}</a>`;

/** A small form of one key, posting to `action`. */
const post = (
  action: string,
  label: string,
  fields: Record<string, string> = {},
  kind: "secondary" | "ghost" | "primary" = "ghost",
) =>
  `<form method="post" action="${escape(action)}">${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
    .join("")}${button(label, kind)}</form>`;

/** The kit's table, in a frame. */
function table(head: string[], rows: string[][]): string {
  return `<div class="fg-frame"><div data-slot="table-container" class="fg-table-wrap"><table data-slot="table" class="fg-table"><thead data-slot="table-header" class="fg-table-header"><tr data-slot="table-row" class="fg-table-row">${head
    .map((h) => `<th data-slot="table-head" class="fg-table-head">${h}</th>`)
    .join("")}</tr></thead><tbody data-slot="table-body" class="fg-table-body">${rows
    .map(
      (row) =>
        `<tr data-slot="table-row" class="fg-table-row">${row.map((c) => `<td data-slot="table-cell" class="fg-table-cell">${c}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table></div></div>`;
}

const empty = (title: string, text: string, action = "") =>
  `<div class="fg-frame"><div data-slot="empty-state" class="fg-empty"><p class="fg-empty-title">${title}</p><p class="fg-empty-text">${text}</p>${action}</div></div>`;

/** A heading of a section and its line. */
const heading = (title: string, line?: string) =>
  `<div class="fg-b-col"><h2 class="fg-b-h3">${title}</h2>${line === undefined ? "" : `<p class="fg-muted">${line}</p>`}</div>`;

const notice = (tone: "blue" | "amber" | "green" | "red", html: string) =>
  `<div role="status" data-slot="alert" class="fg-alert fg-c-${tone}"><p class="fg-alert-body">${html}</p></div>`;

const who = (name: string, line: string) =>
  `<div class="fg-b-row">${avatar(name)}<div class="fg-members-who"><span>${escape(name)}</span><span>${escape(line)}</span></div></div>`;

/** The frame of every console page: the sidebar, the title bar, the body. */
function shell(
  title: string,
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  here: string,
  crumbs: string,
  actions: string,
  body: string,
  nonce: string,
): string {
  const item = (href: string, label: string) =>
    `<div><a href="${escape(href)}" class="fg-nav-i${href === here ? " fg-on" : ""}"${href === here ? ' aria-current="page"' : ""}><span class="fg-ws-nav-t">${escape(label)}</span></a></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${escape(title)} · Forgeron Cloud</title><style nonce="${nonce}">${CONSOLE_CSS}</style></head>
<body><div class="fg-app fg-ws-app">
<aside class="fg-side" aria-label="Console">
<div class="fg-ws fg-ws-row"><form class="fg-ws-launch" method="get" action="/"><button type="submit" class="fg-ws-switch">${avatar("Forgeron Cloud", true)}<b>Forgeron Cloud</b></button></form></div>
<nav class="fg-ws-side-scroll" aria-label="Console">
<div><div class="fg-nav-l">Organizations</div>${organizations.map((o) => item(`/orgs/${o.handle}`, o.name)).join("")}${item("/orgs/new", "New organization")}</div>
<div><div class="fg-nav-l">You</div>${item("/", "Overview")}${item("/account", "Account and devices")}</div>
</nav>
<form class="fg-ws-side-foot" method="get" action="/account"><button type="submit" class="fg-ws-acct fg-ws-acct-wide" aria-label="${escape(account.name)}: account">${avatar(account.name)}<span class="fg-ws-acct-n">${escape(account.name)}<span class="fg-faint">@${escape(account.handle)}</span></span></button></form>
</aside>
<section class="fg-main">
<div class="fg-tb"><span class="fg-ws-crumbs">${crumbs}</span>${actions === "" ? "" : `<span class="fg-tb-end">${actions}</span>`}</div>
<div class="fg-ws-scroll"><div class="fg-members"><div class="fg-members-in">
${body}
</div></div></div>
</section></div></body></html>`;
}

/** Why no app is live yet, said as it is. */
const BUILDS_NOTE =
  "Installing an app online stops at its build for now: Forgeron Cloud's build service is not deployed yet. <code>stackforge deploy</code> uploads an app and waits at the same step.";

/** The console's first page: the Organizations, or how to make the first. */
export function overviewPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  domain: string,
  nonce: string,
): Rendered {
  const body =
    organizations.length === 0
      ? `${heading(`Welcome, ${escape(account.name)}`, "Your account is ready. Next: the organization your apps and members belong to.")}
${empty("No organization yet", "Create one: its members sign in at its own address, and its apps live beside it.", link("/orgs/new", "Create an organization", "primary"))}`
      : `${heading("Your organizations", "Open one to see its apps, invite members and manage them.")}
${table(
  ["Organization", "Address", ""],
  organizations.map((o) => [
    `<div class="fg-b-row">${avatar(o.name, true)}<a href="/orgs/${escape(o.handle)}"><b>${escape(o.name)}</b></a></div>`,
    `<a class="fg-mono" href="https://${escape(o.handle)}.${escape(domain)}/">${escape(o.handle)}.${escape(domain)}</a>`,
    link(`/orgs/${o.handle}`, "Open"),
  ]),
)}`;
  return {
    status: 200,
    html: shell(
      "Overview",
      account,
      organizations,
      "/",
      "<b>Overview</b>",
      link("/orgs/new", "New organization"),
      body,
      nonce,
    ),
  };
}

/** One Organization: its addresses, apps, members and invitations. */
export function organizationPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  org: OrganizationView,
  nonce: string,
  message?: { error?: string; done?: string },
): Rendered {
  const base = `/orgs/${org.handle}`;
  const hub = org.apps.find((a) => a.app === HUB_APP);
  const admin = org.apps.find((a) => a.app === ADMIN_APP);
  const place = (name: string, app: OrganizationView["apps"][number] | undefined) =>
    app === undefined
      ? [`<b>${name}</b>`, `<span class="fg-faint">Not installed</span>`, badge("Not installed")]
      : [
          `<b>${name}</b>`,
          `<a class="fg-mono" href="${escape(app.url)}">${escape(new URL(app.url).host)}</a>`,
          app.live ? badge("Live", "green", true) : badge("Waiting for a version", "amber"),
        ];
  const join = org.joined
    ? ""
    : notice(
        "blue",
        `<b>You are not in ${escape(org.name)} yet.</b> Join it as its admin with your Forgeron account (${escape(account.email ?? "your address")}): then you sign in to its apps with it.`,
      ) + post(`${base}/join`, "Join as admin", {}, "primary");
  const apps = org.apps.filter((a) => a.app !== HUB_APP && a.app !== ADMIN_APP);
  const role = (adminRole: boolean) => (adminRole ? badge("Admin", "blue") : badge("Member"));
  const members = table(
    ["Member", "Role", "State", "Forgeron account", ""],
    org.members.map((m) => [
      who(m.name === "" ? m.email : m.name, m.email),
      role(m.admin),
      m.disabled ? badge("Disabled", "red") : badge("Active", "green", true),
      m.linked ? badge("Linked", "blue") : '<span class="fg-faint">Not linked</span>',
      m.email === account.email
        ? '<span class="fg-faint">You</span>'
        : post(
            `${base}/members/${m.disabled ? "enable" : "disable"}`,
            m.disabled ? "Enable" : "Disable",
            { person: m.id },
          ),
    ]),
  );
  const invitations =
    org.invitations.length === 0
      ? ""
      : `${heading("Invitations waiting", "Each link works once, for seven days.")}
${table(
  ["Address", "Role", "Expires", ""],
  org.invitations.map((i) => [
    who(i.email, "Invited"),
    role(i.admin),
    `<span class="fg-faint">${new Date(i.expires * 1000).toISOString().slice(0, 10)}</span>`,
    post(`${base}/invitations/revoke`, "Withdraw", { invitation: i.id }),
  ]),
)}`;
  const body = `${message?.error === undefined ? "" : notice("red", escape(message.error))}${message?.done === undefined ? "" : notice("green", escape(message.done))}
${join}
${heading("Places", "Where its members go. Every app signs in through the organization's address.")}
${table(
  ["", "Address", "State"],
  [
    [
      "<b>Sign-in</b>",
      `<a class="fg-mono" href="${escape(org.signIn)}/">${escape(new URL(org.signIn).host)}</a>`,
      badge("Live", "green", true),
    ],
    place("Hub", hub),
    place("Administration", admin),
  ],
)}
${heading("Apps")}
${
  apps.length === 0
    ? empty("No app yet", BUILDS_NOTE)
    : table(
        ["App", "Address", "Version"],
        apps.map((a) => [
          `<b>${escape(a.app)}</b>`,
          `<a class="fg-mono" href="${escape(a.url)}">${escape(new URL(a.url).host)}</a>`,
          a.live
            ? badge(a.version === null ? "Live" : `Live · ${a.version}`, "green", true)
            : badge(a.pending ? "Waiting for approval" : "Waiting for a version", "amber"),
        ]),
      )
}
${apps.length === 0 ? "" : `<p class="fg-muted">${BUILDS_NOTE}</p>`}
${heading("Members", "Invite by mail: the link lets them in once, at this organization's address.")}
<form method="post" action="${base}/invite" class="fg-b-row">
<input class="fg-input fg-grow" name="email" type="email" maxlength="255" placeholder="name@company.com" aria-label="Address to invite" required>
<select class="fg-select" name="role" aria-label="Role"><option value="member">Member</option><option value="admin">Admin</option></select>
${button("Invite", "primary")}</form>
${org.members.length === 0 ? empty("No member yet", "Join it yourself, or invite someone.") : members}
${invitations}
${heading("Sign-in methods", "How members prove who they are at this organization's address. Passkeys and codes by mail are always on.")}
${table(
  ["Method", "State", ""],
  [
    [
      '<b>Forgeron account</b><br><span class="fg-faint">Members sign in with their Forgeron Cloud account. Only members and people invited get in.</span>',
      org.forgeron ? badge("On", "green", true) : badge("Off"),
      post(`${base}/methods/forgeron`, org.forgeron ? "Turn off" : "Turn on", {
        on: org.forgeron ? "off" : "on",
      }),
    ],
  ],
)}`;
  return {
    status: message?.error === undefined ? 200 : 400,
    html: shell(
      org.name,
      account,
      organizations,
      base,
      `<b>${escape(org.name)}</b>`,
      org.joined && org.forgeron
        ? link(`${org.signIn}/forgeron/start`, "Open", "primary")
        : link(`${org.signIn}/`, "Open its sign-in"),
      body,
      nonce,
    ),
  };
}

/** The account: who, the mail address, the devices of `stackforge login`, sign out. */
export function accountPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  nonce: string,
): Rendered {
  const body = `${heading("Your account")}
${table(
  ["", ""],
  [
    ["<b>Full name</b>", escape(account.name)],
    ["<b>Username</b>", `@${escape(account.handle)}`],
    [
      "<b>Work email</b>",
      account.email === null
        ? '<span class="fg-faint">None</span>'
        : `${escape(account.email)} ${badge("Checked", "green")}`,
    ],
  ],
)}
${heading("Devices", "The terminals signed in with <code>stackforge login</code>: they deploy and seal apps as you. The console needs none.")}
${
  account.devices.length === 0
    ? empty(
        "No device",
        "Developers who deploy from a terminal run <code>stackforge login</code> and approve it here.",
      )
    : table(
        ["Device", "Last used", ""],
        account.devices.map((d) => [
          `<b>${escape(d.name)}</b>`,
          `<span class="fg-faint">${new Date(d.used * 1000).toISOString().slice(0, 10)}</span>`,
          post("/devices/revoke", "Sign it out", { device: d.id }),
        ]),
      )
}
<div class="fg-b-row">${post("/sign-out", "Sign out", {}, "secondary")}</div>`;
  return {
    status: 200,
    html: shell(
      "Account",
      account,
      organizations,
      "/account",
      "<b>Account and devices</b>",
      "",
      body,
      nonce,
    ),
  };
}

/** Not an Organization of this account: the same answer whether it exists or not. */
export function unknownOrganizationPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  nonce: string,
): Rendered {
  return {
    status: 404,
    html: shell(
      "Not found",
      account,
      organizations,
      "",
      "<b>Not found</b>",
      "",
      empty("No such organization", "It is not one of yours.", link("/", "Back to the overview")),
      nonce,
    ),
  };
}
