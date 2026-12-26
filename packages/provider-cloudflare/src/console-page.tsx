/**
 * The console of `console.<domain>`, once signed in, laid out as the Forgeron Cloud prototype: the
 * kit's workspace frame (`WorkspaceShell`) with an icon beside every entry. At the account level
 * the sidebar has Overview, Organizations, Usage and Billing, then the Developer Program, then the
 * account; inside an Organization it has its Overview, Usage, Apps and Updates, then Operations
 * (Logs, Audit log, Support access), then its Settings. A section with nothing behind it yet says
 * so, and what it will hold.
 *
 * Every piece is a component of the kit installed in `packages/ui` (`@stackforge/ui`), rendered
 * on the server: no hand-written markup for what the kit draws. Same policy as the sign-in: no
 * script, forms only.
 */
import type { Region } from "./region.tsx";
import { HostingPage, type HostingData, type HostingTab } from "./console-hosting.tsx";
import { UpdatesPage } from "./console-updates.tsx";
import { UsagePage } from "./console-usage.tsx";
import {
  AppBody,
  DeveloperAppsBody,
  type ProfileEntry,
  ReviewBody,
  ReviewQueueBody,
  SubmissionBody,
  SubmissionsBody,
  type DeveloperView,
} from "./console-developer.tsx";
import type { PartnerRequest, Submission } from "./developer.ts";
import {
  Activity01Icon,
  Analytics01Icon,
  ArrowDown01Icon,
  Building03Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  CreditCardIcon,
  CustomerSupportIcon,
  FileSearchIcon,
  FingerPrintIcon,
  HistoryIcon,
  Home01Icon,
  Key01Icon,
  LockKeyholeIcon,
  Notification01Icon,
  Package02Icon,
  PackageProcess01Icon,
  PlusSignIcon,
  RefreshIcon,
  ServerStack01Icon,
  Settings01Icon,
  ShieldKeyIcon,
  Store03Icon,
  UserCircleIcon,
  UserMultiple02Icon,
  type IconDefinition,
} from "@forgeron/icons";
import type { Deploy, DeployEvent } from "@stackforge/contracts/deploy";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { Led } from "@stackforge/ui/led";
import { Logo } from "@stackforge/ui/logo";
import { Select } from "@stackforge/ui/select";
import { WorkspaceShell, type WorkspaceNavSection } from "@stackforge/ui/blocks/workspace";
import type { ReactNode } from "react";
import { CONSOLE_CSS } from "./console-css.ts";
import {
  CONSOLE_LAYOUT,
  Empty,
  Facts,
  Faint,
  Grid,
  Heading,
  LinkKey,
  Mono,
  Notice,
  Post,
  Stat,
  Stats,
  Tag,
  Who,
  doc,
} from "./console-ui.tsx";
import { Stamp, type StampName } from "./stamps.tsx";
import { FORGERON_ICON } from "./icon.ts";
import type { Rendered } from "./sign-in-page.tsx";

/** The signed-in account, as the console shows it. */
export interface ConsoleAccount {
  handle: string;
  name: string;
  email: string | null;
  devices: { id: string; name: string; used: number }[];
  /** Whether it reviews the Developer Program's submissions for Forgeron. */
  reviewer?: boolean;
}

export interface ConsoleOrganization {
  handle: string;
  name: string;
  /** Whether it set an icon of its own: its avatar is then that image. */
  icon?: boolean;
  /** Whether its owner hid its "Finish setting up" card, or skipped its setup. */
  setupHidden?: boolean;
  /** Where its servers are; absent, Europe. */
  region?: Region;
  /** When it was created, in seconds. */
  created?: number;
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
  /** Its recent builds, loaded for the Usage page only. */
  builds?: BuildSummary[];
  /** What its server reports, loaded for the Hosting pages only. */
  hosting?: HostingData;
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

/** The Stamp of an app: Forgeron's own have theirs, any other the Marketplace's. */
const APP_STAMPS: Record<string, StampName> = {
  [HUB_APP]: "hub",
  [ADMIN_APP]: "administration",
  "forgeron.tasks": "tasks",
  "forgeron.helpdesk": "support-agent",
  "forgeron.knowledge": "knowledge",
  "forgeron.people": "people",
  "forgeron.requests": "requests",
};
const appStamp = (app: string): StampName => APP_STAMPS[app] ?? "marketplace";

/** An Organization's avatar: its own icon where it set one, its letters otherwise. */
function OrgAvatar({ org }: { org: ConsoleOrganization }) {
  return (
    <Avatar
      name={org.name}
      size={22}
      variant="ink"
      {...(org.icon === true ? { src: `/orgs/${org.handle}/icon` } : {})}
    />
  );
}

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
        ...(account.reviewer === true
          ? [{ href: "/developer/review", label: "Review", icon: CheckmarkCircle02Icon }]
          : []),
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
        { href: `${base}/hosting`, label: "Hosting", icon: ServerStack01Icon },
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
        {
          href: `${base}/settings/members`,
          label: "Members",
          icon: UserMultiple02Icon,
          count: org.members.length,
        },
        { href: `${base}/settings/mcp`, label: "AI access (MCP)", icon: Key01Icon },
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
  actions?: ReactNode;
  body: ReactNode;
  nonce: string;
  /** Inside an Organization: its sidebar and its name on top. */
  org?: OrganizationView;
  /** Extra lines of the head (a page that reloads itself). */
  refresh?: boolean;
}

/**
 * The switcher of the sidebar: where one is, and on a click the other places to go. The browser's
 * own popover opens and closes it (Escape, a click outside), with no script.
 */
