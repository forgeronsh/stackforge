/**
 * The console of `console.<domain>`, once signed in, laid out as the Forgeron Cloud prototype: the
 * kit's workspace frame (WorkspaceShell, drawn here as HTML with the kit's classes) with an icon
 * beside every entry. At the account level the sidebar has Overview, Organizations, Usage and
 * Billing, then the Developer Program, then the account; inside an Organization it has its
 * Overview, Usage, Apps and Updates, then Operations (Logs, Audit log, Support access), then its
 * Settings. A section with nothing behind it yet says so, and what it will hold. Same policy as
 * the sign-in: no script, forms only.
 */
import {
  Activity01Icon,
  Analytics01Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Building03Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  CreditCardIcon,
  CustomerSupportIcon,
  Database01Icon,
  FileSearchIcon,
  FingerPrintIcon,
  Globe02Icon,
  HistoryIcon,
  Home01Icon,
  Key01Icon,
  LockKeyholeIcon,
  Menu01Icon,
  Notification01Icon,
  Package02Icon,
  PackageProcess01Icon,
  RefreshIcon,
  ServerStack01Icon,
  Settings01Icon,
  ShieldKeyIcon,
  Store03Icon,
  UserCircleIcon,
  UserMultiple02Icon,
  type IconDefinition,
} from "@forgeron/icons";
import { toSvg } from "@forgeron/icons/render";
import type { Deploy, DeployEvent } from "@stackforge/contracts/deploy";
import { CONSOLE_CSS } from "./console-css.ts";
import { FORGERON_ICON } from "./icon.ts";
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
  /** Whether it set an icon of its own: its avatar is then that image. */
  icon?: boolean;
  /** Whether its owner hid its "Finish setting up" card, or skipped its setup. */
  setupHidden?: boolean;
}

