/**
 * The Hosting pages of an Organization: where its server is and what it keeps, its apps, its
 * addresses, its backups; then how one app runs, from what reaches it to what it uses. They show
 * what the server reports and nothing else: a box of the map is a link to `?item=<id>`.
 */
import {
  ArrowRight01Icon,
  Clock01Icon,
  Database01Icon,
  Folder01Icon,
  Globe02Icon,
  Key01Icon,
  Link01Icon,
  RefreshIcon,
  Shield01Icon,
  SparklesIcon,
  type IconDefinition,
} from "@forgeron/icons";
import type { QuotaView } from "@stackforge/contracts/host-api";
import type { BadgeTone } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { Select } from "@stackforge/ui/select";
import { Status } from "@stackforge/ui/status";
import type { ReactNode } from "react";

import { BACKUP_DAYS, nextBackupAt } from "./backup.ts";
import {
  HUB_APP,
  appAddress,
  appName,
  appStamp,
  bytesOf,
  count,
  hostOf,
  plural,
  storedOf,
  type AppFactsView,
  type HostingFactsView,
} from "./console-facts.ts";
import { busiestOf, totalsOf, type AppMetrics } from "./console-metrics.ts";
import type { Message, OrgHere } from "./console-model.ts";
import { notFoundPage, shell } from "./console-shell.tsx";
import {
  Copy,
  Empty,
  Facts,
  Ic,
  Line,
  LinkKey,
  List,
  Mono,
  More,
  Page,
  Pills,
  Post,
  Rows,
  Running,
  Said,
  Sect,
  State,
  When,
  type Fact,
} from "./console-ui.tsx";
import type { DomainView } from "./own-domains.ts";
import { REGIONS } from "./region.ts";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

const TABS = [
  ["overview", "Overview"],
  ["apps", "Apps"],
  ["domains", "Domains"],
  ["backups", "Backups"],
] as const;
export type HostingTab = (typeof TABS)[number][0];

export interface HostingData {
  facts: HostingFactsView;
  /** The last 24 hours, app by app. */
  day: AppMetrics[];
  /** The Organization's own domains, read for their view. */
  domains?: DomainView[];
  /** Whether a domain can be connected here. */
  takesDomains?: boolean;
}

const Arrow = () => (
  <span className="fc-arrow" aria-hidden="true">
    <Icon icon={ArrowRight01Icon} size={16} variant="mono" />
  </span>
);

const Column = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="fc-map-c">
    <h3>{title}</h3>
    {children}
  </section>
);

const Node = ({
  mark,
  title,
  end,
  facts,
}: {
  mark: ReactNode;
  title: ReactNode;
  end?: ReactNode;
  facts: Fact[];
}) => (
  <div className="fc-node">
    <header>
      {mark}
      {title}
      {end === undefined ? null : <span className="fc-end">{end}</span>}
    </header>
    <Facts items={facts} />
  </div>
);

export function hostingPage(
  here: OrgHere,
  tab: HostingTab,
  data: HostingData,
  message?: Message,
): Rendered {
  const { org } = here;
  const base = `/orgs/${org.handle}/hosting`;
  const Body = { overview: Overview, apps: Apps, domains: Domains, backups: Backups }[tab];
  return shell(here, org, {
    at: base,
    title: "Hosting",
    ...(message?.error === undefined ? {} : { status: 400 }),
    views: (
      <Pills
        label="Hosting"
        items={TABS.map(([id, label]) => ({
          href: id === "overview" ? base : `${base}/${id}`,
          label,
          on: id === tab,
        }))}
      />
    ),
    children: (
      <Page>
        <Said message={message} />
        <Body here={here} data={data} />
      </Page>
    ),
  });
}

interface TabProps {
  here: OrgHere;
  data: HostingData;
}

const nameIn = (here: OrgHere, slug: string) => {
  const app = here.org.apps.find((a) => a.slug === slug);
  return app?.app === undefined ? slug : appName(app.app, slug);
};