function Switcher({
  organizations,
  org,
}: {
  organizations: ConsoleOrganization[];
  org: OrganizationView | undefined;
}) {
  return (
    <div className="fg-ws-launch">
      <button type="button" className="fg-ws-switch" popoverTarget="fc-switch">
        {org === undefined ? <Logo variant="symbol" size={18} /> : <OrgAvatar org={org} />}
        <b>{org === undefined ? "Forgeron Cloud" : org.name}</b>
        <Icon icon={ArrowDown01Icon} size={12} variant="mono" />
      </button>
      <nav id="fc-switch" popover="auto" className="fg-ws-pop fc-switch-pop" aria-label="Go to">
        <a href="/" {...(org === undefined ? { "aria-current": "true" as const } : {})}>
          <Logo variant="symbol" size={18} />
          Your account
        </a>
        {organizations.map((o) => (
          <a
            key={o.handle}
            href={`/orgs/${o.handle}`}
            {...(o.handle === org?.handle ? { "aria-current": "true" as const } : {})}
          >
            <OrgAvatar org={o} />
            {o.name}
          </a>
        ))}
        <a href="/orgs">
          <Icon icon={ServerStack01Icon} size={12} variant="mono" />
          All organizations
        </a>
        <a href="/orgs/new">
          <Icon icon={PlusSignIcon} size={12} variant="mono" />
          New organization
        </a>
      </nav>
    </div>
  );
}

/**
 * The menu key of the title bar on a phone: the kit's shell opens its sidebar as a drawer from
 * `data-drawer`, which React would set in an app. The pages of the console run no React in the
 * browser, so these lines do, with the same ways out: Escape, the backdrop, the key again.
 */
const DRAWER_SCRIPT = `
const app = document.querySelector(".fg-ws-app");
const key = app?.querySelector(".fg-ws-menu");
const main = app?.querySelector(".fg-main");
if (app && key && main) {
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
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && app.dataset.drawer) set(false);
  });
  matchMedia("(min-width: 761px)").addEventListener("change", () => {
    if (app.dataset.drawer) set(false);
  });
}
`;

/** The frame of every console page: the kit's workspace shell, then the page in its column. */
function shell(frame: Frame): string {
  const { account, org, here } = frame;
  const nav = org === undefined ? accountNav(account, frame.organizations) : organizationNav(org);
  const sections: WorkspaceNavSection[] = nav.map((s) => ({
    ...(s.title === undefined ? {} : { title: s.title }),
    items: s.items.map((n) => ({
      label: n.label,
      href: n.href,
      icon: n.icon,
      ...(n.count ? { count: n.count } : {}),
      ...(n.href === here ? { current: true } : {}),
    })),
  }));
  const switcher = <Switcher organizations={frame.organizations} org={org} />;
  // The title bar says where one is inside the sidebar's own place: the switcher above already
  // names the Organization.
  const path = org !== undefined && frame.crumbs.length > 1 ? frame.crumbs.slice(1) : frame.crumbs;
  const crumbs = path.map(([label, href], i) =>
    i === path.length - 1 ? (
      <b key={i}>{label}</b>
    ) : href === undefined ? (
      // The kit draws the separator after a link; a group has no page, so no link.
      <span key={i} className="fg-muted">
        {`${label}\u00a0/\u00a0`}
      </span>
    ) : (
      <a key={i} href={href}>
        {label}
      </a>
    ),
  );
  return doc(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        {frame.refresh === true ? <meta httpEquiv="refresh" content="2" /> : null}
        <link rel="icon" href={FORGERON_ICON} />
        <title>{`${frame.title} · Forgeron Cloud`}</title>
        <style
          nonce={frame.nonce}
          dangerouslySetInnerHTML={{ __html: CONSOLE_CSS + CONSOLE_LAYOUT }}
        />
      </head>
      <body>
        <WorkspaceShell
          label="Console"
          switcher={switcher}
          nav={sections}
          account={
            <a
              className="fg-ws-acct fg-ws-acct-wide"
              href="/account"
              aria-label={`${account.name}: account`}
            >
              <Avatar name={account.name} size={20} />
              <span className="fg-ws-acct-n">
                {account.name} <span className="fg-faint">@{account.handle}</span>
              </span>
            </a>
          }
          title={crumbs}
          {...(frame.actions === undefined ? {} : { actions: frame.actions })}
        >
          <div className="fg-members">
            <div className="fg-members-in">{frame.body}</div>
          </div>
        </WorkspaceShell>
        <script nonce={frame.nonce} dangerouslySetInnerHTML={{ __html: DRAWER_SCRIPT }} />
      </body>
    </html>,
  );
}

/** Why no app is live yet, said as it is. */
const BUILDS_NOTE = (
  <>
    Apps come from the Marketplace, or from a terminal with{" "}
    <code className="fg-mono">stackforge deploy</code>: each build, with its steps and logs, is in
    Builds.
  </>
);

const PageHeading = ({ title, line }: { title: string; line?: ReactNode }) => (
  <Heading level={2} title={title} {...(line === undefined ? {} : { line })} />
);

/** A section with nothing behind it yet: says so, and what it will hold. */
const Soon = ({
  stamp,
  title,
  text,
  holds = [],
}: {
  stamp?: StampName;
  title: string;
  text: ReactNode;
  holds?: ReactNode[];
}) => <Empty title={title} text={text} holds={holds} {...(stamp === undefined ? {} : { stamp })} />;

const Code = ({ children }: { children: ReactNode }) => <code className="fg-mono">{children}</code>;

const NEW_ORG_ACTION = <LinkKey href="/orgs/new">New organization</LinkKey>;

function OrganizationsTable({
  organizations,
  domain,
}: {
  organizations: ConsoleOrganization[];
  domain: string;
}) {
  return (
    <Grid
      head={["Organization", "Address", ""]}
      rows={organizations.map((o) => [
        <div className="fg-b-row" key="o">
          <OrgAvatar org={o} />
          <a href={`/orgs/${o.handle}`}>
            <b>{o.name}</b>
          </a>
        </div>,
        <a className="fg-mono" href={`https://${o.handle}.${domain}/`} key="a">
          {o.handle}.{domain}
        </a>,
        <LinkKey href={`/orgs/${o.handle}`} key="l">
          Open
        </LinkKey>,
      ])}
    />
  );
}

