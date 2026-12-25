/**
 * The frame of every page of the console: the kit's workspace shell, with the menu of the account
 * or of one Organization, the switcher between them, the search, and the bar that says where one
 * is. The pages are HTML drawn on the server: links and forms, which work without a script. One
 * small script, under the page's nonce, adds what a browser cannot do alone: the menu of a phone,
 * the search, copying, the light or dark choice, and dates in the person's own time.
 */
import {
  Activity01Icon,
  Analytics01Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Building03Icon,
  CreditCardIcon,
  FileSearchIcon,
  Home01Icon,
  Key01Icon,
  Logout01Icon,
  PackageProcess01Icon,
  PlusSignIcon,
  Search01Icon,
  SentIcon,
  ServerStack01Icon,
  Settings01Icon,
  Shield01Icon,
  SparklesIcon,
  Store03Icon,
  UserCircleIcon,
  UserMultiple02Icon,
  type IconDefinition,
} from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Segmented, SegmentedItem } from "@stackforge/ui/controls";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { WorkspaceFoot, WorkspaceShell } from "@stackforge/ui/blocks/workspace";
import type { ReactNode } from "react";

import { CONSOLE_CSS } from "./console-css.ts";
import { appName, appStamp } from "./console-facts.ts";
import { CONSOLE_LAYOUT } from "./console-layout.ts";
import type { ConsoleAccount, Here, OrganizationView } from "./console-model.ts";
import { Empty, Ic, LinkKey, OrgAvatar, Page, doc } from "./console-ui.tsx";
import { FORGERON_ICON } from "./icon.ts";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

interface NavItem {
  href: string;
  label: string;
  icon: IconDefinition;
}
type Nav = { title?: string; items: NavItem[] }[];

const accountNav = (account: ConsoleAccount): Nav => [
  {
    items: [
      { href: "/", label: "Organizations", icon: Building03Icon },
      { href: "/billing", label: "Billing", icon: CreditCardIcon },
      { href: "/account", label: "Profile", icon: UserCircleIcon },
    ],
  },
  {
    title: "Developer Program",
    items: [
      { href: "/developer/apps", label: "Your apps", icon: Store03Icon },
      { href: "/developer/submissions", label: "Submissions", icon: SentIcon },
      { href: "/developer/publisher", label: "Publisher", icon: Shield01Icon },
      { href: "/developer/keys", label: "Keys", icon: Key01Icon },
    ],
  },
  ...(account.reviewer === true
    ? [
        {
          title: "Forgeron",
          items: [{ href: "/developer/review", label: "Review", icon: Activity01Icon }],
        },
      ]
    : []),
];

/** `People` holds what Administration takes over, page by page. */
function organizationNav(handle: string): Nav {
  const base = `/orgs/${handle}`;
  return [
    {
      items: [
        { href: base, label: "Overview", icon: Home01Icon },
        { href: `${base}/apps`, label: "Apps", icon: Store03Icon },
        { href: `${base}/hosting`, label: "Hosting", icon: ServerStack01Icon },
        { href: `${base}/builds`, label: "Builds", icon: PackageProcess01Icon },
        { href: `${base}/logs`, label: "Logs", icon: FileSearchIcon },
        { href: `${base}/usage`, label: "Usage", icon: Analytics01Icon },
        { href: `${base}/settings`, label: "Settings", icon: Settings01Icon },
      ],
    },
    {
      title: "People",
      items: [
        { href: `${base}/settings/members`, label: "Members", icon: UserMultiple02Icon },
        { href: `${base}/settings/mcp`, label: "AI access", icon: SparklesIcon },
      ],
    },
  ];
}

/**
 * Where one is, and on a click the other places to go. The browser's own popover opens and closes
 * it (Escape, a click outside), with no script.
 */