function Overview({ here, data }: TabProps) {
  const { org, now } = here;
  const { facts, day } = data;
  const region = REGIONS[org.region ?? "eu"];
  const stored = storedOf(facts);
  const last = facts.backups[0];
  const { runs, errors } = totalsOf(day);
  const busiest = busiestOf(day);
  const median = busiest?.metrics?.total.p50 ?? null;
  const first = org.defaultApp === null ? "Hub" : nameIn(here, org.defaultApp);
  const kept = facts.apps
    .map((a) => ({ ...a, bytes: a.database ?? 0 }))
    .filter((a) => a.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes);
  const most = kept[0]?.bytes ?? 1;
  return (
    <>
      <div className="fc-map">
        <Column title="Addresses">
          <Node
            mark={<Ic icon={Globe02Icon} />}
            title={<Mono>{hostOf(org.signIn)}</Mono>}
            facts={[
              ["Opens", first],
              ["Certificate", "Included"],
            ]}
          />
        </Column>
        <Arrow />
        <Column title="Organization server">
          <Node
            mark={<Stamp name={region.id === "eu" ? "europe" : "nothing-here"} size={20} />}
            title={<b>{region.label}</b>}
            end={<Status tone="success" label="Running" />}
            facts={[
              ["Apps", String(org.apps.length)],
              ...(day.some((a) => a.metrics !== null)
                ? ([
                    ["Requests and jobs, 24 h", count(runs)],
                    ["Errors, 24 h", count(errors)],
                  ] as Fact[])
                : []),
              ...(busiest === undefined || median === null
                ? []
                : ([
                    [`Median, ${appName(busiest.app, busiest.slug)}`, `${Math.round(median)} ms`],
                  ] as Fact[])),
              ["Databases", bytesOf(stored.databases)],
              ["Files", stored.files === 0 ? "None" : bytesOf(stored.files)],
              ["Its own records", bytesOf(stored.server)],
            ]}
          />
        </Column>
        <Arrow />
        <Column title="Backups">
          <Node
            mark={<Stamp name="backups" size={20} />}
            title={<b>Every night</b>}
            facts={[
              ["Last", last === undefined ? "None yet" : <When key="l" at={last.at} now={now} />],
              ["Next", <When key="n" at={nextBackupAt(org.handle, now)} now={now} />],
              ["Kept", `${BACKUP_DAYS} days`],
              ["Encrypted", "Yes"],
            ]}
          />
        </Column>
      </div>
      {kept.length === 0 ? null : (
        <Sect
          title="Databases by app"
          action={<More href={`/orgs/${org.handle}/hosting/apps`}>Apps</More>}
        >
          <div className="fc-bars">
            {kept.map((a) => (
              <div key={a.app}>
                <span>{appName(a.app, a.slug)}</span>
                <i style={{ width: `${(a.bytes / most) * 100}%` }} />
                <span className="fc-num">{bytesOf(a.bytes)}</span>
              </div>
            ))}
          </div>
        </Sect>
      )}
    </>
  );
}

/** A figure of an app's day, or a word when its host did not answer. */
const Runs = ({ of, what }: { of: AppMetrics | undefined; what: "runs" | "errors" | "p50" }) => {
  const total = of?.metrics?.total;
  if (total === undefined) return <span className="fg-faint">Unknown</span>;
  if (what === "p50")
    return total.p50 === null ? (
      <span className="fg-faint">None</span>
    ) : (
      `${Math.round(total.p50)} ms`
    );
  return what === "errors" && total.errors > 0 ? (
    <span className="fc-bad">{count(total.errors)}</span>
  ) : (
    count(total[what])
  );
};

function Apps({ here, data }: TabProps) {
  const { org } = here;
  if (org.apps.length === 0)
    return (
      <Empty
        stamp="marketplace"
        title="No app yet"
        text="Each app runs apart from the others, with its own database and files."
        action={
          <LinkKey href={`/orgs/${org.handle}/setup?step=apps`}>Choose the first apps</LinkKey>
        }
      />
    );
  return (
    <Rows
      label="Apps on the server"
      columns={[
        { label: "App" },
        { label: "Version", wide: true },
        { label: "Database", end: true },
        { label: "Files", end: true, wide: true },
        { label: "Requests, 24 h", end: true },
        { label: "Errors", end: true, wide: true },
        { label: "Median", end: true, wide: true },
      ]}
      rows={org.apps.map((a) => {
        const kept = data.facts.apps.find((f) => f.app === a.app);
        const day = data.day.find((d) => d.app === a.app);
        return {
          key: a.app,
          href: `/orgs/${org.handle}/hosting/apps/${a.slug}`,
          mark: <Stamp name={appStamp(a.app)} size={20} />,
          name: appName(a.app, a.slug),
          cells: [
            <Running key="v" app={a} />,
            bytesOf(kept?.database ?? null),
            kept?.files === 0 ? (
              <span className="fg-faint">None</span>
            ) : (
              bytesOf(kept?.files ?? null)
            ),
            <Runs key="r" of={day} what="runs" />,
            <Runs key="e" of={day} what="errors" />,
            <Runs key="m" of={day} what="p50" />,
          ],
        };
      })}
    />
  );
}