/** The console's first page: the Organizations at a glance, or how to make the first. */
export function overviewPage(
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  domain: string,
  nonce: string,
): Rendered {
  const first = organizations[0];
  const Step = ({
    n,
    done,
    title,
    line,
    action,
  }: {
    n: number;
    done: boolean;
    title: string;
    line: ReactNode;
    action?: ReactNode;
  }) => (
    <div className="fc-todo">
      <span className="fc-todo-n">{n}</span>
      <div>
        <b>{title}</b>
        <div className="fg-muted">{line}</div>
      </div>
      {done ? <Tag tone="green">Done</Tag> : action}
    </div>
  );
  const next = (
    <>
      <Heading title="Getting started" />
      <div className="fg-frame">
        <div className="fc-steps">
          <Step
            n={1}
            done
            title="Your Forgeron account"
            line="A passkey and a checked work email."
          />
          <Step
            n={2}
            done={first !== undefined}
            title="An Organization"
            line="Its members sign in at its own address, and its apps live beside it."
            action={
              <LinkKey href="/orgs/new" variant="primary">
                Create
              </LinkKey>
            }
          />
          <Step
            n={3}
            done={false}
            title="Its first apps"
            line="The hub, Administration, then the apps of your teams."
            action={<Tag tone="amber">Waits for Builds</Tag>}
          />
          <Step
            n={4}
            done={account.devices.length > 0}
            title="A terminal for developers"
            line={
              <>
                <Code>stackforge login</Code> lets a terminal deploy and seal apps as you.
              </>
            }
            action={<LinkKey href="/developer/keys">See how</LinkKey>}
          />
        </div>
      </div>
    </>
  );
  const body =
    organizations.length === 0 ? (
      <>
        <Heading
          title={`Welcome, ${account.name}`}
          line="Your account is ready. Next: the organization your apps and members belong to."
        />
        <Empty
          title="No organization yet"
          text="Create one: its members sign in at its own address, and its apps live beside it."
          action={
            <LinkKey href="/orgs/new" variant="primary">
              Create an organization
            </LinkKey>
          }
        />
        {next}
      </>
    ) : (
      <>
        <PageHeading
          title={`Welcome, ${account.name}`}
          line="Your Organizations, what they cost and what waits for you."
        />
        <Stats>
          <Stat
            label="Organizations"
            value={String(organizations.length)}
            hint="Each on its own server"
            href="/orgs"
          />
          <Stat label="This month" value="0 €" hint="Nothing is billed yet" href="/billing" />
          <Stat
            label="Terminals"
            value={String(account.devices.length)}
            hint={
              <>
                Signed in with <Code>stackforge login</Code>
              </>
            }
            href="/developer/keys"
          />
        </Stats>
        <Heading
          title="Your organizations"
          line="Open one to see its apps, invite members and manage them."
        />
        <OrganizationsTable organizations={organizations} domain={domain} />
        {next}
      </>
    );
  return {
    status: 200,
    html: shell({
      title: "Overview",
      account,
      organizations,
      here: "/",
      crumbs: [["Overview"]],
      actions: NEW_ORG_ACTION,
      body,
      nonce,
    }),
  };
}

/** The sections of the account level, each with its title and how it is drawn. */
const ACCOUNT_SECTIONS: Record<
  string,
  {
    title: string;
    group?: string;
    sub?: ReactNode;
    draw: (
      account: ConsoleAccount,
      organizations: ConsoleOrganization[],
      domain: string,
    ) => ReactNode;
  }