function Switcher({ here, org }: { here: Here; org: OrganizationView | undefined }) {
  const on = (is: boolean) => (is ? { "aria-current": "true" as const } : {});
  return (
    <>
      <button type="button" className="fg-ws-switch" popoverTarget="fc-switch">
        {org === undefined ? (
          <Icon icon={UserCircleIcon} size={16} variant="mono" />
        ) : (
          <OrgAvatar org={org} />
        )}
        <b>{org === undefined ? "Your account" : org.name}</b>
        <Ic icon={ArrowDown01Icon} />
      </button>
      <nav id="fc-switch" popover="auto" className="fg-pop fg-ws-panel fc-panel" aria-label="Go to">
        {here.organizations.map((o) => (
          <a
            key={o.handle}
            className="fg-ws-item"
            href={`/orgs/${o.handle}`}
            {...on(o.handle === org?.handle)}
          >
            <OrgAvatar org={o} />
            {o.name}
          </a>
        ))}
        <a className="fg-ws-item" href="/orgs/new">
          <Ic icon={PlusSignIcon} />
          New organization
        </a>
        <a className="fg-ws-item fc-gap" href="/" {...on(org === undefined)}>
          <Ic icon={UserCircleIcon} />
          Your account
        </a>
      </nav>
    </>
  );
}

/** The person, at the foot of the menu as in every app: their account, the theme, sign out. */
function Person({ account }: { account: Here["account"] }) {
  return (
    <WorkspaceFoot>
      <button
        type="button"
        className="fg-ws-acct fg-ws-acct-wide"
        popoverTarget="fc-person"
        aria-label={`${account.name}, your account`}
      >
        <Avatar name={account.name} size={20} />
        <span className="fg-ws-acct-n">{account.name}</span>
      </button>
      <div
        id="fc-person"
        popover="auto"
        className="fg-pop fg-ws-panel fc-panel fc-person"
        aria-label="Your account"
      >
        <div className="fg-ws-acct-h">
          <Avatar name={account.name} size={32} />
          <span>
            <b>{account.name}</b>
            <span>{account.email ?? `@${account.handle}`}</span>
          </span>
        </div>
        <a className="fg-ws-item" href="/account">
          <Ic icon={UserCircleIcon} />
          Your profile
        </a>
        <div className="fg-ws-item fg-ws-item-set" data-themes="" hidden>
          Theme
          <Segmented size="sm" label="Theme">
            <SegmentedItem value="light">Light</SegmentedItem>
            <SegmentedItem value="dark">Dark</SegmentedItem>
          </Segmented>
        </div>
        <form method="post" action="/sign-out">
          <button type="submit" className="fg-ws-item">
            <Ic icon={Logout01Icon} />
            Sign out
          </button>
        </form>
      </div>
    </WorkspaceFoot>
  );
}

/** The search: every page, app and Organization one can go to, filtered as one types. */
function Find({ here, nav, org }: { here: Here; nav: Nav; org: OrganizationView | undefined }) {
  const groups: { label: string; items: { href: string; label: string; mark: ReactNode }[] }[] = [
    {
      label: "Pages",
      items: nav.flatMap((s) =>
        s.items.map((i) => ({ href: i.href, label: i.label, mark: <Ic icon={i.icon} /> })),
      ),
    },
    {
      label: "Apps",
      items: (org?.apps ?? []).map((a) => ({
        href: `/orgs/${org?.handle ?? ""}/apps/${a.slug}`,
        label: appName(a.app, a.slug),
        mark: <Stamp name={appStamp(a.app)} size={16} />,
      })),
    },
    {
      label: "Organizations",
      items: here.organizations.map((o) => ({
        href: `/orgs/${o.handle}`,
        label: o.name,
        mark: <Ic icon={Building03Icon} />,
      })),
    },
  ].filter((g) => g.items.length > 0);
  return (
    <dialog className="fg-dialog fg-cmd-dialog fc-find" aria-label="Search">
      <div className="fg-palette-head">
        <Icon icon={Search01Icon} size={12} variant="mono" className="fg-palette-glass" />
        <input
          className="fg-palette-input"
          type="text"
          placeholder="Go to a page, an app, an organization"
          aria-label="Search"
          autoComplete="off"
          autoFocus
        />
      </div>
      <div className="fg-palette-list">
        {groups.map((g) => (
          <section key={g.label} aria-label={g.label}>
            <div className="fg-palette-group">{g.label}</div>
            {g.items.map((i) => (
              <a key={i.href} className="fg-pop-row fg-palette-row" href={i.href}>
                {i.mark}
                <span className="fg-pop-label">{i.label}</span>
              </a>
            ))}
          </section>
        ))}
        <div className="fg-palette-empty" hidden>
          Nothing by that name.
        </div>
      </div>
    </dialog>
  );
}

