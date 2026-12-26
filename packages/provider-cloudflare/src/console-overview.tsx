/**
 * An Organization at a glance, and its apps as the people who use them see them: what needs
 * someone, what ran, what each app does and where it opens. How an app runs is in Hosting; who
 * opens it is decided in Administration.
 */
import { ArrowUpRight01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Status } from "@stackforge/ui/status";
import { PixelBar } from "@stackforge/ui/trame-marks";

import {
  ADMIN_APP,
  appAddress,
  appName,
  appStamp,
  bytesOf,
  count,
  eventsOf,
  hostOf,
  isSystem,
  storedOf,
  type AppFactsView,
  type HostingFactsView,
  pauseLine,
} from "./console-facts.ts";
import { DAY, busiestOf, slicesOf, totalsOf, type AppMetrics } from "./console-metrics.ts";
import {
  setupChecklist,
  type BuildSummary,
  type Message,
  type OrgHere,
  type OrganizationView,
} from "./console-model.ts";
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
  Out,
  Page,
  Post,
  Running,
  Said,
  Sect,
  State,
  When,
  type Fact,
} from "./console-ui.tsx";
import { REGIONS } from "./region.ts";
import type { Rendered } from "./sign-in-page.tsx";
import { STARTERS } from "./setup-page.tsx";
import { Stamp } from "./stamps.tsx";

/** Where the Administration of an Organization opens, when it runs. */
export const adminUrl = (org: OrganizationView): string | undefined =>
  org.apps.find((a) => a.app === ADMIN_APP && a.live)?.url;

/** Into the Organization itself: its Hub, or its sign-in for someone not yet a member. */
const OpenHub = ({ org }: { org: OrganizationView }) => (
  <LinkKey href={org.joined && org.forgeron ? `${org.signIn}/forgeron/start` : `${org.signIn}/`}>
    {org.joined ? "Open the Hub" : "Open its sign-in"}
    <Ic icon={ArrowUpRight01Icon} />
  </LinkKey>
);

export interface OverviewData {
  facts: HostingFactsView;
  /** The latest builds, newest first. */
  builds: BuildSummary[];
  /** The last 24 hours, app by app. */
  day: AppMetrics[];
}

/** The builds that failed and were not followed by another of the same app. */
function failedBuilds(builds: readonly BuildSummary[]): BuildSummary[] {
  const seen = new Set<string>();
  return builds.filter((b) => {
    if (seen.has(b.app)) return false;
    seen.add(b.app);
    return b.state === "failed";
  });
}

function Spark({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values);
  return (
    <span className="fg-spark" role="img" aria-label={label}>
      {values.map((v, i) => (
        <i key={i} style={{ height: `${(v / max) * 100}%` }} />
      ))}
    </span>
  );
}

function Figures({ here, data }: { here: OrgHere; data: OverviewData }) {
  const base = `/orgs/${here.org.handle}`;
  const { runs, errors } = totalsOf(data.day);
  const hours = slicesOf(data.day, { since: here.now - DAY, until: here.now, slices: 24 });
  const busiest = busiestOf(data.day);
  const median = busiest?.metrics?.total.p50;
  return (
    <Sect title="Last 24 hours" action={<More href={`${base}/usage`}>Usage</More>}>
      <div className="fc-figs">
        <a className="fc-fig" href={`${base}/usage`}>
          <span>Requests and jobs</span>
          <b>{count(runs)}</b>
          <Spark values={hours.map((h) => h.runs)} label="Hour by hour" />
        </a>
        <a className="fc-fig" href={`${base}/logs?show=failed`}>
          <span>Errors</span>
          <b>{count(errors)}</b>
          <Spark values={hours.map((h) => h.errors)} label="Hour by hour" />
        </a>
        {busiest === undefined || median === null || median === undefined ? null : (
          <a className="fc-fig" href={`${base}/hosting/apps/${busiest.slug}`}>
            <span>{`Median, ${appName(busiest.app, busiest.slug)}`}</span>
            <b>{Math.round(median)} ms</b>
          </a>
        )}
        <a className="fc-fig" href={`${base}/hosting`}>
          <span>Stored</span>
          <b>{bytesOf(storedOf(data.facts).all)}</b>
        </a>
      </div>
    </Sect>
  );
}