> = {
  "/orgs": {
    title: "Organizations",
    sub: "Each Organization is one server: its members, its apps, its data.",
    draw: (_, organizations, domain) =>
      organizations.length === 0 ? (
        <Empty
          title="No organization yet"
          text="Create one: its members sign in at its own address, and its apps live beside it."
          action={
            <LinkKey href="/orgs/new" variant="primary">
              Create an organization
            </LinkKey>
          }
        />
      ) : (
        <OrganizationsTable organizations={organizations} domain={domain} />
      ),
  },
  "/usage": {
    title: "Usage",
    sub: "What your Organizations use, month by month.",
    draw: () => (
      <Soon
        stamp="usage"
        title="Nothing counted yet"
        text="No app runs online yet, so there is nothing to count."
        holds={[
          "Requests, compute and storage of each Organization",
          "Files and backups",
          "AI tokens through the AI Gateway, by app and by model",
          "A monthly cap per Organization, and alerts before it",
        ]}
      />
    ),
  },
  "/billing": {
    title: "Billing",
    sub: "Billing profiles, the payment method and invoices.",
    draw: () => (
      <Soon
        stamp="billing"
        title="Nothing is billed"
        text="Forgeron Cloud bills nothing for now: no card is asked."
        holds={[
          "Billing profiles, each paying for one or more Organizations",
          "The payment method and the billing address",
          "Invoices, month by month, as PDF",
        ]}
      />
    ),
  },
  "/developer/builds": {
    title: "Builds",
    group: "Developer Program",
    sub: "Forgeron Cloud builds and seals each version of your apps.",
    draw: () => (
      <Soon
        stamp="builds"
        title="No build yet"
        text={BUILDS_NOTE}
        holds={[
          "Each build with its steps, its checks and its log",
          "The permissions a version adds, before it goes out",
        ]}
      />
    ),
  },
  "/developer/trust": {
    title: "Trust",
    group: "Developer Program",
    sub: "Who you are to the Organizations that install your apps.",
    draw: () => (
      <Soon
        stamp="trust"
        title="Nothing sealed yet"
        text="Every version is sealed when it is built: the first seal shows here."
        holds={[
          "The seals of your versions and the public seal log",
          "Your Identity and its certificates",
        ]}
      />
    ),
  },
  "/developer/permissions": {
    title: "Permissions",
    group: "Developer Program",
    sub: "What an app may ask for, at three levels.",
    draw: () => (
      <>
        <Grid
          head={["Level", "Who grants it"]}
          rows={[
            [<b key="1">Standard</b>, "Granted at install: the admin sees it in the list."],
            [<b key="2">Sensitive</b>, "Shown to the admin with your reason, who agrees or not."],
            [<b key="3">System</b>, "Granted by Forgeron to one app identifier, after a review."],
          ]}
        />
        <Soon
          stamp="requests"
          title="No request yet"
          text="Asking for a system permission comes with Submissions."
        />
      </>
    ),
  },
  "/developer/keys": {
    title: "Keys and CI",
    group: "Developer Program",
    sub: (
      <>
        The terminals signed in with <Code>stackforge login</Code>: they deploy and seal apps as
        you. The console needs none.
      </>
    ),
    draw: (account) => (
      <>
        {account.devices.length === 0 ? (
          <Empty
            title="No device"
            text={
              <>
                Developers who deploy from a terminal run <Code>stackforge login</Code> and approve
                it here.
              </>
            }
          />
        ) : (
          <Grid
            head={["Device", "Last used", ""]}
            rows={account.devices.map((d) => [
              <b key="n">{d.name}</b>,
              <Faint key="u">{new Date(d.used * 1000).toISOString().slice(0, 10)}</Faint>,
              <Post
                key="r"
                action="/devices/revoke"
                label="Sign it out"
                fields={{ device: d.id }}
              />,
            ])}
          />
        )}
        <Heading title="Service keys" line="For a CI that deploys without a person." />
        <Soon title="Not open yet" text="Service keys come with deploys from CI." />
      </>
    ),
  },
  "/developer/team": {
    title: "Developers",
    group: "Developer Program",
    sub: "The people who publish apps with you.",
    draw: (account) => (
      <>
        <Grid
          head={["Developer", "Role"]}
          rows={[
            [
              <Who key="w" name={account.name} line={`@${account.handle}`} />,
              <Tag key="t" tone="blue">
                Owner
              </Tag>,
            ],
          ]}
        />
        <Soon
          stamp="people"
          title="Only you for now"
          text="Inviting other developers comes with the Developer Program."
        />
      </>
    ),
  },
  "/developer/verification": {
    title: "Verification",
    group: "Developer Program",
    sub: "Prove the company behind your apps.",
    draw: () => (
      <Soon
        stamp="trust"
        title="Not verified"
        text="Verification is not open yet."
        holds={["The company, by its registration number", "Its domain, by a DNS record"]}
      />
    ),
  },
  "/account": {
    title: "Profile",
    group: "Account",
    draw: (account) => (
      <Grid
        head={["", ""]}
        rows={[
          [<b key="a">Full name</b>, account.name],
          [<b key="b">Username</b>, `@${account.handle}`],
          [
            <b key="c">Work email</b>,
            account.email === null ? (
              <Faint>None</Faint>
            ) : (
              <>
                {account.email} <Tag tone="green">Checked</Tag>
              </>
            ),
          ],
        ]}
      />
    ),
  },
  "/account/security": {
    title: "Sign-in and security",
    group: "Account",
    sub: "How you sign in to Forgeron Cloud.",
    draw: (account) => (
      <>
        <Grid
          head={["Method", "State"]}
          rows={[
            [
              <b key="p">Passkey</b>,
              <Tag key="a" tone="green" dot>
                On
              </Tag>,
            ],
            [
              <b key="m">Code by mail</b>,
              account.email === null ? (
                <Tag>Off</Tag>
              ) : (
                <Tag tone="green" dot>
                  On
                </Tag>
              ),
            ],
          ]}
        />
        <Heading
          title="Terminals"
          line={
            <>
              Devices signed in with <Code>stackforge login</Code> are in Keys and CI.
            </>
          }
        />
        <div className="fg-b-row">
          <LinkKey href="/developer/keys">Open Keys and CI</LinkKey>
          <Post action="/sign-out" label="Sign out" variant="secondary" />
        </div>
      </>
    ),
  },
  "/account/notifications": {
    title: "Notifications",
    group: "Account",
    sub: "What Forgeron Cloud tells you, and how.",
    draw: () => (
      <Soon
        title="Mail only"
        text="For now Forgeron Cloud only mails what you ask for: codes and invitations."
        holds={["Builds, submissions and decisions", "Usage alerts and invoices"]}
      />
    ),
  },
  "/account/activity": {
    title: "Activity",
    group: "Account",
    sub: "What was done with your account.",
    draw: () => (
      <Soon
        title="Not recorded here yet"
        text="Each Organization keeps its own audit log."
        holds={[
          "Sign-ins, devices approved and signed out",
          "Organizations created, deploys and rollbacks",
        ]}
      />
    ),
  },
};

/** A page of the account level other than the overview, or null when there is none. */
/** What a Developer Program page shows, by its path. */
export type DeveloperPage =
  | { kind: "apps"; view: DeveloperView }
  | {
      kind: "app";
      app: ProfileEntry;
      organizations: { handle: string; name: string }[];
      origin: string;
      error?: string;
    }
  | { kind: "submissions"; view: DeveloperView }
  | { kind: "submission"; submission: Submission }
  | { kind: "review"; waiting: Submission[]; decided: Submission[]; partners: PartnerRequest[] }
  | { kind: "reviewing"; submission: Submission; error?: string };

/** A page of the Developer Program: Apps, Submissions, one submission, the review queue. */
export function developerPage(
  page: DeveloperPage,
  account: ConsoleAccount,
  organizations: ConsoleOrganization[],
  nonce: string,
): Rendered {
  const group = "Developer Program";
  const frame = (
    title: string,
    here: string,
    crumbs: [string, string?][],
    body: ReactNode,
    line?: ReactNode,
    refresh = false,
  ): Rendered => ({
    status: 200,
    html: shell({
      title,
      account,
      organizations,
      here,
      crumbs: [[group], ...crumbs],
      body: (
        <>
          <PageHeading title={title} {...(line === undefined ? {} : { line })} />
          {body}
        </>
      ),
      nonce,
      ...(refresh ? { refresh: true } : {}),
    }),
  });
  const moving = (s: Submission) => s.state === "uploading" || s.state === "building";
  switch (page.kind) {
    case "apps":
      return frame(
        page.view.developer === null ? "Join the Developer Program" : "Apps",
        "/developer/apps",
        [["Apps"]],
        <DeveloperAppsBody view={page.view} />,
        page.view.developer === null
          ? "Publish apps in the Marketplace of Forgeron Cloud, for every Organization."
          : "The apps you publish, each under its reserved identifier.",
      );
    case "app":
      return frame(
        page.app.releases[0]?.about.name || page.app.app,
        "/developer/apps",
        [["Apps", "/developer/apps"], [page.app.app]],
        <AppBody
          app={page.app}
          organizations={page.organizations}
          origin={page.origin}
          {...(page.error === undefined ? {} : { error: page.error })}
        />,
      );
    case "submissions":
      return frame(
        "Submissions",
        "/developer/submissions",
        [["Submissions"]],
        <SubmissionsBody view={page.view} />,
        "Each publication on your profile and each Marketplace request, with its decision.",
        page.view.submissions.some(moving),
      );
    case "submission":
      return frame(
        `${page.submission.app} ${page.submission.version ?? ""}`.trim(),
        "/developer/submissions",
        [["Submissions", "/developer/submissions"], [page.submission.id]],
        <SubmissionBody s={page.submission} />,
        undefined,
        moving(page.submission),
      );
    case "review":
      return frame(
        "Review",
        "/developer/review",
        [["Review"]],
        <ReviewQueueBody waiting={page.waiting} decided={page.decided} partners={page.partners} />,
        "The versions developers asked the Marketplace for, waiting for a decision.",
      );
    case "reviewing":
      return frame(
        `${page.submission.app} ${page.submission.version ?? ""}`.trim(),
        "/developer/review",
        [["Review", "/developer/review"], [page.submission.id]],
        <ReviewBody
          s={page.submission}
          {...(page.error === undefined ? {} : { error: page.error })}
        />,
      );
  }
}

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
      ...(path === "/orgs" ? { actions: NEW_ORG_ACTION } : {}),
      body: (
        <>
          <PageHeading
            title={section.title}
            {...(section.sub === undefined ? {} : { line: section.sub })}
          />
          {section.draw(account, organizations, domain)}
        </>
      ),
      nonce,
    }),
  };
}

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
  "/settings/members",
  "/settings/mcp",
  "/hosting",
  "/hosting/apps",
  "/hosting/domains",
  "/hosting/backups",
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
  "/settings/members": ["Members", "Settings"],
  "/settings/mcp": ["AI access (MCP)", "Settings"],
  "/hosting": ["Hosting"],
  "/hosting/apps": ["Apps", "Hosting"],
  "/hosting/domains": ["Domains", "Hosting"],
  "/hosting/backups": ["Backups", "Hosting"],
};