const DOMAIN_STATES: Record<DomainView["state"], [tone: BadgeTone, label: string]> = {
  waiting: ["warning", "Waiting for its DNS record"],
  checking: ["warning", "Making its certificate"],
  live: ["success", "Connected"],
  broken: ["danger", "Not answering"],
};

/** One domain of the Organization's own: where it stands, and what it still needs. */
function OwnDomain({
  here,
  domain,
  alone,
}: {
  here: OrgHere;
  domain: DomainView;
  /** Whether it is the only one of its app. */
  alone: boolean;
}) {
  const { org, now } = here;
  const { host, state, reason, checkedAt } = domain;
  const [tone, label] = DOMAIN_STATES[state];
  const action = `/orgs/${org.handle}/domains`;
  const slug = org.apps.find((a) => a.app === domain.app)?.slug;
  return (
    <div className="fc-domain">
      <Line
        mark={<Stamp name={appStamp(domain.app)} size={20} />}
        title={<Mono>{host}</Mono>}
        sub={`Opens ${appName(domain.app, slug)}${domain.main && !alone ? ", at its main address" : ""}`}
        meta={<State tone={tone}>{label}</State>}
        end={
          <>
            {domain.main || state !== "live" ? null : (
              <Post action={`${action}/primary`} fields={{ host }} variant="ghost">
                Make main
              </Post>
            )}
            <Post action={`${action}/remove`} fields={{ host }} variant="ghost">
              Remove
            </Post>
          </>
        }
      />
      {state === "live" ? null : (
        <div className="fc-domain-dns">
          <p>
            {state === "checking"
              ? "The record is there. The certificate takes a few minutes."
              : "Add this record where the domain is managed. We look for it on our own, often at first."}
          </p>
          {state === "checking" ? null : (
            <Facts
              items={domain.dns.flatMap((d): Fact[] => [
                ["Type", <Mono key="t">{d.type}</Mono>],
                ["Name", <Copy key="n" value={d.name} />],
                ["Value", <Copy key="v" value={d.value} />],
              ])}
            />
          )}
          {reason === null ? null : <p className="fg-muted">{reason.replaceAll("`", "")}</p>}
          <span className="fc-row">
            <Post action={`${action}/check`} fields={{ host }}>
              Check now
            </Post>
            {checkedAt === null ? null : (
              <span className="fg-faint">
                Last looked at <When at={checkedAt} now={now} />
              </span>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

/** The domains the Organization brings; nothing while the platform takes none. */
function OwnDomains({ here, data }: TabProps) {
  const { org } = here;
  const { domains = [], takesDomains = false } = data;
  // Hub and Administration open at the Organization's own address only.
  const open = org.apps.filter(
    (a) => a.live && (data.facts.apps.find((f) => f.app === a.app)?.paths ?? []).length === 0,
  );
  if (domains.length === 0 && !takesDomains) return null;
  return (
    <Sect title="Your own domains" line="An app can also answer at an address of your company.">
      {domains.length === 0 ? null : (
        <List>
          {domains.map((d) => (
            <OwnDomain
              key={d.host}
              here={here}
              domain={d}
              alone={domains.filter((o) => o.app === d.app).length === 1}
            />
          ))}
        </List>
      )}
      {!takesDomains || open.length === 0 ? null : (
        <form method="post" action={`/orgs/${org.handle}/domains/add`} className="fc-row">
          <Input
            name="host"
            maxLength={253}
            placeholder="support.example.com"
            aria-label="Domain to connect"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
          <Select
            name="app"
            aria-label="App it opens"
            options={open.map((a) => ({ value: a.app, label: appName(a.app, a.slug) }))}
          />
          <Button type="submit" variant="primary">
            Connect
          </Button>
        </form>
      )}
    </Sect>
  );
}

function Domains({ here, data }: TabProps) {
  const { org } = here;
  return (
    <>
      <OwnDomains here={here} data={data} />
      <Sect title="Included addresses" line="Each app has its own, with its certificate.">
        <List>
          <Line
            mark={<Ic icon={Globe02Icon} />}
            title={org.name}
            end={<Copy value={`${org.signIn}/`} text={hostOf(org.signIn)} />}
          />
          {org.apps
            .filter((a) => a.app !== HUB_APP)
            .map((a) => {
              const { text, url } = appAddress(
                org,
                a,
                data.facts.apps.find((f) => f.app === a.app)?.paths,
              );
              return (
                <Line
                  key={a.app}
                  mark={<Stamp name={appStamp(a.app)} size={20} />}
                  title={appName(a.app, a.slug)}
                  end={<Copy value={url} text={text} />}
                />
              );
            })}
        </List>
      </Sect>
    </>
  );
}

function Backups({ here, data }: TabProps) {
  const { org, now } = here;
  const next = nextBackupAt(org.handle, now);
  if (data.facts.backups.length === 0)
    return (
      <Empty
        stamp="backups"
        title="The first backup runs tonight"
        text={`Every app and its files, each night, kept for ${BACKUP_DAYS} days in Europe.`}
      />
    );
  return (
    <Sect
      title={`Last ${plural(data.facts.backups.length, "backup")}`}
      line={
        <>
          Every night, kept {BACKUP_DAYS} days, encrypted with a key of this Organization only. The
          next one runs <When at={next} now={now} />.
        </>
      }
    >
      <Rows
        label="Backups"
        columns={[
          { label: "Backup" },
          { label: "Holds" },
          { label: "Files", end: true, wide: true },
          { label: "Size", end: true },
        ]}
        rows={data.facts.backups.map((b) => ({
          key: b.key,
          mark: <Status tone="success" label="" />,
          name: <When at={b.at} />,
          cells: [
            b.apps === null ? "Every app" : plural(b.apps.length, "app"),
            b.files === null ? (
              <span className="fg-faint">Not measured</span>
            ) : b.files === 0 ? (
              <span className="fg-faint">None</span>
            ) : (
              count(b.files)
            ),
            bytesOf(b.bytes),
          ],
        }))}
      />
    </Sect>
  );
}

// ---- how one app runs ----

/** A way into an app, or something it uses: a box of the map, and what it opens into. */
interface Item {
  id: string;
  icon: IconDefinition;
  title: string;
  /** Said in the box, beside the name. */
  count: string;
  facts: Fact[];
}

const WAYS: Record<string, string> = { web: "Web", api: "API", mcp: "AI", cli: "Terminal" };
const waysOf = (interfaces: readonly string[]) =>
  interfaces.length === 0 ? "Other apps only" : interfaces.map((w) => WAYS[w] ?? w).join(", ");

/** What the version that runs declares: its ways in, and what it uses. */
function itemsOf(
  live: NonNullable<AppFactsView["live"]>,
  sizes: AppFactsView["sizes"],
  address: { text: string; url: string },
): { ways: Item[]; uses: Item[] } {
  const { outline } = live;
  const uses = (kind: string) => live.resources.some((r) => r.kind === kind);
  const pages = outline?.pages ?? [];
  const actions = outline?.actions ?? [];
  const views = outline?.views ?? [];
  const handlers = outline?.handlers ?? [];
  const { provides, consumes } = live.bridges;
  const secrets = outline?.secrets ?? [];
  const personal = outline?.personSecrets ?? [];
  const timers = outline?.schedules ?? [];
  const permissions = Object.entries(live.permissions);
  const some = (is: boolean, item: Item): Item[] => (is ? [item] : []);
  return {
    ways: [
      {
        id: "pages",
        icon: Globe02Icon,
        title: "Pages",
        count: pages.length === 0 ? "" : String(pages.length),
        facts: [
          ["Address", <Mono key="a">{address.text}</Mono>],
          ...pages.map((p): Fact => [p.title, <Mono key={p.name}>{p.path}</Mono>]),
        ],
      },
      ...some(actions.length > 0, {
        id: "actions",
        icon: Link01Icon,
        title: "Actions",
        count: String(actions.length),
        facts: actions.map((a) => [a.name, waysOf(a.interfaces)]),
      }),
      ...some(views.length > 0, {
        id: "views",
        icon: SparklesIcon,
        title: "AI views",
        count: String(views.length),
        facts: views.map((v) => [v.title, v.kind]),
      }),
      ...some(live.crons.length > 0, {
        id: "jobs",
        icon: Clock01Icon,
        title: "Scheduled jobs",
        count: String(live.crons.length),
        facts: live.crons.map((c) => [
          c.name,
          <span key={c.name}>
            <Mono>{c.cron}</Mono> {c.timezone}
          </span>,
        ]),
      }),
      ...some(handlers.length + provides.length > 0, {
        id: "events",
        icon: RefreshIcon,
        title: "From other apps",
        count: String(handlers.length + provides.length),
        facts: [
          ...handlers.map((h): Fact => [h.event, h.from === undefined ? h.mode : `From ${h.from}`]),
          ...provides.map((b): Fact => ["Offers", <Mono key={b}>{b}</Mono>]),
        ],
      }),
    ],
    uses: [
      ...some(uses("database"), {
        id: "db",
        icon: Database01Icon,
        title: "Database",
        count: sizes === null ? "" : bytesOf(sizes.database + sizes.host),
        facts: [
          ["Its data", bytesOf(sizes?.database ?? null)],
          ["Its host's records", bytesOf(sizes?.host ?? null)],
          ["In backups", "Every night"],
        ],
      }),
      ...some(uses("blob"), {
        id: "files",
        icon: Folder01Icon,
        title: "Files",
        count: sizes === null ? "" : sizes.files === 0 ? "None" : bytesOf(sizes.files),
        facts: [
          ["Stored", bytesOf(sizes?.files ?? null)],
          ...(live.files === null
            ? []
            : ([
                ["Largest allowed", bytesOf(live.files.maxBytes)],
                ["Types", live.files.types.join(", ")],
              ] as Fact[])),
          ["In backups", "Every night"],
        ],
      }),
      ...some(uses("kv"), {
        id: "kv",
        icon: Database01Icon,
        title: "Cache",
        count: "",
        facts: [["Kept", "With its data"]],
      }),
      ...some(uses("queue"), {
        id: "queue",
        icon: Clock01Icon,
        title: "Queue",
        count: "",
        facts: [["For", "Work done after a request"]],
      }),
      ...some(timers.length > 0, {
        id: "timers",
        icon: Clock01Icon,
        title: "Timers",
        count: String(timers.length),
        facts: timers.map((n) => [n, "Set by the app"]),
      }),
      ...some(live.realtime.length > 0, {
        id: "realtime",
        icon: RefreshIcon,
        title: "Realtime",
        count: String(live.realtime.length),
        facts: live.realtime.map((c) => [c.name, c.presence ? "With presence" : "Messages"]),
      }),
      ...some(consumes.length > 0, {
        id: "bridges",
        icon: Link01Icon,
        title: "Other apps",
        count: String(consumes.length),
        facts: consumes.map((b) => ["Uses", <Mono key={b}>{b}</Mono>]),
      }),
      ...some(secrets.length + personal.length > 0, {
        id: "secrets",
        icon: Key01Icon,
        title: "Secrets",
        count: String(secrets.length + personal.length),
        facts: [
          ...secrets.map((n): Fact => [n, "Set by an admin"]),
          ...personal.map((n): Fact => [n, "Given by each person"]),
        ],
      }),
      {
        id: "perms",
        icon: Shield01Icon,
        title: "Permissions",
        count: permissions.length === 0 ? "None" : String(permissions.length),
        facts:
          permissions.length === 0
            ? [["Beyond its own data", "Nothing"]]
            : permissions.map(([id, p]) => [
                id,
                p.targets === undefined ? (p.why ?? "Granted") : p.targets.join(", "),
              ]),
      },
    ],
  };
}

const QUOTAS: Record<QuotaView["name"], string> = {
  requests_per_person: "Requests a minute, one person",
  requests: "Requests a minute",
  http_calls: "Calls outside, 24 h",
  mail_recipients: "Mail recipients, 24 h",
  visits: "Visits without an account, 24 h",
  jobs: "Jobs, 24 h",
  compute_seconds: "Seconds of heavy compute, 24 h",
  database_bytes: "Database",
  file_bytes: "Files",
};
export const quotaName = (q: QuotaView): string => QUOTAS[q.name];
/** `212 of 5,000`, `4.1 MB of 2 GB`. */
export function quotaUse(q: QuotaView): string {
  const say = q.window_seconds === null ? bytesOf : count;
  return q.limit === null ? say(q.used) : `${say(q.used)} of ${say(q.limit)}`;
}

export interface HostedAppData {
  facts: AppFactsView | null;
  day: AppMetrics | undefined;
  quotas: QuotaView[];
  /** The box of the map to open. */
  item: string | null;
}

export function hostedAppPage(here: OrgHere, slug: string, data: HostedAppData): Rendered {
  const { org } = here;
  const base = `/orgs/${org.handle}`;
  const app = org.apps.find((a) => a.slug === slug);
  const { facts } = data;
  if (app === undefined || facts === null)
    return notFoundPage(here, org, {
      at: `${base}/hosting`,
      title: "No such app",
      text: "This Organization has no app at this address.",
      back: { label: "All apps", href: `${base}/hosting/apps` },
    });
  const path = `${base}/hosting/apps/${slug}`;
  const { live } = facts;
  const name = appName(app.app, app.slug);
  const { ways, uses } =
    live === null
      ? { ways: [], uses: [] }
      : itemsOf(live, facts.sizes, appAddress(org, app, facts.paths));
  const all = [...uses, ...ways];
  const open = all.find((i) => i.id === data.item) ?? all[0];
  const box = (i: Item) => (
    <a
      key={i.id}
      className="fc-node"
      href={`${path}?item=${i.id}#open`}
      {...(i === open ? { "aria-current": "true" as const } : {})}
    >
      <header>
        <Ic icon={i.icon} />
        <b>{i.title}</b>
        <span className="fc-end fg-muted">{i.count}</span>
      </header>
    </a>
  );
  const total = data.day?.metrics?.total;
  return shell(here, org, {
    at: `${base}/hosting`,
    crumbs: [
      { label: "Hosting", href: `${base}/hosting` },
      { label: "Apps", href: `${base}/hosting/apps` },
    ],
    title: name,
    actions: <LinkKey href={`${base}/logs?app=${slug}`}>Logs</LinkKey>,
    children: (
      <Page>
        {live === null ? (
          <Empty
            stamp="builds"
            title="No version yet"
            text="How it runs shows here once a version is live."
          />
        ) : (
          <>
            <div className="fc-map">
              <Column title="Ways in">{ways.map(box)}</Column>
              <Arrow />
              <Column title="App">
                <Node
                  mark={<Stamp name={appStamp(app.app)} size={20} />}
                  title={<b>{name}</b>}
                  end={<Status tone="success" label="Running" />}
                  facts={[
                    ["Version", <Mono key="v">{live.version}</Mono>],
                    ["Sealed by", live.sealedBy.join(", ") || "Nobody"],
                    ["Runs in", REGIONS[org.region ?? "eu"].label],
                    ...(total === undefined
                      ? []
                      : ([
                          ["Requests and jobs, 24 h", count(total.runs)],
                          [
                            "Errors, 24 h",
                            total.errors === 0 ? (
                              "0"
                            ) : (
                              <a
                                key="e"
                                className="fc-bad"
                                href={`${base}/logs?app=${slug}&show=failed`}
                              >
                                {count(total.errors)}
                              </a>
                            ),
                          ],
                          ...(total.p50 === null
                            ? []
                            : [["Median response", `${Math.round(total.p50)} ms`]]),
                          ...(total.p95 === null
                            ? []
                            : [["Slowest 5%", `${Math.round(total.p95)} ms`]]),
                        ] as Fact[])),
                  ]}
                />
              </Column>
              <Arrow />
              <Column title="What it uses">{uses.map(box)}</Column>
            </div>
            <div className="fc-two">
              <div className="fc-col">
                <Sect title="Versions" action={<More href={`${base}/builds`}>Builds</More>}>
                  <List>
                    {facts.pending === null ? null : (
                      <Line
                        title={<Mono>{facts.pending}</Mono>}
                        end={<State tone="warning">Waiting for approval</State>}
                      />
                    )}
                    {facts.versions.map((v) => (
                      <Line
                        key={`${v.version}${v.at}`}
                        title={<Mono>{v.version}</Mono>}
                        meta={<When at={v.at} />}
                        end={
                          v.live ? (
                            <State tone="success">Live</State>
                          ) : (
                            <span className="fg-faint">Replaced</span>
                          )
                        }
                      />
                    ))}
                  </List>
                </Sect>
              </div>
              <div className="fc-side" id="open">
                {open === undefined ? null : (
                  <Sect title={open.title}>
                    <Facts items={open.facts} />
                  </Sect>
                )}
                {data.quotas.length === 0 ? null : (
                  <Sect title="Limits">
                    <Facts items={data.quotas.map((q) => [quotaName(q), quotaUse(q)])} />
                  </Sect>
                )}
              </div>
            </div>
          </>
        )}
      </Page>
    ),
  });
}