/** What waits on someone: failed builds, versions to approve, one's own place in it. */
function Needs({ here, data }: { here: OrgHere; data: OverviewData }) {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  const admin = adminUrl(org);
  const failed = failedBuilds(data.builds);
  const waiting = org.apps.filter((a) => a.pending);
  const stopped = org.apps.flatMap((a) =>
    a.paused?.by === "forgeron" ? [{ ...a, paused: a.paused }] : [],
  );
  if (org.joined && failed.length + waiting.length + stopped.length === 0) return null;
  return (
    <Sect title="Needs you">
      <List>
        {org.joined ? null : (
          <Line
            mark={<Stamp name="invitation" size={24} />}
            title={`You are not a member of ${org.name} yet`}
            sub="Join it to use its apps and its Administration."
            end={
              <Post action={`${base}/join`} variant="primary">
                Join as admin
              </Post>
            }
          />
        )}
        {stopped.map((a) => (
          <Line
            key={a.app}
            href={`${base}/apps/${a.slug}`}
            mark={<Stamp name={appStamp(a.app)} size={24} />}
            title={`${appName(a.app, a.slug)} is stopped`}
            sub={pauseLine(a.paused)}
          />
        ))}
        {failed.map((b) => (
          <Line
            key={b.id}
            href={`${base}/builds/${b.id}`}
            mark={<Stamp name={appStamp(b.app)} size={24} />}
            title={`${appName(b.app)} ${b.version ?? ""} failed to build`.replace("  ", " ")}
            {...(b.error === undefined ? {} : { sub: b.error })}
            meta={<When at={b.createdAt} now={now} />}
            end={<span className="fc-more">See why</span>}
          />
        ))}
        {waiting.map((a) => (
          <Line
            key={a.app}
            mark={<Stamp name={appStamp(a.app)} size={24} />}
            title={`A new version of ${appName(a.app, a.slug)} asks for more access`}
            sub="The version that runs stays live until an admin approves it."
            {...(admin === undefined ? {} : { end: <Out href={admin}>Administration</Out> })}
          />
        ))}
      </List>
    </Sect>
  );
}

const STEP_WORDS = {
  icon: ["It shows in the browser tab and in the Hub.", "Add"],
  apps: ["Tasks and others, ready to use.", "Choose"],
  people: ["They receive a link to sign in.", "Invite"],
} as const;