/** Before the first paint: the light or dark the person chose here, else their system's. */
export const THEME_SCRIPT = `try{const t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}`;

const SCRIPT = `
const all = (s, in_ = document) => [...in_.querySelectorAll(s)];
const root = document.documentElement;
for (const key of all("[data-copy]")) {
  key.hidden = false;
  key.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(key.dataset.copy); } catch { return; }
    const label = key.getAttribute("aria-label");
    key.dataset.copied = "";
    key.setAttribute("aria-label", "Copied");
    setTimeout(() => { delete key.dataset.copied; key.setAttribute("aria-label", label); }, 1500);
  });
}
for (const time of all("time[data-local]")) {
  const at = new Date(time.dateTime);
  time.textContent = at.toLocaleString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    ...(time.dataset.local === "time" ? { second: "2-digit" } : { month: "short", day: "numeric" }) });
}
for (const row of all("[data-themes]")) {
  row.hidden = false;
  const themes = ["light", "dark"], keys = all("button", row);
  const show = () => {
    const now = root.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    keys.forEach((key, i) => {
      key.setAttribute("aria-pressed", String(themes[i] === now));
      key.toggleAttribute("data-pressed", themes[i] === now);
    });
  };
  keys.forEach((key, i) => key.addEventListener("click", () => {
    root.dataset.theme = themes[i];
    try { localStorage.setItem("theme", themes[i]); } catch {}
    show();
  }));
  show();
}
for (const form of all("form[data-send-on-change]")) form.addEventListener("change", () => form.requestSubmit());
const find = document.querySelector(".fc-find");
const box = find.querySelector("input");
const rows = all("a", find);
const seen = () => rows.filter((r) => !r.hidden);
const light = (row) => {
  for (const r of rows) r.toggleAttribute("data-highlighted", r === row);
  row?.scrollIntoView({ block: "nearest" });
};
const filter = () => {
  const words = box.value.trim().toLowerCase();
  for (const r of rows) r.hidden = !r.textContent.toLowerCase().includes(words);
  for (const s of all("section", find)) s.hidden = all("a", s).every((r) => r.hidden);
  find.querySelector(".fg-palette-empty").hidden = seen().length > 0;
  light(seen()[0]);
};
const search = () => { if (find.open) return; box.value = ""; filter(); find.showModal(); };
for (const key of all("[data-find-key]")) { key.hidden = false; key.addEventListener("click", search); }
box.addEventListener("input", filter);
find.addEventListener("click", (e) => { if (e.target === find) find.close(); });
find.addEventListener("keydown", (e) => {
  const list = seen(), at = list.findIndex((r) => r.hasAttribute("data-highlighted"));
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    light(list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]);
  } else if (e.key === "Enter" && e.target === box) list[at]?.click();
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); search(); }
});
const app = document.querySelector(".fg-ws-app");
const key = app?.querySelector(".fg-ws-menu");
const main = app?.querySelector(".fg-main");
if (key && main) {
  const scrim = document.createElement("button");
  scrim.type = "button";
  scrim.className = "fg-ws-scrim";
  scrim.tabIndex = -1;
  scrim.setAttribute("aria-label", "Close the menu");
  app.querySelector(".fg-side")?.after(scrim);
  const set = (open) => {
    if (open) app.dataset.drawer = "open"; else delete app.dataset.drawer;
    key.setAttribute("aria-expanded", String(open));
    main.inert = open;
    if (open) app.querySelector(".fg-side a, .fg-side button")?.focus(); else key.focus();
  };
  key.addEventListener("click", () => set(true));
  scrim.addEventListener("click", () => set(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && app.dataset.drawer) set(false); });
  matchMedia("(min-width: 761px)").addEventListener("change", () => { if (app.dataset.drawer) set(false); });
}
`;