/** The tab of the Hosting page a section is. */
const HOSTING_SECTIONS: Partial<Record<OrganizationSection, HostingTab>> = {
  "/hosting": "overview",
  "/hosting/apps": "apps",
  "/hosting/domains": "domains",
  "/hosting/backups": "backups",
};

const when = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const stamp = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");

/** The path of the title bar of a Hosting page: its tab, and the app under Apps. */
function hostingCrumbs(
  org: OrganizationView,
  section: OrganizationSection,
  tab: HostingTab,
): [string, string?][] {
  const base = `/orgs/${org.handle}`;
  const found = org.hosting?.app;
  if (tab === "apps" && found !== undefined)
    return [
      [org.name, base],
      ["Hosting", `${base}/hosting`],
      ["Apps", `${base}/hosting/apps`],
      [found.facts?.live?.name ?? found.slug],
    ];
  return section === "/hosting"
    ? [[org.name, base], ["Hosting"]]
    : [[org.name, base], ["Hosting", `${base}/hosting`], [SECTION_TITLES[section][0]]];
}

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
  const State = ({ app }: { app: OrganizationView["apps"][number] | undefined }) =>
    app === undefined ? (
      <Tag>Not installed</Tag>
    ) : app.live ? (
      <Tag tone="green" dot>
        {app.version === null ? "Live" : `Live · ${app.version}`}
      </Tag>
    ) : (
      <Tag tone="amber">{app.pending ? "Waiting for approval" : "Waiting for a version"}</Tag>
    );
  const Address = ({ url }: { url: string }) => (
    <a className="fg-mono" href={url}>
      {new URL(url).host}
    </a>
  );
  const Role = ({ isAdmin }: { isAdmin: boolean }) =>
    isAdmin ? <Tag tone="blue">Admin</Tag> : <Tag>Member</Tag>;
  const me = org.members.find((m) => m.email === account.email);
  const join = org.joined ? null : (
    <>
      <Notice tone="blue">
        <b>You are not in {org.name} yet.</b> Join it as its admin with your Forgeron account (
        {account.email ?? "your address"}): then you sign in to its apps with it.
      </Notice>
      <Post action={`${base}/join`} label="Join as admin" variant="primary" />
    </>
  );
  const appsTable =
    apps.length === 0 && hub === undefined && admin === undefined ? (
      <Empty stamp="marketplace" title="No app yet" text={BUILDS_NOTE} />
    ) : (
      <>
        <ul className="fc-list">
          {[
            ...(hub === undefined ? [] : [{ app: hub, name: "Hub", system: true }]),
            ...(admin === undefined ? [] : [{ app: admin, name: "Administration", system: true }]),
            ...apps.map((a) => ({ app: a, name: a.app, system: false })),
          ].map(({ app, name, system }) => (
            <li key={app.app}>
              <Stamp name={appStamp(app.app)} size={28} />
              <span className="fc-list-main">
                <span className="fc-inline">
                  <b>{name}</b>
                  {system ? <Tag>System</Tag> : null}
                </span>
                <Address url={app.url} />
              </span>
              <State app={app} />
            </li>
          ))}
        </ul>
        <p className="fg-muted">{BUILDS_NOTE}</p>
      </>
    );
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
    org.setupHidden === true || left.length === 0 ? null : (
      <section>
        <div className="fc-sec-head">
          <div className="fg-b-col">
            <h3 className="fg-b-h3">Finish setting up {org.name}</h3>
            <p className="fg-muted">
              {checklist.length - left.length} of {checklist.length} done. Each step takes a minute.
            </p>
          </div>
          <Post action={`${base}/setup/hide`} label="Hide" />
        </div>
        <ul className="fc-list">
          {checklist.map((c) => (
            <li key={c.label} {...(c.done ? { className: "fc-finish-done" } : {})}>
              <Icon icon={c.done ? CheckmarkCircle02Icon : CircleIcon} size={12} variant="mono" />
              <span className="fc-finish-t">{c.label}</span>
              {c.done || c.step === null ? null : (
                <LinkKey href={`${base}/setup?step=${c.step}`}>Start</LinkKey>
              )}
            </li>
          ))}
        </ul>
      </section>
    );

  const tab = HOSTING_SECTIONS[section];
  const hostingBody =
    tab === undefined || org.hosting === undefined ? null : (
      <HostingPage org={org} data={org.hosting} tab={tab} now={Date.now()} />
    );
  const draw: Record<OrganizationSection, () => ReactNode> = {
    "": () => (
      <>
        <div className="fc-head">
          <Avatar
            name={org.name}
            size={36}
            variant="ink"
            {...(org.icon === true ? { src: `${base}/icon` } : {})}
          />
          <div className="fg-b-col">
            <h2 className="fg-b-h2">{org.name}</h2>
            <span className="fc-meta">
              <Led tone="success" />
              Running
              <span className="fg-faint">·</span>
              <Mono>{new URL(org.signIn).host}</Mono>
            </span>
          </div>
        </div>
        {join}
        {setupCard}
        <Stats>
          <Stat
            label="Apps"
            value={String(apps.length)}
            hint={apps.length === 0 ? "None live yet" : `${apps.filter((a) => a.live).length} live`}
            href={`${base}/apps`}
          />
          <Stat
            label="Members"
            value={String(active)}
            hint={`${org.invitations.length} invitation${org.invitations.length === 1 ? "" : "s"} waiting`}
            href={`${base}/settings/members`}
          />
          <Stat
            label="This month"
            value="0 €"
            hint="Nothing is billed yet"
            href={`${base}/usage`}
          />
        </Stats>
        <Facts
          items={[
            ["Address", <Address key="a" url={`${org.signIn}/`} />],
            ["Hub", <State key="h" app={hub} />],
            ["Administration", <State key="m" app={admin} />],
            ["Sign-in", `Passkey, code by mail${org.forgeron ? ", Forgeron account" : ""}`],
            ["Your role", me === undefined ? "Not a member" : me.admin ? "Admin" : "Member"],
            ["Support access", "Closed"],
          ]}
        />
        <div className="fc-split">
          <h3 className="fg-b-h3">Apps</h3>
          <a className="fg-muted" href={`${base}/apps`}>
            All apps
          </a>
        </div>
        {appsTable}
      </>
    ),
    "/usage": () => <UsagePage org={org} builds={org.builds ?? []} now={Date.now()} />,
    "/apps": () => appsTable,
    "/updates": () => (
      <UpdatesPage
        apps={org.apps}
        adminUrl={admin === undefined ? null : `${admin.url.replace(/\/$/, "")}/`}
      />
    ),
    "/logs": () => (
      <Soon
        stamp="logs"
        title="No log yet"
        text="Logs start with the first app that runs online."
        holds={[
          "Every request of every app, with its status and duration",
          "Filters by app, member and level, and a live view",
        ]}
      />
    ),
    "/audit": () => (
      <>
        <Soon
          stamp="audit"
          title="In Administration for now"
          text="The Organization's server keeps a chained audit log: who did what, in which app. Administration shows it."
        />
        {admin === undefined ? null : (
          <div className="fg-b-row">
            <LinkKey href={`${admin.url.replace(/\/$/, "")}/audit`}>Open the audit log</LinkKey>
          </div>
        )}
      </>
    ),
    "/support": () => (
      <Soon
        stamp="support-agent"
        title="Closed"
        text="Forgeron support cannot see this Organization."
        holds={[
          "Open a time-limited access for a support case, with its scopes",
          "Every action of support, in the audit log",
        ]}
      />
    ),
    "/settings": () => (
      <>
        <Grid
          head={["", ""]}
          rows={[
            [<b key="a">Name</b>, org.name],
            [<b key="b">Handle</b>, <Mono key="h">{org.handle}</Mono>],
            [<b key="c">Address</b>, <Address key="d" url={`${org.signIn}/`} />],
            [
              <b key="e">Icon</b>,
              <div key="f">
                <div className="fg-b-row">
                  <OrgAvatar org={org} />
                  <form
                    method="post"
                    action={`${base}/icon`}
                    encType="multipart/form-data"
                    className="fg-b-row"
                  >
                    <input
                      type="file"
                      name="icon"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      aria-label="Icon"
                      required
                    />
                    <Button type="submit" size="sm">
                      Upload
                    </Button>
                  </form>
                  {org.icon === true ? (
                    <Post action={`${base}/icon/remove`} label="Remove" />
                  ) : null}
                </div>
                <p className="fg-field-hint">
                  Shown beside the name and as the tab icon of its address and of its apps. PNG,
                  JPEG, WebP or SVG, 256 KB at most.
                </p>
              </div>,
            ],
          ]}
        />
        <Heading
          title="Default app"
          line="What opens at this organization's address. The hub, unless an admin picks another app."
        />
        <Grid
          head={["App", "State", ""]}
          rows={[
            [
              <b key="n">Hub</b>,
              org.defaultApp === null ? (
                <Tag tone="green" dot>
                  Default
                </Tag>
              ) : (
                ""
              ),
              org.defaultApp === null ? (
                ""
              ) : (
                <Post action={`${base}/default-app`} label="Make default" fields={{ app: "" }} />
              ),
            ],
            ...org.apps
              .filter((a) => a.live && a.slug !== "hub")
              .map((a) => [
                <b key="n">{a.slug}</b>,
                org.defaultApp === a.slug ? (
                  <Tag tone="green" dot>
                    Default
                  </Tag>
                ) : (
                  ""
                ),
                org.defaultApp === a.slug ? (
                  ""
                ) : (
                  <Post
                    action={`${base}/default-app`}
                    label="Make default"
                    fields={{ app: a.slug }}
                  />
                ),
              ]),
          ]}
        />
        <Heading
          title="Sign-in methods"
          line="How members prove who they are at this organization's address. Passkeys and codes by mail are always on."
        />
        <Grid
          head={["Method", "State", ""]}
          rows={[
            [
              <span key="m">
                <b>Forgeron account</b>
                <br />
                <Faint>
                  Members sign in with their Forgeron Cloud account. Only members and people invited
                  get in.
                </Faint>
              </span>,
              org.forgeron ? (
                <Tag tone="green" dot>
                  On
                </Tag>
              ) : (
                <Tag>Off</Tag>
              ),
              <Post
                key="p"
                action={`${base}/methods/forgeron`}
                label={org.forgeron ? "Turn off" : "Turn on"}
                fields={{ on: org.forgeron ? "off" : "on" }}
              />,
            ],
          ]}
        />
      </>
    ),
    "/settings/members": () => (
      <>
        <p className="fg-muted">
          Invite by mail: the link lets them in once, at this organization's address. Teams and
          roles are in Administration.
        </p>
        <form method="post" action={`${base}/invite`} className="fg-b-row">
          <Input
            className="fg-grow"
            name="email"
            type="email"
            maxLength={255}
            placeholder="name@company.com"
            aria-label="Address to invite"
            required
          />
          <Select
            name="role"
            aria-label="Role"
            options={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
          />
          <Button type="submit" size="sm" variant="primary">
            Invite
          </Button>
        </form>
        {org.members.length === 0 ? (
          <Empty stamp="people" title="No member yet" text="Join it yourself, or invite someone." />
        ) : (
          <Grid
            head={["Member", "Role", "State", "Forgeron account", ""]}
            rows={org.members.map((m) => [
              <Who key="w" name={m.name === "" ? m.email : m.name} line={m.email} />,
              <Role key="r" isAdmin={m.admin} />,
              m.disabled ? (
                <Tag key="s" tone="red">
                  Disabled
                </Tag>
              ) : (
                <Tag key="s" tone="green" dot>
                  Active
                </Tag>
              ),
              m.linked ? (
                <Tag key="l" tone="blue">
                  Linked
                </Tag>
              ) : (
                <Faint key="l">Not linked</Faint>
              ),
              m.email === account.email ? (
                <Faint key="y">You</Faint>
              ) : (
                <Post
                  key="p"
                  action={`${base}/members/${m.disabled ? "enable" : "disable"}`}
                  label={m.disabled ? "Enable" : "Disable"}
                  fields={{ person: m.id }}
                />
              ),
            ])}
          />
        )}
        {org.invitations.length === 0 ? null : (
          <>
            <Heading title="Invitations waiting" line="Each link works once, for seven days." />
            <Grid
              head={["Address", "Role", "Expires", ""]}
              rows={org.invitations.map((i) => [
                <Who key="w" name={i.email} line="Invited" />,
                <Role key="r" isAdmin={i.admin} />,
                <Faint key="e">{when(i.expires)}</Faint>,
                <Post
                  key="p"
                  action={`${base}/invitations/revoke`}
                  label="Withdraw"
                  fields={{ invitation: i.id }}
                />,
              ])}
            />
          </>
        )}
      </>
    ),
    "/settings/mcp": () => (
      <>
        <Heading
          title="Address"
          line="Members connect an AI client (Claude, for example) here. It signs in as the member, with the member's rights."
        />
        <Grid
          head={["", ""]}
          rows={[[<b key="a">MCP address</b>, <Address key="b" url={`${org.signIn}/mcp`} />]]}
        />
        <Heading
          title="Tool list"
          line="Code mode (the default) gives the client two tools, search and execute, which keeps its context small. The classic list gives one tool per operation of every app."
        />
        <Grid
          head={["Mode", "State", ""]}
          rows={[
            [
              <b key="m">Classic tool list</b>,
              org.mcp.classic ? (
                <Tag tone="green" dot>
                  On
                </Tag>
              ) : (
                <Tag>Off</Tag>
              ),
              <Post
                key="p"
                action={`${base}/mcp/classic`}
                label={org.mcp.classic ? "Back to code mode" : "Turn on"}
                fields={{ on: org.mcp.classic ? "off" : "on" }}
              />,
            ],
          ]}
        />
        <Heading title="Connections" line="Disconnecting ends the client's access at once." />
        {org.mcp.connections.length === 0 ? (
          <Empty
            title="No connection"
            text="Nobody has connected an AI client to this address yet."
          />
        ) : (
          <Grid
            head={["Member", "Client", "Connected", "Last used", ""]}
            rows={org.mcp.connections.map((c) => [
              c.who,
              c.client,
              <Faint key="c">{stamp(c.created)}</Faint>,
              <Faint key="u">{c.used === 0 ? "never" : stamp(c.used)}</Faint>,
              <Post
                key="p"
                action={`${base}/mcp/disconnect`}
                label="Disconnect"
                fields={{ connection: c.id }}
              />,
            ])}
          />
        )}
        {org.mcp.log.length === 0 ? null : (
          <>
            <Heading
              title="Lately"
              line="The last calls through this address. Each app also keeps its own audit line."
            />
            <Grid
              head={["When", "Member", "What", "Detail"]}
              rows={org.mcp.log.map((l) => [
                <Faint key="w">{stamp(l.at)}</Faint>,
                l.who,
                <Mono key="o">{l.op}</Mono>,
                <Faint key="d">{l.detail}</Faint>,
              ])}
            />
          </>
        )}
      </>
    ),
    "/hosting": () => hostingBody,
    "/hosting/apps": () => hostingBody,
    "/hosting/domains": () => hostingBody,
    "/hosting/backups": () => hostingBody,
  };
  const [title, group] = SECTION_TITLES[section];
  const body = (
    <>
      {message?.error === undefined ? null : <Notice tone="red">{message.error}</Notice>}
      {message?.done === undefined ? null : <Notice tone="green">{message.done}</Notice>}
      {section === "" || tab !== undefined ? null : (
        <>
          <PageHeading title={title} />
          {section === "/settings/members" ? join : null}
        </>
      )}
      {draw[section]()}
    </>
  );
  return {
    status: message?.error === undefined ? 200 : 400,
    html: shell({
      title: section === "" ? org.name : `${title} · ${org.name}`,
      account,
      organizations,
      here: tab === undefined ? `${base}${section}` : `${base}/hosting`,
      crumbs:
        tab === undefined
          ? [[org.name, base], ...(group === undefined ? [] : [[group] as [string]]), [title]]
          : hostingCrumbs(org, section, tab),
      actions:
        org.joined && org.forgeron ? (
          <LinkKey href={`${org.signIn}/forgeron/start`} variant="primary">
            Open
          </LinkKey>
        ) : (
          <LinkKey href={`${org.signIn}/`}>Open its sign-in</LinkKey>
        ),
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
      body: (
        <Empty
          stamp="page-not-found"
          title="No such organization"
          text="It is not one of yours."
          action={<LinkKey href="/">Back to the overview</LinkKey>}
        />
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

function StateTag({ state }: { state: Deploy["state"] }) {
  switch (state) {
    case "live":
      return (
        <Tag tone="green" dot>
          Live
        </Tag>
      );
    case "failed":
      return (
        <Tag tone="red" dot>
          Failed
        </Tag>
      );
    case "cancelled":
      return <Tag>Cancelled</Tag>;
    case "superseded":
      return <Tag>Replaced</Tag>;
    case "waiting-seal":
      return (
        <Tag tone="amber" dot>
          Waiting for the developer's seal
        </Tag>
      );
    case "waiting-confirmation":
      return (
        <Tag tone="amber" dot>
          Waiting for a confirmation
        </Tag>
      );
    case "waiting-approval":
      return (
        <Tag tone="amber" dot>
          Waiting for approval
        </Tag>
      );
    case "uploading":
      return (
        <Tag tone="blue" dot>
          Uploading
        </Tag>
      );
    case "queued":
      return (
        <Tag tone="blue" dot>
          Queued
        </Tag>
      );
    case "building":
      return (
        <Tag tone="blue" dot>
          Building
        </Tag>
      );
    case "installing":
      return (
        <Tag tone="blue" dot>
          Installing
        </Tag>
      );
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
  body: ReactNode,
  crumbs: [string, string?][],
  status = 200,
  refresh = false,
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
      refresh,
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
  const body = (
    <>
      <PageHeading
        title="Builds"
        line="Every deploy of this Organization, with its steps and logs."
      />
      {builds.length === 0 ? (
        <Empty
          stamp="builds"
          title="No build yet"
          text={
            <>
              An app deployed with <Code>stackforge deploy</Code> shows up here the moment it is
              uploaded: its steps, its logs and how long each took.
            </>
          }
        />
      ) : (
        <Grid
          head={["App", "State", "Version", "When"]}
          rows={builds.map((b) => [
            <a key="a" href={`${base}/${b.id}`}>
              <b>{b.app}</b>
            </a>,
            <span key="s">
              <StateTag state={b.state} />
              {b.error === undefined ? null : (
                <>
                  <br />
                  <Faint>{b.error}</Faint>
                </>
              )}
            </span>,
            b.version === undefined ? <Faint key="v">-</Faint> : b.version,
            <span key="w" className="fg-muted">
              {ago(b.createdAt, now)}
            </span>,
          ])}
        />
      )}
    </>
  );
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
      <Empty
        stamp="page-not-found"
        title="No such build"
        text="This Organization has no build with this number."
        action={<LinkKey href={base}>All builds</LinkKey>}
      />,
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
            ? "accent"
            : "neutral";
    const open = step.state === "running" || step.state === "failed";
    const label = step.state === "skipped" ? "Skipped" : step.state === "pending" ? "Waiting" : "";
    const head = (
      <>
        <Led tone={led} />
        <span className="fc-step-n">{STEP_LABELS[step.name] ?? step.name}</span>
        <span className="fc-step-t">{took === "" ? label : took}</span>
      </>
    );
    const diagnostics = found.flatMap((e) =>
      e.diagnostics.map((d, i) => {
        const where =
          d.location === null || d.location === undefined
            ? ""
            : ` ${String(d.location.path)}${d.location.line === null || d.location.line === undefined ? "" : `:${d.location.line}`}`;
        return (
          <div className="fc-find" key={`${e.at}-${i}`}>
            <b>{d.code ?? d.rule}</b> {d.severity}
            {where}
            <br />
            {d.message}
          </div>
        );
      }),
    );
    const log =
      lines.length === 0 ? null : (
        <pre className="fc-log">
          {lines.map((l, i) => (
            <span key={i}>
              {i === 0 ? "" : "\n"}
              <span className="at">{clock(l.at)}</span>
              {l.stream === "stderr" ? <span className="err">{l.line}</span> : l.line}
            </span>
          ))}
        </pre>
      );
    return diagnostics.length === 0 && log === null ? (
      <div className="fc-step-row" key={step.name}>
        {head}
      </div>
    ) : (
      <details className="fc-step" key={step.name} {...(open ? { open: true } : {})}>
        <summary>{head}</summary>
        {diagnostics}
        {log}
      </details>
    );
  });
  const needs = deploy.needs;
  const waiting =
    deploy.state === "waiting-seal" ? (
      <Notice tone="amber">
        Waiting for the developer to seal this build: <Code>stackforge deploy</Code> does it from
        their terminal.
      </Notice>
    ) : deploy.state === "waiting-confirmation" ? (
      <Notice tone="amber">
        Waiting for the developer to confirm {needs?.confirm?.migrations.length ?? 0} destructive
        migration(s).
      </Notice>
    ) : deploy.state === "waiting-approval" ? (
      <Notice tone="amber">
        Waiting for an admin to approve what this version adds:{" "}
        {(needs?.approval?.added ?? []).join(", ")}.
      </Notice>
    ) : null;
  const failure =
    deploy.error === undefined ? null : (
      <Notice tone="red">
        <b>{deploy.error.code}</b> {deploy.error.message}
      </Notice>
    );
  const body = (
    <div className="fc-build">
      <div className="fc-split">
        <div className="fg-b-col">
          <h2 className="fg-b-h2">
            {deploy.app}
            {deploy.version === undefined ? null : (
              <>
                {" "}
                <Faint>{deploy.version}</Faint>
              </>
            )}
          </h2>
          <span className="fc-meta">
            <StateTag state={deploy.state} />
            <span className="fg-faint">·</span>
            {duration(total)}
            <span className="fg-faint">·</span>by {deploy.requestedBy.identity}
          </span>
        </div>
        <LinkKey href={base}>All builds</LinkKey>
      </div>
      {failure}
      {waiting}
      <Facts
        items={[
          ["Kind", deploy.kind === "rollback" ? "Rollback" : "Deploy"],
          ["Started", deploy.createdAt.replace("T", " ").replace("Z", " UTC")],
          ["Distribution", deploy.distribution],
          ...(deploy.bundle === undefined
            ? []
            : [
                ["Bundle", <Mono key="b">{deploy.bundle.digest.slice(0, 19)}…</Mono>] as [
                  string,
                  ReactNode,
                ],
              ]),
        ]}
      />
      <Heading
        title="Steps"
        {...(running
          ? { line: "This page refreshes every two seconds while the build runs." }
          : {})}
      />
      <div className="fg-frame">
        <div className="fc-steps">{steps}</div>
      </div>
    </div>
  );
  // A running build reloads the page: the console serves no script.
  return buildsFrame(
    account,
    organizations,
    org,
    nonce,
    `${deploy.app} build`,
    body,
    [["Builds", base], [deploy.app]],
    200,
    running,
  );
}