export function overviewPage(here: OrgHere, data: OverviewData, message?: Message): Rendered {
  const { org, now } = here;
  const base = `/orgs/${org.handle}`;
  const steps = setupChecklist({
    icon: org.icon === true,
    apps: STARTERS.map((s) => ({ installed: org.apps.some((a) => a.app === s.id) })),
    members: org.members.length,
    invited: org.invitations.length,
  });
  const done = steps.filter((s) => s.done).length;
  const fresh = org.setupHidden !== true && done < steps.length;
  const last = data.facts.backups[0];
  const events = eventsOf(org, data.facts).slice(0, 6);
  const measured = data.day.some((a) => a.metrics !== null);
  return shell(here, org, {
    at: base,
    title: "Overview",
    actions: <OpenHub org={org} />,
    status: message?.error === undefined ? 200 : 400,
    children: (
      <Page>
        <Said message={message} />
        <div className="fc-status">
          <Status tone="success" label="Running" />
          <Copy value={`${org.signIn}/`} text={hostOf(org.signIn)} />
          <span>Hosted in {REGIONS[org.region ?? "eu"].label}</span>
          {last === undefined ? null : (
            <span>
              Backed up <When at={last.at} now={now} />
            </span>
          )}
        </div>
        <Needs here={here} data={data} />
        {fresh ? (
          <Sect
            title={`Finish setting up ${org.name}`}
            action={
              <>
                <span className="fc-count">
                  <PixelBar value={done} max={steps.length} />
                  {done} of {steps.length} done
                </span>
                <Post action={`${base}/setup/hide`} variant="ghost">
                  Hide
                </Post>
              </>
            }
          >
            <List>
              {steps.map((s) =>
                s.step === null || s.done ? (
                  <Line
                    key={s.label}
                    done
                    mark={<Status tone="success" label="" />}
                    title={s.label}
                  />
                ) : (
                  <Line
                    key={s.label}
                    mark={<Status tone="neutral" label="" />}
                    title={s.label}
                    sub={STEP_WORDS[s.step][0]}
                    end={
                      <LinkKey href={`${base}/setup?step=${s.step}`}>
                        {STEP_WORDS[s.step][1]}
                      </LinkKey>
                    }
                  />
                ),
              )}
            </List>
          </Sect>
        ) : null}
        {measured ? <Figures here={here} data={data} /> : null}
        <div className="fc-two">
          <Sect title="Apps" action={<More href={`${base}/apps`}>All apps</More>}>
            {org.apps.length === 0 ? (
              <p className="fc-prose fg-muted">
                No app yet. <a href={`${base}/setup?step=apps`}>Choose the first ones</a>, or send
                your own with <code className="fg-mono">stackforge deploy</code>.
              </p>
            ) : (
              <List>
                {org.apps.map((a) => {
                  const runs = data.day.find((d) => d.app === a.app)?.metrics?.total.runs;
                  return (
                    <Line
                      key={a.app}
                      href={`${base}/apps/${a.slug}`}
                      mark={<Stamp name={appStamp(a.app)} size={24} />}
                      title={appName(a.app, a.slug)}
                      {...(runs === undefined
                        ? {}
                        : { meta: <span className="fc-num">{count(runs)} today</span> })}
                      end={<Running app={a} />}
                    />
                  );
                })}
              </List>
            )}
          </Sect>
          <Sect title="Recent activity">
            <ul className="fc-act">
              {events.map((e, i) => (
                <li key={i}>
                  <Stamp name={e.stamp} size={20} />
                  <b>{e.title}</b>
                  <span>
                    <When at={e.at} now={now} />
                    {e.line === undefined ? null : `, ${e.line}`}
                  </span>
                </li>
              ))}
            </ul>
          </Sect>
        </div>
      </Page>
    ),
  });
}

/** What Forgeron's apps are for, in the words of the setup; any other app says it itself. */
const ABOUT: Record<string, string> = {
  "forgeron.hub": "The first page of everyone: their apps, in one place",
  "forgeron.admin": "People, teams, and who opens what",
  ...Object.fromEntries(STARTERS.map((s) => [s.id, s.summary])),
};

function AppCard({ org, app }: { org: OrganizationView; app: OrganizationView["apps"][number] }) {
  return (
    <a className="fg-rows fc-app" href={`/orgs/${org.handle}/apps/${app.slug}`}>
      <Stamp name={appStamp(app.app)} size={36} />
      <span className="fc-line-t">
        <b>{appName(app.app, app.slug)}</b>
        <span>{ABOUT[app.app] ?? app.app}</span>
      </span>
      <footer>
        <Running app={app} />
        {app.pending ? <State tone="warning">Waiting for approval</State> : null}
      </footer>
    </a>
  );
}

export function appsPage(here: OrgHere): Rendered {
  const { org } = here;
  const base = `/orgs/${org.handle}`;
  const mine = org.apps.filter((a) => !isSystem(a.app));
  const system = org.apps.filter((a) => isSystem(a.app));
  const admin = adminUrl(org);
  return shell(here, org, {
    at: `${base}/apps`,
    title: "Apps",
    ...(mine.length === 0
      ? {}
      : { actions: <LinkKey href={`${base}/setup?step=apps`}>Add an app</LinkKey> }),
    children: (
      <Page>
        {mine.length === 0 ? (
          <Empty
            stamp="marketplace"
            title="No app yet"
            text={
              <>
                Start with a few of Forgeron's, or send your own from its folder with{" "}
                <code className="fg-mono">stackforge deploy</code>.
              </>
            }
            action={
              <Button href={`${base}/setup?step=apps`} variant="primary">
                Choose the first apps
              </Button>
            }
          />
        ) : (
          <Sect
            title="Installed"
            line={
              <>
                Who opens each app is decided in{" "}
                {admin === undefined ? "Administration" : <a href={admin}>Administration</a>}.
              </>
            }
          >
            <div className="fc-apps">
              {mine.map((a) => (
                <AppCard key={a.app} org={org} app={a} />
              ))}
            </div>
          </Sect>
        )}
        {system.length === 0 ? null : (
          <Sect title="Always there">
            <div className="fc-apps">
              {system.map((a) => (
                <AppCard key={a.app} org={org} app={a} />
              ))}
            </div>
          </Sect>
        )}
      </Page>
    ),
  });
}