/** The start of every document of the console. */
export const Head = ({
  title,
  nonce,
  css,
  icon = FORGERON_ICON,
  refresh,
}: {
  title: string;
  nonce: string;
  css: string;
  icon?: string;
  /** Seconds after which the page loads itself again. */
  refresh?: number;
}) => (
  <head>
    <meta charSet="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="same-origin" />
    {refresh === undefined ? null : <meta httpEquiv="refresh" content={String(refresh)} />}
    <link rel="icon" href={icon} />
    <title>{title}</title>
    <style nonce={nonce} dangerouslySetInnerHTML={{ __html: css }} />
    <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
  </head>
);

export interface Frame {
  /** The entry of the menu that is lit, by its address. */
  at: string;
  /** What comes before the title in the bar. */
  crumbs?: { label: string; href: string }[];
  title: string;
  /** The views of the page, beside its title. */
  views?: ReactNode;
  actions?: ReactNode;
  /** The page fills the sheet and scrolls by itself. */
  full?: boolean;
  refresh?: number;
  status?: number;
  children: ReactNode;
}

/** A page of the console, at the account's level or, with `org`, inside an Organization. */
export function shell(here: Here, org: OrganizationView | undefined, frame: Frame): Rendered {
  const { account } = here;
  const nav = org === undefined ? accountNav(account) : organizationNav(org.handle);
  const crumbs = frame.crumbs ?? [];
  const back = crumbs.at(-1);
  return {
    status: frame.status ?? 200,
    html: doc(
      <html lang="en">
        <Head
          title={[frame.title, ...(org === undefined ? [] : [org.name]), "Forgeron Cloud"].join(
            " · ",
          )}
          nonce={here.nonce}
          css={CONSOLE_CSS + CONSOLE_LAYOUT}
          {...(frame.refresh === undefined ? {} : { refresh: frame.refresh })}
        />
        <body>
          <WorkspaceShell
            label="Console"
            switcher={<Switcher here={here} org={org} />}
            tools={
              <IconButton
                type="button"
                icon={Search01Icon}
                label="Search"
                data-find-key=""
                hidden
              />
            }
            nav={nav.map((s) => ({
              ...(s.title === undefined ? {} : { title: s.title }),
              items: s.items.map((n) => ({
                ...n,
                ...(n.href === frame.at ? { current: true } : {}),
              })),
            }))}
            account={<Person account={account} />}
            title={
              <>
                {back === undefined ? null : (
                  <a className="fc-back" href={back.href} aria-label={`Back to ${back.label}`}>
                    <Ic icon={ArrowLeft01Icon} />
                  </a>
                )}
                {crumbs.map((c) => (
                  <a key={c.href} className="fc-crumb" href={c.href}>
                    {c.label}
                  </a>
                ))}
                <h1 className="fc-title">{frame.title}</h1>
                {frame.views}
              </>
            }
            {...(frame.actions === undefined ? {} : { actions: frame.actions })}
            {...(frame.full === true ? { bodyClassName: "fc-full" } : {})}
          >
            {frame.children}
          </WorkspaceShell>
          <Find here={here} nav={nav} org={org} />
          <script nonce={here.nonce} type="module" dangerouslySetInnerHTML={{ __html: SCRIPT }} />
        </body>
      </html>,
    ),
  };
}

/** Nothing at this address, or nothing one may see: the same answer for both. */
export const notFoundPage = (
  here: Here,
  org: OrganizationView | undefined,
  what: { title: string; text: string; back: { label: string; href: string }; at?: string },
): Rendered =>
  shell(here, org, {
    at: what.at ?? "",
    title: "Not found",
    status: 404,
    children: (
      <Page>
        <Empty
          stamp="page-not-found"
          title={what.title}
          text={what.text}
          action={<LinkKey href={what.back.href}>{what.back.label}</LinkKey>}
        />
      </Page>
    ),
  });

export const unknownOrganizationPage = (here: Here): Rendered =>
  notFoundPage(here, undefined, {
    title: "No such organization",
    text: "It is not one of yours.",
    back: { label: "Your organizations", href: "/" },
  });