/** One Organization's page, as account.ts reads it from its control plane and Org Host. */
export interface OrganizationView extends ConsoleOrganization {
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** Whether the account's own address is a member of it. */
  joined: boolean;
  /** Whether its members may sign in with their Forgeron account (on by default). */
  forgeron: boolean;
  /** The app its address opens by default (slug); `null`: the hub. */
  defaultApp: string | null;
  apps: {
    app: string;
    slug: string;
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
  /** Its MCP address: the tool list mode, who is connected, and what it did lately. */
  mcp: {
    classic: boolean;
    connections: { id: string; who: string; client: string; created: number; used: number }[];
    log: { at: number; who: string; op: string; detail: string }[];
  };
}

/** What the Ready step and the console's card list: the four things, done or not. */
export function setupChecklist(view: {
  icon: boolean;
  apps: { installed: boolean }[];
  members: number;
  invited: number;
}): { step: "icon" | "apps" | "people" | null; label: string; done: boolean }[] {
  return [
    { step: null, label: "Create the Organization", done: true },
    { step: "icon", label: "Give it an icon", done: view.icon },
    {
      step: "apps",
      label: "Pick the apps to start with",
      done: view.apps.some((a) => a.installed),
    },
    { step: "people", label: "Invite your team", done: view.members > 1 || view.invited > 0 },
  ];
}

/** The ids of the apps the console names apart: the hub and the Administration. */
const HUB_APP = "forgeron.hub";
const ADMIN_APP = "forgeron.admin";

const HUES = ["vio", "green", "amber", "blue", "red"] as const;

/** The kit's Avatar: the same name always gets the same hue (avatar.tsx). */
function avatar(name: string, ink = false, icon?: string): string {
  if (icon !== undefined)
    return `<img aria-hidden="true" alt="" data-slot="avatar" data-size="md" class="fg-avatar" src="${escape(icon)}" style="object-fit:cover">`;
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

/** An Organization's avatar: its own icon where it set one, its letters otherwise. */
const orgAvatar = (o: ConsoleOrganization) =>
  avatar(o.name, true, o.icon === true ? `/orgs/${o.handle}/icon` : undefined);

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

/** What the console adds to the kit's stylesheet: the icons of the sidebar, the figures, facts. */
const CONSOLE_EXTRA = `.fc-step{border:1px solid var(--line);border-radius:var(--radius-3);background:var(--surface);margin:0 0 var(--space-2)}.fc-step>summary{display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-4);cursor:pointer;list-style:none}.fc-step>summary::-webkit-details-marker{display:none}.fc-step-n{flex:1;font-weight:500}.fc-step-t{color:var(--ink-dim);font-family:var(--font-mono);font-size:12.5px}.fc-log{margin:0;padding:var(--space-3) var(--space-4);border-top:1px solid var(--line);background:var(--bg-sunk);font:12.5px/20px var(--font-mono);white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto}.fc-log .err{color:var(--danger)}.fc-log .at{color:var(--ink-dim);margin-right:var(--space-3)}.fc-find{padding:var(--space-3) var(--space-4);border-top:1px solid var(--line);font-size:13px}.fc-find b{font-family:var(--font-mono)}.fc-ico{flex:none;color:var(--ink-3)}.fg-nav-i[aria-current=page] .fc-ico{color:var(--ink)}
.fc-back{color:var(--ink-3)}.fc-org{display:flex;flex-direction:column;gap:2px;padding:0 0 4px}
.fc-switch{position:relative;margin:4px 0}.fc-switch>summary{width:100%;padding:6px 8px;border:1px solid var(--line-2);background:var(--surface);box-shadow:var(--elev-key)}.fc-switch>summary .fc-ico{margin-left:auto}
.fc-split{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.fc-switch>summary{list-style:none}.fc-switch>summary::-webkit-details-marker{display:none}
.fc-switch-n{display:flex;flex-direction:column;min-width:0;line-height:1.25}.fc-switch-n .fg-faint{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fc-menu{position:absolute;z-index:10;left:0;right:0;top:calc(100% + 4px);display:flex;flex-direction:column;gap:2px;padding:4px;border:1px solid var(--line-2);border-radius:var(--r3);background:var(--surface);box-shadow:var(--elev-float,var(--elev-slab))}
.fc-menu hr{border:0;border-top:1px solid var(--line);margin:4px 0}
.fc-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.fc-stats .fg-stat{padding:12px 14px}.fc-stats .fg-stat-value{font-size:24px;line-height:32px;margin-top:2px}
a.fg-stat{text-decoration:none;color:inherit}a.fg-stat:hover{box-shadow:var(--elev-float,var(--shadow-slab))}
.fc-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px 24px;padding:16px}
.fc-fact{display:flex;flex-direction:column;gap:2px;min-width:0}.fc-fact>span:first-child{color:var(--ink-3);font-size:12px}
.fc-headline{display:flex;align-items:center;gap:12px}.fc-headline .fg-avatar{width:40px;height:40px;font-size:15px}
.fc-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;color:var(--ink-2)}
.fc-soon{display:flex;flex-direction:column;gap:6px;margin:12px auto 0;max-width:52ch;padding:0;list-style:none;text-align:left;color:var(--ink-2)}
.fc-soon li::before{content:"·";margin-right:8px;color:var(--ink-3)}
.fc-steps{display:flex;flex-direction:column}.fc-step{display:flex;align-items:center;gap:10px;padding:10px 14px;border-top:1px solid var(--line)}.fc-step:first-child{border-top:0}
.fc-step .fg-grow{flex:1;min-width:0}.fc-step-n{color:var(--ink-3);font-size:12px}
.fc-nav-toggle{position:absolute;opacity:0;pointer-events:none}.fc-burger,.fc-scrim{display:none}
@media (max-width:760px){.fc-burger{display:inline-grid;place-items:center;width:32px;height:32px;margin-left:-6px;border-radius:var(--r2);color:var(--ink-2);cursor:pointer}
.fc-burger:hover{background:var(--fill-2)}.fc-nav-toggle:focus-visible~.fg-main .fc-burger{box-shadow:0 0 0 3px var(--ring)}
.fg-ws-app .fg-tb{padding-left:10px}.fg-ws-crumbs{overflow:hidden;text-overflow:ellipsis}.fg-ws-crumbs>*:not(:last-child){display:none}
.fc-nav-toggle:checked~.fg-side{display:flex;position:fixed;z-index:40;inset:0 auto 0 0;width:min(300px,86vw);background:var(--bg);border-right:1px solid var(--line-2);box-shadow:var(--elev-float,var(--elev-slab))}
.fc-nav-toggle:checked~.fc-scrim{display:block;position:fixed;z-index:39;inset:0;background:rgb(0 0 0 / .4)}
.fg-ws-app .fg-nav-i{height:36px}.fg-members{padding:16px 12px 12px}.fc-facts{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.fg-members form.fg-b-row{flex-wrap:wrap}.fg-members form.fg-b-row>input{flex:1 1 100%}.fg-table-wrap{overflow-x:auto}}
.fg-ws-app .fg-members-in{max-width:944px}.fg-members a:not([data-slot]),.fg-ws-switch{text-decoration:none;color:inherit}.fg-members a:not([data-slot]):hover{text-decoration:underline}
.fc-logo{display:inline-grid;place-items:center;width:22px;height:22px;color:var(--ink)}
.fc-stats .fg-stat-label{font:400 12.5px/1.4 var(--ui);text-transform:none;letter-spacing:0;color:var(--ink-2)}.fc-stats .fg-stat-value{font-weight:600;font-size:22px}.fc-finish{display:grid;gap:var(--space-3);padding:var(--space-4)}.fc-finish form{margin:0}.fc-finish-list{display:grid;margin:0;padding:0;list-style:none}.fc-finish-list li{display:flex;align-items:center;gap:var(--space-2);min-height:40px;border-top:1px solid var(--line)}.fc-finish-t{flex:1}.fc-finish-done{color:var(--ink-3)}.fc-finish-done .fc-ico{color:var(--success)}`;

/** The anvil of the kit's Logo (variant symbol), on its 12-pixel grid. */
export const LOGO = `<span class="fc-logo" role="img" aria-label="Forgeron"><svg width="16" height="16" viewBox="0 0 12 12" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h12v1h-12zM0 1h11v1h-11zM0 2h10v1h-10zM1 3h8v1h-8zM2 4h6v1h-6zM3 5h4v3h-4zM2 8h6v1h-6zM0 9h12v3h-12z"/></svg></span>`;

const icon = (definition: IconDefinition) =>
  toSvg(definition, { size: 12, variant: "mono" }).replace("<svg ", '<svg class="fc-ico" ');

interface NavItem {
  href: string;
  label: string;
  icon: IconDefinition;
  count?: number;
}
type Nav = { title?: string; items: NavItem[] }[];

/** The sidebar of the account level: the prototype's v5 structure. */
function accountNav(account: ConsoleAccount, organizations: ConsoleOrganization[]): Nav {
  return [
    {
      items: [
        { href: "/", label: "Overview", icon: Home01Icon },
        {
          href: "/orgs",
          label: "Organizations",
          icon: ServerStack01Icon,
          count: organizations.length,
        },
        { href: "/usage", label: "Usage", icon: Analytics01Icon },
        { href: "/billing", label: "Billing", icon: CreditCardIcon },
      ],
    },
    {
      title: "Developer Program",
      items: [
        { href: "/developer/apps", label: "Apps", icon: Package02Icon },
        { href: "/developer/builds", label: "Builds", icon: PackageProcess01Icon },
        { href: "/developer/submissions", label: "Submissions", icon: Store03Icon },
        { href: "/developer/trust", label: "Trust", icon: LockKeyholeIcon },
        { href: "/developer/permissions", label: "Permissions", icon: ShieldKeyIcon },
        {
          href: "/developer/keys",
          label: "Keys and CI",
          icon: Key01Icon,
          count: account.devices.length,
        },
        { href: "/developer/team", label: "Developers", icon: UserMultiple02Icon },
        { href: "/developer/verification", label: "Verification", icon: Building03Icon },
      ],
    },
    {
      title: "Account",
      items: [
        { href: "/account", label: "Profile", icon: UserCircleIcon },
        { href: "/account/security", label: "Sign-in and security", icon: FingerPrintIcon },
        { href: "/account/notifications", label: "Notifications", icon: Notification01Icon },
        { href: "/account/activity", label: "Activity", icon: HistoryIcon },
      ],
    },
  ];
}

/** The sidebar inside an Organization. */
function organizationNav(org: OrganizationView): Nav {
  const base = `/orgs/${org.handle}`;
  return [
    {
      items: [
        { href: base, label: "Overview", icon: Home01Icon },
        { href: `${base}/usage`, label: "Usage", icon: Analytics01Icon },
        { href: `${base}/apps`, label: "Apps", icon: Package02Icon, count: org.apps.length },
        { href: `${base}/builds`, label: "Builds", icon: PackageProcess01Icon },
        { href: `${base}/updates`, label: "Updates", icon: RefreshIcon },
      ],
    },
    {
      title: "Operations",
      items: [
        { href: `${base}/logs`, label: "Logs", icon: Activity01Icon },
        { href: `${base}/audit`, label: "Audit log", icon: FileSearchIcon },
        { href: `${base}/support`, label: "Support access", icon: CustomerSupportIcon },
      ],
    },
    {
      title: "Settings",
      items: [
        { href: `${base}/settings`, label: "General", icon: Settings01Icon },
        { href: `${base}/settings/domains`, label: "Domains", icon: Globe02Icon },
        {
          href: `${base}/settings/members`,
          label: "Members",
          icon: UserMultiple02Icon,
          count: org.members.length,
        },
        { href: `${base}/settings/mcp`, label: "AI access (MCP)", icon: Key01Icon },
        { href: `${base}/settings/hosting`, label: "Hosting and limits", icon: ServerStack01Icon },
        { href: `${base}/settings/data`, label: "Data and backups", icon: Database01Icon },
      ],
    },
  ];
}

interface Frame {
  title: string;
  account: ConsoleAccount;
  organizations: ConsoleOrganization[];
  /** The entry of the sidebar that is lit. */
  here: string;
  /** The path of the title bar: each step but the last links back. */
  crumbs: [string, string?][];
  actions?: string;
  body: string;
  nonce: string;
  /** Inside an Organization: its sidebar, with the way back and the switcher. */
  org?: OrganizationView;
}

/** The frame of every console page: the sidebar, the title bar, the body. */
function shell(frame: Frame): string {
  const { account, organizations, org, here, nonce } = frame;
  const item = (n: NavItem) =>
    `<div><a href="${escape(n.href)}" class="fg-nav-i"${n.href === here ? ' aria-current="page"' : ""}>${icon(n.icon)}<span class="fg-ws-nav-t">${escape(n.label)}</span>${n.count ? `<span data-slot="count" class="fg-count">${n.count}</span>` : ""}</a></div>`;
  const nav = org === undefined ? accountNav(account, organizations) : organizationNav(org);
  const top =
    org === undefined
      ? `<div class="fg-ws fg-ws-row"><a class="fg-ws-switch" href="/">${LOGO}<b>Forgeron Cloud</b></a></div>`
      : `<div class="fc-org"><a class="fg-nav-i fc-back" href="/orgs">${icon(ArrowLeft01Icon)}<span class="fg-ws-nav-t">All organizations</span></a>
<details class="fc-switch"><summary class="fg-ws-switch" aria-label="Switch organization">${orgAvatar(org)}<span class="fc-switch-n"><b>${escape(org.name)}</b><span class="fg-faint fg-mono">${escape(new URL(org.signIn).host)}</span></span>${icon(ArrowDown01Icon)}</summary>
<div class="fc-menu">${organizations.map((o) => `<a class="fg-nav-i" href="/orgs/${escape(o.handle)}"${o.handle === org.handle ? ' aria-current="page"' : ""}>${orgAvatar(o)}<span class="fg-ws-nav-t">${escape(o.name)}</span></a>`).join("")}<hr><a class="fg-nav-i" href="/orgs">All organizations</a><a class="fg-nav-i" href="/orgs/new">New organization</a></div></details></div>`;
  const crumbs = frame.crumbs
    .map(([label, href], i) =>
      i === frame.crumbs.length - 1
        ? `<b>${escape(label)}</b>`
        : `${href === undefined ? `<span class="fg-muted">${escape(label)}</span>` : `<a href="${escape(href)}">${escape(label)}</a>`}<span class="fg-faint">/</span>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<link rel="icon" href="${FORGERON_ICON}">
<title>${escape(frame.title)} · Forgeron Cloud</title><style nonce="${nonce}">${CONSOLE_CSS}${CONSOLE_EXTRA}</style></head>
<body><div class="fg-app fg-ws-app">
<input type="checkbox" id="fc-nav" class="fc-nav-toggle" aria-label="Menu">
<aside class="fg-side" aria-label="Console">
${top}
<nav class="fg-ws-side-scroll" aria-label="Console">
${nav.map((s) => `<div>${s.title === undefined ? "" : `<div class="fg-nav-l">${escape(s.title)}</div>`}${s.items.map(item).join("")}</div>`).join("\n")}
</nav>
<form class="fg-ws-side-foot" method="get" action="/account"><button type="submit" class="fg-ws-acct fg-ws-acct-wide" aria-label="${escape(account.name)}: account">${avatar(account.name)}<span class="fg-ws-acct-n">${escape(account.name)}<span class="fg-faint">@${escape(account.handle)}</span></span></button></form>
</aside>
<label for="fc-nav" class="fc-scrim" aria-hidden="true"></label>
<section class="fg-main">
<div class="fg-tb"><label for="fc-nav" class="fc-burger" title="Menu">${icon(Menu01Icon)}</label><span class="fg-ws-crumbs">${crumbs}</span>${frame.actions === undefined || frame.actions === "" ? "" : `<span class="fg-tb-end">${frame.actions}</span>`}</div>
<div class="fg-ws-scroll"><div class="fg-members"><div class="fg-members-in">
${frame.body}
</div></div></div>
</section></div></body></html>`;
}

/** Why no app is live yet, said as it is. */
const BUILDS_NOTE =
  "Apps come from the Marketplace, or from a terminal with <code>stackforge deploy</code>: each build, with its steps and logs, is in Builds.";

/** The kit's Stat: a label, a figure, a line; a link when it leads somewhere. */
const stat = (label: string, value: string, hint: string, href?: string) => {
  const inner = `<p class="fg-stat-label">${escape(label)}</p><p class="fg-stat-value">${escape(value)}</p><p class="fg-stat-hint">${hint}</p>`;
  return href === undefined
    ? `<div data-slot="stat" class="fg-stat">${inner}</div>`
    : `<a data-slot="stat" class="fg-stat" href="${escape(href)}">${inner}</a>`;
};
const stats = (items: string[]) => `<div class="fc-stats">${items.join("")}</div>`;

const facts = (items: [string, string][]) =>
  `<div class="fg-frame"><div class="fc-facts">${items.map(([k, v]) => `<div class="fc-fact"><span>${escape(k)}</span><span>${v}</span></div>`).join("")}</div></div>`;

/** A section with nothing behind it yet: says so, and what it will hold. */
const soon = (title: string, text: string, holds: string[]) =>
  `<div class="fg-frame"><div data-slot="empty-state" class="fg-empty"><p class="fg-empty-title">${title}</p><p class="fg-empty-text">${text}</p>${holds.length === 0 ? "" : `<ul class="fc-soon">${holds.map((h) => `<li>${h}</li>`).join("")}</ul>`}</div></div>`;

/** The console's first page: the Organizations at a glance, or how to make the first. */
export function overviewPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  domain: string,
  nonce: string,
): Rendered {
  const step = (n: number, done: boolean, title: string, line: string, action = "") =>
    `<div class="fc-step"><span class="fc-step-n">${n}</span><div class="fg-grow"><b>${title}</b><div class="fg-muted">${line}</div></div>${done ? badge("Done", "green") : action}</div>`;
  const first = organizations[0];
  const next = `${heading("Getting started")}
<div class="fg-frame"><div class="fc-steps">
${step(1, true, "Your Forgeron account", "A passkey and a checked work email.")}
${step(2, first !== undefined, "An Organization", "Its members sign in at its own address, and its apps live beside it.", link("/orgs/new", "Create", "primary"))}
${step(3, false, "Its first apps", "The hub, Administration, then the apps of your teams.", badge("Waits for Builds", "amber"))}
${step(4, account.devices.length > 0, "A terminal for developers", "<code>stackforge login</code> lets a terminal deploy and seal apps as you.", link("/developer/keys", "See how"))}
</div></div>`;
  const body =
    organizations.length === 0
      ? `${heading(`Welcome, ${escape(account.name)}`, "Your account is ready. Next: the organization your apps and members belong to.")}
${empty("No organization yet", "Create one: its members sign in at its own address, and its apps live beside it.", link("/orgs/new", "Create an organization", "primary"))}
${next}`
      : `${pageHeading(`Welcome, ${account.name}`, "Your Organizations, what they cost and what waits for you.")}
${stats([
  stat("Organizations", String(organizations.length), "Each on its own server", "/orgs"),
  stat("This month", "0 €", "Nothing is billed yet", "/billing"),
  stat(
    "Terminals",
    String(account.devices.length),
    "Signed in with <code>stackforge login</code>",
    "/developer/keys",
  ),
])}
${heading("Your organizations", "Open one to see its apps, invite members and manage them.")}
${organizationsTable(organizations, domain)}
${next}`;
  return {
    status: 200,
    html: shell({
      title: "Overview",
      account,
      organizations,
      here: "/",
      crumbs: [["Overview"]],
      actions: link("/orgs/new", "New organization"),
      body,
      nonce,
    }),
  };
}

function organizationsTable(organizations: ConsoleOrganization[], domain: string): string {
  return table(
    ["Organization", "Address", ""],
    organizations.map((o) => [
      `<div class="fg-b-row">${orgAvatar(o)}<a href="/orgs/${escape(o.handle)}"><b>${escape(o.name)}</b></a></div>`,
      `<a class="fg-mono" href="https://${escape(o.handle)}.${escape(domain)}/">${escape(o.handle)}.${escape(domain)}</a>`,
      link(`/orgs/${o.handle}`, "Open"),
    ]),
  );
}

/** The sections of the account level, each with its title and how it is drawn. */
const ACCOUNT_SECTIONS: Record<
  string,
  {
    title: string;
    group?: string;
    sub?: string;
    draw: (account: ConsoleAccount, organizations: ConsoleOrganization[], domain: string) => string;
  }
> = {
  "/orgs": {
    title: "Organizations",
    sub: "Each Organization is one server: its members, its apps, its data.",
    draw: (_, organizations, domain) =>
      organizations.length === 0
        ? empty(
            "No organization yet",
            "Create one: its members sign in at its own address, and its apps live beside it.",
            link("/orgs/new", "Create an organization", "primary"),
          )
        : organizationsTable(organizations, domain),
  },
  "/usage": {
    title: "Usage",
    sub: "What your Organizations use, month by month.",
    draw: () =>
      soon("Nothing counted yet", "No app runs online yet, so there is nothing to count.", [
        "Requests, compute and storage of each Organization",
        "Files and backups",
        "AI tokens through the AI Gateway, by app and by model",
        "A monthly cap per Organization, and alerts before it",
      ]),
  },
  "/billing": {
    title: "Billing",
    sub: "Billing profiles, the payment method and invoices.",
    draw: () =>
      soon("Nothing is billed", "Forgeron Cloud bills nothing for now: no card is asked.", [
        "Billing profiles, each paying for one or more Organizations",
        "The payment method and the billing address",
        "Invoices, month by month, as PDF",
      ]),
  },
  "/developer/apps": {
    title: "Apps",
    group: "Developer Program",
    sub: "The apps you publish, each under its reserved identifier.",
    draw: () =>
      soon(
        "No app yet",
        "An app appears here once you deploy it with <code>stackforge deploy</code>.",
        [
          "Each app's identifier (such as <code>acme.crm</code>), versions and where it is installed",
          "Its permissions, as its manifest declares them",
        ],
      ),
  },
  "/developer/builds": {
    title: "Builds",
    group: "Developer Program",
    sub: "Forgeron Cloud builds and seals each version of your apps.",
    draw: () =>
      soon("No build yet", BUILDS_NOTE, [
        "Each build with its steps, its checks and its log",
        "The permissions a version adds, before it goes out",
      ]),
  },
  "/developer/submissions": {
    title: "Submissions",
    group: "Developer Program",
    sub: "What you ask Forgeron to review: a Marketplace listing, exceptional access, early access.",
    draw: () =>
      soon("No submission", "Nothing waits for a review.", [
        "Marketplace listings and their updates",
        "Requests for exceptional access and early features",
        "Each decision, with its code and its reason",
      ]),
  },
  "/developer/trust": {
    title: "Trust",
    group: "Developer Program",
    sub: "Who you are to the Organizations that install your apps.",
    draw: () =>
      soon(
        "Nothing sealed yet",
        "Every version is sealed when it is built: the first seal shows here.",
        [
          "The seals of your versions and the public seal log",
          "Your Identity and its certificates",
        ],
      ),
  },
  "/developer/permissions": {
    title: "Permissions",
    group: "Developer Program",
    sub: "What an app may ask for, at three levels.",
    draw: () =>
      `${table(
        ["Level", "Who grants it"],
        [
          ["<b>Standard</b>", "Granted at install: the admin sees it in the list."],
          ["<b>Sensitive</b>", "Shown to the admin with your reason, who agrees or not."],
          ["<b>System</b>", "Granted by Forgeron to one app identifier, after a review."],
        ],
      )}
${soon("No request yet", "Asking for a system permission comes with Submissions.", [])}`,
  },
  "/developer/keys": {
    title: "Keys and CI",
    group: "Developer Program",
    sub: "The terminals signed in with <code>stackforge login</code>: they deploy and seal apps as you. The console needs none.",
    draw: (account) =>
      `${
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
${heading("Service keys", "For a CI that deploys without a person.")}
${soon("Not open yet", "Service keys come with deploys from CI.", [])}`,
  },
  "/developer/team": {
    title: "Developers",
    group: "Developer Program",
    sub: "The people who publish apps with you.",
    draw: (account) =>
      `${table(["Developer", "Role"], [[who(account.name, `@${account.handle}`), badge("Owner", "blue")]])}
${soon("Only you for now", "Inviting other developers comes with the Developer Program.", [])}`,
  },
  "/developer/verification": {
    title: "Verification",
    group: "Developer Program",
    sub: "Prove the company behind your apps.",
    draw: () =>
      soon("Not verified", "Verification is not open yet.", [
        "The company, by its registration number",
        "Its domain, by a DNS record",
      ]),
  },
  "/account": {
    title: "Profile",
    group: "Account",
    draw: (account) =>
      table(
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
      ),
  },
  "/account/security": {
    title: "Sign-in and security",
    group: "Account",
    sub: "How you sign in to Forgeron Cloud.",
    draw: (account) =>
      `${table(
        ["Method", "State"],
        [
          ["<b>Passkey</b>", badge("On", "green", true)],
          [
            "<b>Code by mail</b>",
            account.email === null ? badge("Off") : badge("On", "green", true),
          ],
        ],
      )}
${heading("Terminals", "Devices signed in with <code>stackforge login</code> are in Keys and CI.")}
<div class="fg-b-row">${link("/developer/keys", "Open Keys and CI")}${post("/sign-out", "Sign out", {}, "secondary")}</div>`,
  },
  "/account/notifications": {
    title: "Notifications",
    group: "Account",
    sub: "What Forgeron Cloud tells you, and how.",
    draw: () =>
      soon(
        "Mail only",
        "For now Forgeron Cloud only mails what you ask for: codes and invitations.",
        ["Builds, submissions and decisions", "Usage alerts and invoices"],
      ),
  },
  "/account/activity": {
    title: "Activity",
    group: "Account",
    sub: "What was done with your account.",
    draw: () =>
      soon("Not recorded here yet", "Each Organization keeps its own audit log.", [
        "Sign-ins, devices approved and signed out",
        "Organizations created, deploys and rollbacks",
      ]),
  },
};

/** A page of the account level other than the overview, or null when there is none. */
export function accountSectionPage(
  path: string,
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  domain: string,
  nonce: string,
): Rendered | null {
  const section = ACCOUNT_SECTIONS[path];
  if (section === undefined) return null;
  return {
    status: 200,
    html: shell({
      title: section.title,
      account,
      organizations,
      here: path,
      crumbs: section.group === undefined ? [[section.title]] : [[section.group], [section.title]],
      actions: path === "/orgs" ? link("/orgs/new", "New organization") : "",
      body: `${pageHeading(section.title, section.sub)}
${section.draw(account, organizations, domain)}`,
      nonce,
    }),
  };
}

const pageHeading = (title: string, line?: string) =>
  `<div class="fg-b-col"><h2 class="fg-b-h2">${escape(title)}</h2>${line === undefined ? "" : `<p class="fg-muted">${line}</p>`}</div>`;

/** The sections of an Organization, as their paths after `/orgs/<handle>`. */
const ORGANIZATION_SECTIONS = [
  "",
  "/usage",
  "/apps",
  "/updates",
  "/logs",
  "/audit",
  "/support",
  "/settings",
  "/settings/domains",
  "/settings/members",
  "/settings/mcp",
  "/settings/hosting",
  "/settings/data",
] as const;
export type OrganizationSection = (typeof ORGANIZATION_SECTIONS)[number];

const SECTION_TITLES: Record<OrganizationSection, [string, string?]> = {
  "": ["Overview"],
  "/usage": ["Usage"],
  "/apps": ["Apps"],
  "/updates": ["Updates"],
  "/logs": ["Logs", "Operations"],
  "/audit": ["Audit log", "Operations"],
  "/support": ["Support access", "Operations"],
  "/settings": ["General", "Settings"],
  "/settings/domains": ["Domains", "Settings"],
  "/settings/members": ["Members", "Settings"],
  "/settings/mcp": ["AI access (MCP)", "Settings"],
  "/settings/hosting": ["Hosting and limits", "Settings"],
  "/settings/data": ["Data and backups", "Settings"],
};

/** One Organization: the section asked, inside its own sidebar. */
export function organizationPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  org: OrganizationView,
  nonce: string,
  message?: { error?: string; done?: string },
  section: OrganizationSection = "",
): Rendered {
  const base = `/orgs/${org.handle}`;
  const hub = org.apps.find((a) => a.app === HUB_APP);
  const admin = org.apps.find((a) => a.app === ADMIN_APP);
  const apps = org.apps.filter((a) => a.app !== HUB_APP && a.app !== ADMIN_APP);
  const state = (app: OrganizationView["apps"][number] | undefined) =>
    app === undefined
      ? badge("Not installed")
      : app.live
        ? badge(app.version === null ? "Live" : `Live · ${app.version}`, "green", true)
        : badge(app.pending ? "Waiting for approval" : "Waiting for a version", "amber");
  const address = (url: string) =>
    `<a class="fg-mono" href="${escape(url)}">${escape(new URL(url).host)}</a>`;
  const role = (adminRole: boolean) => (adminRole ? badge("Admin", "blue") : badge("Member"));
  const me = org.members.find((m) => m.email === account.email);
  const join = org.joined
    ? ""
    : notice(
        "blue",
        `<b>You are not in ${escape(org.name)} yet.</b> Join it as its admin with your Forgeron account (${escape(account.email ?? "your address")}): then you sign in to its apps with it.`,
      ) + post(`${base}/join`, "Join as admin", {}, "primary");
  const places = table(
    ["", "Address", "State"],
    [
      ["<b>Sign-in</b>", address(`${org.signIn}/`), badge("Live", "green", true)],
      [
        "<b>Hub</b>",
        hub === undefined ? '<span class="fg-faint">Not installed</span>' : address(hub.url),
        state(hub),
      ],
      [
        "<b>Administration</b>",
        admin === undefined ? '<span class="fg-faint">Not installed</span>' : address(admin.url),
        state(admin),
      ],
      ...apps.map((a) => [`<b>${escape(a.app)}</b>`, address(a.url), state(a)]),
    ],
  );
  const appsTable =
    apps.length === 0 && hub === undefined && admin === undefined
      ? empty("No app yet", BUILDS_NOTE)
      : `${table(
          ["App", "Address", "Version"],
          [
            ...(hub === undefined
              ? []
              : [[`<b>Hub</b> ${badge("System")}`, address(hub.url), state(hub)]]),
            ...(admin === undefined
              ? []
              : [[`<b>Administration</b> ${badge("System")}`, address(admin.url), state(admin)]]),
            ...apps.map((a) => [`<b>${escape(a.app)}</b>`, address(a.url), state(a)]),
          ],
        )}
<p class="fg-muted">${BUILDS_NOTE}</p>`;
  const active = org.members.filter((m) => !m.disabled).length;
  const checklist = setupChecklist({
    icon: org.icon === true,
    apps: apps.map(() => ({ installed: true })),
    members: active,
    // Its creator is invited as its admin when it is made: that one is no team yet.
    invited: org.invitations.filter((i) => i.email !== account.email?.toLowerCase()).length,
  });
  const left = checklist.filter((c) => !c.done);
  const setupCard =
    org.setupHidden === true || left.length === 0
      ? ""
      : `<div class="fg-slab fc-finish"><div class="fc-split"><div class="fg-b-col"><h2 class="fg-b-h3">Finish setting up ${escape(org.name)}</h2><p class="fg-muted">${checklist.length - left.length} of ${checklist.length} done. Each step takes a minute.</p></div>${post(`${base}/setup/hide`, "Hide", {}, "ghost")}</div>
<ul class="fc-finish-list">${checklist
          .map(
            (c) =>
              `<li${c.done ? ' class="fc-finish-done"' : ""}>${icon(c.done ? CheckmarkCircle02Icon : CircleIcon)}<span class="fc-finish-t">${escape(c.label)}</span>${c.done || c.step === null ? "" : link(`${base}/setup?step=${c.step}`, "Start", "secondary")}</li>`,
          )
          .join("")}</ul></div>`;

  const draw: Record<OrganizationSection, () => string> = {
    "": () => `<div class="fc-headline">${orgAvatar(org)}<div class="fg-b-col"><h2 class="fg-b-h2">${escape(org.name)}</h2><span class="fc-meta"><span data-slot="led" class="fg-led fg-led-success" aria-hidden="true"></span>Running<span class="fg-faint">·</span><span class="fg-mono">${escape(new URL(org.signIn).host)}</span></span></div></div>
${join}
${setupCard}
${stats([
  stat(
    "Apps",
    String(apps.length),
    apps.length === 0 ? "None live yet" : `${apps.filter((a) => a.live).length} live`,
    `${base}/apps`,
  ),
  stat(
    "Members",
    String(active),
    `${org.invitations.length} invitation${org.invitations.length === 1 ? "" : "s"} waiting`,
    `${base}/settings/members`,
  ),
  stat("This month", "0 €", "Nothing is billed yet", `${base}/usage`),
])}
${facts([
  ["Address", address(`${org.signIn}/`)],
  ["Hub", state(hub)],
  ["Administration", state(admin)],
  ["Sign-in", `Passkey, code by mail${org.forgeron ? ", Forgeron account" : ""}`],
  ["Your role", me === undefined ? "Not a member" : me.admin ? "Admin" : "Member"],
  ["Support access", "Closed"],
])}
<div class="fc-split"><h2 class="fg-b-h3">Apps</h2><a class="fg-muted" href="${base}/apps">All apps</a></div>
${appsTable}`,
    "/usage": () =>
      soon("Nothing counted yet", "No app of this Organization runs online yet.", [
        "Requests and compute, day by day",
        "Database and files, against the limits of its plan",
        "AI tokens, by app and by model",
        "Its monthly cap",
      ]),
    "/apps": () => appsTable,
    "/updates": () =>
      soon("Up to date", "Forgeron Cloud keeps the Organization's runtime current.", [
        "New versions of the runtime, what they change, and when they are planned",
        "Updates of the apps that wait for an admin's approval",
      ]),
    "/logs": () =>
      soon("No log yet", "Logs start with the first app that runs online.", [
        "Every request of every app, with its status and duration",
        "Filters by app, member and level, and a live view",
      ]),
    "/audit": () =>
      `${soon("In Administration for now", "The Organization's server keeps a chained audit log: who did what, in which app. Administration shows it.", [])}
${admin === undefined ? "" : `<div class="fg-b-row">${link(`${admin.url.replace(/\/$/, "")}/audit`, "Open the audit log")}</div>`}`,
    "/support": () =>
      soon("Closed", "Forgeron support cannot see this Organization.", [
        "Open a time-limited access for a support case, with its scopes",
        "Every action of support, in the audit log",
      ]),
    "/settings": () => `${table(
      ["", ""],
      [
        ["<b>Name</b>", escape(org.name)],
        ["<b>Handle</b>", `<span class="fg-mono">${escape(org.handle)}</span>`],
        ["<b>Address</b>", address(`${org.signIn}/`)],
        [
          "<b>Icon</b>",
          `<div class="fg-b-row">${orgAvatar(org)}<form method="post" action="${base}/icon" enctype="multipart/form-data" class="fg-b-row"><input type="file" name="icon" accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label="Icon" required>${button("Upload")}</form>${org.icon === true ? post(`${base}/icon/remove`, "Remove") : ""}</div><p class="fg-field-hint">Shown beside the name and as the tab icon of its address and of its apps. PNG, JPEG, WebP or SVG, 256 KB at most.</p>`,
        ],
      ],
    )}
${heading("Default app", "What opens at this organization's address. The hub, unless an admin picks another app.")}
${table(
  ["App", "State", ""],
  [
    [
      "<b>Hub</b>",
      org.defaultApp === null ? badge("Default", "green", true) : "",
      org.defaultApp === null ? "" : post(`${base}/default-app`, "Make default", { app: "" }),
    ],
    ...org.apps
      .filter((a) => a.live && a.slug !== "hub")
      .map((a) => [
        `<b>${escape(a.slug)}</b>`,
        org.defaultApp === a.slug ? badge("Default", "green", true) : "",
        org.defaultApp === a.slug
          ? ""
          : post(`${base}/default-app`, "Make default", { app: a.slug }),
      ]),
  ],
)}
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
)}`,
    "/settings/domains":
      () => `${heading("Places", "Where its members go. Every app signs in through the organization's address.")}
${places}
${soon("No domain of your own yet", "Each app has an address under this Organization's.", ["Your own domain, checked by a DNS record"])}`,
    "/settings/members": () => {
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
      return `<p class="fg-muted">Invite by mail: the link lets them in once, at this organization's address. Teams and roles are in Administration.</p>
<form method="post" action="${base}/invite" class="fg-b-row">
<input class="fg-input fg-grow" name="email" type="email" maxlength="255" placeholder="name@company.com" aria-label="Address to invite" required>
<select class="fg-select" name="role" aria-label="Role"><option value="member">Member</option><option value="admin">Admin</option></select>
${button("Invite", "primary")}</form>
${org.members.length === 0 ? empty("No member yet", "Join it yourself, or invite someone.") : members}
${invitations}`;
    },
    "/settings/mcp": () => {
      const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
      const connections =
        org.mcp.connections.length === 0
          ? empty("No connection", "Nobody has connected an AI client to this address yet.")
          : table(
              ["Member", "Client", "Connected", "Last used", ""],
              org.mcp.connections.map((c) => [
                escape(c.who),
                escape(c.client),
                `<span class="fg-faint">${day(c.created)}</span>`,
                `<span class="fg-faint">${c.used === 0 ? "never" : day(c.used)}</span>`,
                post(`${base}/mcp/disconnect`, "Disconnect", { connection: c.id }),
              ]),
            );
      const log =
        org.mcp.log.length === 0
          ? ""
          : `${heading("Lately", "The last calls through this address. Each app also keeps its own audit line.")}
${table(
  ["When", "Member", "What", "Detail"],
  org.mcp.log.map((l) => [
    `<span class="fg-faint">${day(l.at)}</span>`,
    escape(l.who),
    `<span class="fg-mono">${escape(l.op)}</span>`,
    `<span class="fg-faint">${escape(l.detail)}</span>`,
  ]),
)}`;
      return `${heading("Address", "Members connect an AI client (Claude, for example) here. It signs in as the member, with the member's rights.")}
${table(["", ""], [["<b>MCP address</b>", address(`${org.signIn}/mcp`)]])}
${heading("Tool list", "Code mode (the default) gives the client two tools, search and execute, which keeps its context small. The classic list gives one tool per operation of every app.")}
${table(
  ["Mode", "State", ""],
  [
    [
      "<b>Classic tool list</b>",
      org.mcp.classic ? badge("On", "green", true) : badge("Off"),
      post(`${base}/mcp/classic`, org.mcp.classic ? "Back to code mode" : "Turn on", {
        on: org.mcp.classic ? "off" : "on",
      }),
    ],
  ],
)}
${heading("Connections", "Disconnecting ends the client's access at once.")}
${connections}
${log}`;
    },
    "/settings/hosting": () =>
      soon("One server for this Organization", "Its limits show here once its apps run online.", [
        "Where its data lives",
        "The limits of its database, files and compute",
      ]),
    "/settings/data": () =>
      soon("No backup yet", "Backups start with the first app that keeps data online.", [
        "Restore to any point of the last 30 days",
        "A full export, whenever you want it",
      ]),
  };
  const [title, group] = SECTION_TITLES[section];
  const body = `${message?.error === undefined ? "" : notice("red", escape(message.error))}${message?.done === undefined ? "" : notice("green", escape(message.done))}
${section === "" ? "" : `${pageHeading(title)}\n${section === "/settings/members" ? join : ""}`}
${draw[section]()}`;
  return {
    status: message?.error === undefined ? 200 : 400,
    html: shell({
      title: section === "" ? org.name : `${title} · ${org.name}`,
      account,
      organizations,
      here: `${base}${section}`,
      crumbs: [[org.name, base], ...(group === undefined ? [] : [[group] as [string]]), [title]],
      actions:
        org.joined && org.forgeron
          ? link(`${org.signIn}/forgeron/start`, "Open", "primary")
          : link(`${org.signIn}/`, "Open its sign-in"),
      body,
      nonce,
      org,
    }),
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
    html: shell({
      title: "Not found",
      account,
      organizations,
      here: "",
      crumbs: [["Not found"]],
      body: empty(
        "No such organization",
        "It is not one of yours.",
        link("/", "Back to the overview"),
      ),
      nonce,
    }),
  };
}

// --- Builds: what a deploy of the Organization did, step by step ---

const STEP_LABELS: Record<string, string> = {
  upload: "Upload",
  "install-deps": "Install dependencies",
  analyze: "Analyze",
  build: "Build",
  seal: "Seal",
  check: "Check",
  migrate: "Migrate",
  install: "Install",
};

/** What a deploy shows in the list: where it is, in one line. */
export interface BuildSummary {
  id: string;
  app: string;
  state: Deploy["state"];
  version?: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

const FINAL_STATES = new Set<Deploy["state"]>(["live", "failed", "cancelled", "superseded"]);

/** Whether the page of this deploy still changes (and so reloads itself). */
const buildRuns = (state: Deploy["state"]) => !FINAL_STATES.has(state);

function stateBadge(state: Deploy["state"]): string {
  switch (state) {
    case "live":
      return badge("Live", "green", true);
    case "failed":
      return badge("Failed", "red", true);
    case "cancelled":
    case "superseded":
      return badge(state === "cancelled" ? "Cancelled" : "Replaced");
    case "waiting-seal":
      return badge("Waiting for the developer's seal", "amber", true);
    case "waiting-confirmation":
      return badge("Waiting for a confirmation", "amber", true);
    case "waiting-approval":
      return badge("Waiting for approval", "amber", true);
    case "uploading":
      return badge("Uploading", "blue", true);
    case "queued":
      return badge("Queued", "blue", true);
    case "building":
      return badge("Building", "blue", true);
    case "installing":
      return badge("Installing", "blue", true);
  }
}

/** 12 s, 1 min 05 s, 340 ms. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return `${Math.floor(seconds / 60)} min ${String(Math.round(seconds % 60)).padStart(2, "0")} s`;
}

const clock = (at: string) => at.slice(11, 19);
const ago = (at: string, now: number) => {
  const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
};

function buildsFrame(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  org: OrganizationView,
  nonce: string,
  title: string,
  body: string,
  crumbs: [string, string?][],
  status = 200,
): Rendered {
  const base = `/orgs/${org.handle}`;
  return {
    status,
    html: shell({
      title: `${title} · ${org.name}`,
      account,
      organizations,
      here: `${base}/builds`,
      crumbs: [[org.name, base], ...crumbs],
      body,
      nonce,
      org,
    }),
  };
}

/** The Builds of an Organization, newest first. */
export function buildsPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  org: OrganizationView,
  builds: BuildSummary[],
  nonce: string,
  now = Date.now(),
): Rendered {
  const base = `/orgs/${org.handle}/builds`;
  const body =
    builds.length === 0
      ? `${pageHeading("Builds", "Every deploy of this Organization, with its steps and logs.")}
${empty("No build yet", "An app deployed with <code>stackforge deploy</code> shows up here the moment it is uploaded: its steps, its logs and how long each took.")}`
      : `${pageHeading("Builds", "Every deploy of this Organization, with its steps and logs.")}
${table(
  ["App", "State", "Version", "When"],
  builds.map((b) => [
    `<a href="${base}/${escape(b.id)}"><b>${escape(b.app)}</b></a>`,
    `${stateBadge(b.state)}${b.error === undefined ? "" : `<br><span class="fg-faint">${escape(b.error)}</span>`}`,
    b.version === undefined ? '<span class="fg-faint">-</span>' : escape(b.version),
    `<span class="fg-muted">${escape(ago(b.createdAt, now))}</span>`,
  ]),
)}`;
  return buildsFrame(account, organizations, org, nonce, "Builds", body, [["Builds"]]);
}

/** One build: its steps (open while they run or when they failed), their logs and findings. */
export function buildPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  org: OrganizationView,
  detail: { deploy: Deploy; events: DeployEvent[] } | null,
  nonce: string,
  now = Date.now(),
): Rendered {
  const base = `/orgs/${org.handle}/builds`;
  if (detail === null)
    return buildsFrame(
      account,
      organizations,
      org,
      nonce,
      "Build",
      empty(
        "No such build",
        "This Organization has no build with this number.",
        link(base, "All builds"),
      ),
      [["Builds", base], ["Not found"]],
      404,
    );
  const { deploy, events } = detail;
  const running = buildRuns(deploy.state);
  const total = (running ? now : Date.parse(deploy.updatedAt)) - Date.parse(deploy.createdAt);
  const logs = events.filter((e) => e.type === "log");
  const findings = events.filter((e) => e.type === "diagnostics");
  const steps = deploy.steps.map((step) => {
    const lines = logs.filter((e) => e.step === step.name);
    const found = findings.filter((e) => e.step === step.name);
    const took =
      step.startedAt === undefined
        ? ""
        : duration(
            (step.endedAt === undefined ? now : Date.parse(step.endedAt)) -
              Date.parse(step.startedAt),
          );
    const led =
      step.state === "done"
        ? "success"
        : step.state === "failed"
          ? "danger"
          : step.state === "running"
            ? "current"
            : "idle";
    const open = step.state === "running" || step.state === "failed";
    const label = `${step.state === "skipped" ? "Skipped" : step.state === "pending" ? "Waiting" : ""}`;
    const content = [
      ...(found.length === 0
        ? []
        : found.flatMap((e) =>
            e.diagnostics.map((d) => {
              const where =
                d.location === null || d.location === undefined
                  ? ""
                  : ` ${escape(String(d.location.path))}${d.location.line === null || d.location.line === undefined ? "" : `:${d.location.line}`}`;
              return `<div class="fc-find"><b>${escape(d.code ?? d.rule)}</b> ${escape(d.severity)}${where}<br>${escape(d.message)}</div>`;
            }),
          )),
      lines.length === 0
        ? ""
        : `<pre class="fc-log">${lines.map((l) => `<span class="at">${escape(clock(l.at))}</span>${l.stream === "stderr" ? `<span class="err">${escape(l.line)}</span>` : escape(l.line)}`).join("\n")}</pre>`,
    ].join("");
    const head = `<span data-slot="led" class="fg-led fg-led-${led}" aria-hidden="true"></span><span class="fc-step-n">${escape(STEP_LABELS[step.name] ?? step.name)}</span><span class="fc-step-t">${escape(took === "" ? label : took)}</span>`;
    return content === ""
      ? `<div class="fc-step"><div class="fc-step-row" style="display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-4)">${head}</div></div>`
      : `<details class="fc-step"${open ? " open" : ""}><summary>${head}</summary>${content}</details>`;
  });
  const needs = deploy.needs;
  const waiting =
    deploy.state === "waiting-seal"
      ? notice(
          "amber",
          "Waiting for the developer to seal this build: <code>stackforge deploy</code> does it from their terminal.",
        )
      : deploy.state === "waiting-confirmation"
        ? notice(
            "amber",
            `Waiting for the developer to confirm ${needs?.confirm?.migrations.length ?? 0} destructive migration(s).`,
          )
        : deploy.state === "waiting-approval"
          ? notice(
              "amber",
              `Waiting for an admin to approve what this version adds: ${escape((needs?.approval?.added ?? []).join(", "))}.`,
            )
          : "";
  const failure =
    deploy.error === undefined
      ? ""
      : notice("red", `<b>${escape(deploy.error.code)}</b> ${escape(deploy.error.message)}`);
  const body = `<div class="fc-split"><div class="fg-b-col"><h2 class="fg-b-h2">${escape(deploy.app)}${deploy.version === undefined ? "" : ` <span class="fg-faint">${escape(deploy.version)}</span>`}</h2><span class="fc-meta">${stateBadge(deploy.state)}<span class="fg-faint">·</span>${escape(duration(total))}<span class="fg-faint">·</span>by ${escape(deploy.requestedBy.identity)}</span></div>${link(base, "All builds")}</div>
${failure}${waiting}
${facts([
  ["Kind", deploy.kind === "rollback" ? "Rollback" : "Deploy"],
  ["Started", escape(deploy.createdAt.replace("T", " ").replace("Z", " UTC"))],
  ["Distribution", escape(deploy.distribution)],
  ...(deploy.bundle === undefined
    ? []
    : [
        [
          "Bundle",
          `<span class="fg-mono">${escape(deploy.bundle.digest.slice(0, 19))}…</span>`,
        ] as [string, string],
      ]),
])}
${heading("Steps", running ? "This page refreshes every two seconds while the build runs." : undefined)}
${steps.join("\n")}`;
  const rendered = buildsFrame(account, organizations, org, nonce, `${deploy.app} build`, body, [
    ["Builds", base],
    [deploy.app],
  ]);
  // A running build reloads the page: the console serves no script.
  return running
    ? {
        ...rendered,
        html: rendered.html.replace("<title>", '<meta http-equiv="refresh" content="2">\n<title>'),
      }
    : rendered;
}