const TRUST: Record<string, string> = {
  official: "Forgeron",
  partner: "A Partner of Forgeron",
  developer: "A developer",
};

/** One app for the people who use it: what it is for, where it opens, who made it. */
export function appPage(here: OrgHere, slug: string, facts: AppFactsView | null): Rendered {
  const { org } = here;
  const base = `/orgs/${org.handle}`;
  const app = org.apps.find((a) => a.slug === slug);
  if (app === undefined)
    return notFoundPage(here, org, {
      at: `${base}/apps`,
      title: "No such app",
      text: "This Organization has no app at this address.",
      back: { label: "All apps", href: `${base}/apps` },
    });
  const live = facts?.live ?? null;
  const name = appName(app.app, app.slug);
  const address = appAddress(org, app, facts?.paths);
  const admin = adminUrl(org);
  const pages = live?.outline?.pages ?? [];
  const about: Fact[] = [
    ["Version", app.version === null ? "None yet" : <Mono key="v">{app.version}</Mono>],
    ...(live?.trust == null ? [] : ([["Published by", TRUST[live.trust] ?? live.trust]] as Fact[])),
    ...(live === null || live.profiles.length === 0
      ? []
      : ([["Access levels", live.profiles.join(", ")]] as Fact[])),
    ...(live?.liveSince == null
      ? []
      : ([["Live since", <When key="l" at={live.liveSince} />]] as Fact[])),
  ];
  return shell(here, org, {
    at: `${base}/apps`,
    crumbs: [{ label: "Apps", href: `${base}/apps` }],
    title: name,
    children: (
      <Page>
        <div className="fc-hero">
          <Stamp name={appStamp(app.app)} size={56} />
          <div>
            <h2>{ABOUT[app.app] ?? name}</h2>
            <p>{app.live ? address.text : "It opens here once a version is live."}</p>
          </div>
          {app.live && app.paused === undefined ? (
            <span className="fc-end">
              <Button href={address.url} variant="primary">
                Open
                <Ic icon={ArrowUpRight01Icon} />
              </Button>
            </span>
          ) : null}
        </div>
        <div className="fc-two">
          <div className="fc-col">
            {app.paused === undefined ? null : (
              <List>
                <Line
                  mark={<Status tone="warning" label="" />}
                  title={app.paused.by === "forgeron" ? "Stopped by Forgeron" : "Paused"}
                  sub={pauseLine(app.paused)}
                />
              </List>
            )}
            {app.pending ? (
              <List>
                <Line
                  mark={<Status tone="warning" label="" />}
                  title={`Version ${facts?.pending ?? ""} is waiting`.replace("  ", " ")}
                  sub="It asks for more access. The version that runs stays live until an admin approves it."
                  {...(admin === undefined ? {} : { end: <Out href={admin}>Administration</Out> })}
                />
              </List>
            ) : null}
            {pages.length === 0 ? (
              <p className="fc-prose fg-muted">
                What it holds is listed here from the next version it receives.
              </p>
            ) : (
              <Sect title="What is inside">
                <List>
                  {pages.map((p) => (
                    <Line key={p.name} title={p.title} meta={<Mono>{p.path}</Mono>} />
                  ))}
                </List>
              </Sect>
            )}
          </div>
          <div className="fc-side">
            <Sect title="About">
              <Facts items={about} />
            </Sect>
            {app.live ? (
              <Sect title="Address">
                <Copy value={address.url} text={address.text} />
              </Sect>
            ) : null}
            <Sect title="See also">
              <div className="fc-links">
                <More href={`${base}/hosting/apps/${app.slug}`}>How it is hosted</More>
                {admin === undefined ? null : <Out href={admin}>Access and permissions</Out>}
              </div>
            </Sect>
          </div>
        </div>
      </Page>
    ),
  });
}
