/**
 * The Developer Program's pages: the apps of the account and who installs them, what it submitted
 * to the Marketplace, its publisher name, its keys; then, for Forgeron's reviewers, what waits
 * for a decision.
 */
import { Alert } from "@stackforge/ui/alert";
import type { BadgeTone } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { CommandLine } from "@stackforge/ui/command-line";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { Select } from "@stackforge/ui/select";
import { Status } from "@stackforge/ui/status";
import { Timeline, TimelineItem, type TimelineState } from "@stackforge/ui/timeline";
import type { ReactNode } from "react";

import { appStamp, count, plural } from "./console-facts.ts";
import type { Here, Message } from "./console-model.ts";
import { notFoundPage, shell } from "./console-shell.tsx";
import {
  Copy,
  Empty,
  Facts,
  Hidden,
  Line,
  List,
  Mono,
  More,
  Out,
  Page,
  Post,
  Rows,
  Said,
  Sect,
  Setting,
  State,
  When,
} from "./console-ui.tsx";
import {
  DECISIONS,
  type Developer,
  type PartnerRequest,
  type ProfileApp,
  type Release,
  type ServiceKey,
  type Submission,
  type SubmissionState,
  type Visibility,
} from "./developer.ts";
import type { Rendered } from "./sign-in-page.tsx";
import { Stamp } from "./stamps.tsx";

/** An app of the account's profile with its releases, as the Apps page reads it. */
type ProfileEntry = ProfileApp & { releases: Release[] };

const status = (message: Message | undefined) => (message?.error === undefined ? 200 : 400);

const VISIBILITY: Record<Visibility, { label: string; by: string; line: string }> = {
  private: {
    label: "Private",
    by: "Your organizations",
    line: "Only your own organizations install it.",
  },
  shared: {
    label: "By link",
    by: "People with the link",
    line: "Anyone you give the link to installs it.",
  },
  public: { label: "Public", by: "Everyone", line: "Anyone installs it from your public page." },
  marketplace: {
    label: "Marketplace",
    by: "Everyone",
    line: "Listed in the Marketplace. Another choice takes it out.",
  },
};

const STATE: Record<SubmissionState, [string, BadgeTone | null]> = {
  uploading: ["Uploading", "info"],
  building: ["Building", "info"],
  "waiting-seal": ["Waiting for your seal", "warning"],
  "in-review": ["In review", "info"],
  published: ["Published", "success"],
  "changes-requested": ["Changes requested", "warning"],
  rejected: ["Refused", "danger"],
  withdrawn: ["Withdrawn", null],
  failed: ["Failed", "danger"],
};

function SubmissionStateMark({ state }: { state: SubmissionState }) {
  const [label, tone] = STATE[state];
  return tone === null ? (
    <span className="fg-faint">{label}</span>
  ) : (
    <State tone={tone}>{label}</State>
  );
}

const nameOf = (about: { name: string } | null | undefined, app: string) => about?.name || app;

// ---- the apps ----

export interface DeveloperView {
  developer: Developer | null;
  apps: ProfileEntry[];
}

/** Your apps: how to join the Program, then what the account publishes. */
export function developerAppsPage(here: Here, view: DeveloperView, message?: Message): Rendered {
  const { account, now } = here;
  return shell(here, undefined, {
    at: "/developer/apps",
    title: "Your apps",
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        {view.developer === null ? (
          <Empty
            stamp="first-app"
            title="Publish your own apps"
            text="Join the Developer Program: your apps built and sealed, for your organizations or for everyone. It is free."
            action={
              <form method="post" action="/developer/join" className="fc-row">
                <Input
                  name="name"
                  aria-label="Publisher name"
                  title="The name shown under your apps"
                  defaultValue={account.name}
                  maxLength={80}
                  required
                />
                <Button type="submit" variant="primary">
                  Join the Developer Program
                </Button>
              </form>
            }
          />
        ) : (
          <>
            {view.apps.length === 0 ? (
              <Empty
                stamp="first-app"
                title="No app yet"
                text="Publish one from its folder: Forgeron builds and seals it, and it lands here, private."
              />
            ) : (
              <Rows
                label="Your apps"
                columns={[
                  { label: "App" },
                  { label: "Version" },
                  { label: "Who installs it", wide: true },
                  { label: "Marketplace", wide: true },
                  { label: "Updated", end: true },
                ]}
                rows={view.apps.map((a) => ({
                  key: a.app,
                  href: `/developer/apps/${a.app}`,
                  mark: <Stamp name={appStamp(a.app)} size={20} />,
                  name: nameOf(a.releases[0]?.about, a.app),
                  cells: [
                    <Mono key="v">{a.latest}</Mono>,
                    VISIBILITY[a.visibility].by,
                    a.visibility === "marketplace" ? (
                      <State key="m" tone="success">
                        Listed
                      </State>
                    ) : (
                      <span key="m" className="fg-faint">
                        No
                      </span>
                    ),
                    <When key="u" at={a.updated} now={now} />,
                  ],
                }))}
              />
            )}
            <Sect title="Publish a version" line="From the app's folder, in a terminal.">
              <CommandLine>stackforge publish</CommandLine>
            </Sect>
          </>
        )}
      </Page>
    ),
  });
}

export interface DeveloperAppData {
  app: ProfileEntry;
  /** Its request for the Marketplace that waits, if any. */
  waiting: Submission | undefined;
  /** Where the link of a shared app starts. */
  origin: string;
}

/** One app of the profile: who installs it, its link, its versions and their seals. */
export function developerAppPage(
  here: Here,
  data: DeveloperAppData | null,
  message?: Message,
): Rendered {
  if (data === null)
    return notFoundPage(here, undefined, {
      at: "/developer/apps",
      title: "No such app",
      text: "It is not one of yours.",
      back: { label: "Your apps", href: "/developer/apps" },
    });
  const { app, waiting, origin } = data;
  const release = app.releases[0];
  const open = app.visibility === "public" || app.visibility === "marketplace";
  const link = app.share === null ? null : `${origin}/m/${app.app}?share=${app.share}`;
  const about = release?.about.summary ?? "";
  return shell(here, undefined, {
    at: "/developer/apps",
    crumbs: [{ label: "Your apps", href: "/developer/apps" }],
    title: nameOf(release?.about, app.app),
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        <div className="fc-two">
          <div className="fc-col">
            {waiting === undefined ? null : (
              <List>
                <Line
                  href={`/developer/submissions/${waiting.id}`}
                  mark={<Status tone="accent" label="" />}
                  title="In review for the Marketplace"
                  sub={
                    <>
                      Sent <When at={waiting.created} now={here.now} />
                    </>
                  }
                />
              </List>
            )}
            <Sect title="Who installs it" line={VISIBILITY[app.visibility].line}>
              <form method="post" action="/developer/apps/visibility" className="fc-row">
                <Hidden fields={{ app: app.app }} />
                <Select
                  name="visibility"
                  defaultValue={app.visibility === "marketplace" ? "public" : app.visibility}
                  aria-label="Who installs it"
                  options={(["private", "shared", "public"] as const).map((value) => ({
                    value,
                    label: `${VISIBILITY[value].label}: ${VISIBILITY[value].by.toLowerCase()}`,
                  }))}
                />
                <Button type="submit">Save</Button>
              </form>
              {link === null ? null : (
                <div className="fc-row">
                  <Copy value={link} text={link.replace(/^https?:\/\//, "")} />
                  <Post action="/developer/apps/share" fields={{ app: app.app }} variant="ghost">
                    New link
                  </Post>
                </div>
              )}
            </Sect>
            {app.visibility === "marketplace" || waiting !== undefined ? null : (
              <Sect
                title="Marketplace"
                line={
                  open
                    ? "Forgeron reads a first version, and one that asks for a new permission."
                    : "It lists public apps: make this one public first."
                }
              >
                {open ? (
                  <form method="post" action="/developer/apps/marketplace" className="fc-ask">
                    <Hidden fields={{ app: app.app }} />
                    <Field label="A word for the reviewer" hint="How to try it, what is new.">
                      {(control) => <Textarea {...control} name="note" rows={3} maxLength={2000} />}
                    </Field>
                    <Button type="submit" variant="primary">
                      Submit {app.latest}
                    </Button>
                  </form>
                ) : null}
              </Sect>
            )}
            <Sect title="Versions">
              <List>
                {app.releases.map((r) => (
                  <Line
                    key={r.version}
                    title={<Mono>{r.version}</Mono>}
                    sub={
                      <>
                        {r.provenance === "developer" ? "Built by you" : "Built by Forgeron Cloud"}
                        {r.seal === null ? "" : `. Sealed by your device ${r.seal.device}`}
                      </>
                    }
                    meta={<When at={r.published} />}
                    end={
                      r.version === app.latest ? <State tone="success">Latest</State> : undefined
                    }
                  />
                ))}
              </List>
            </Sect>
          </div>
          <div className="fc-side">
            <Sect title="About" {...(about === "" ? {} : { line: about })}>
              <Facts
                items={[
                  ["Name", <Mono key="n">{app.app}</Mono>],
                  ["Permissions", count(release?.about.permissions.length ?? 0)],
                ]}
              />
            </Sect>
            {here.organizations.length === 0 ? null : (
              <Sect title="Install it">
                <form method="post" action="/developer/apps/install" className="fc-row">
                  <Hidden fields={{ app: app.app }} />
                  <Select
                    name="org"
                    aria-label="Organization"
                    options={here.organizations.map((o) => ({ value: o.handle, label: o.name }))}
                  />
                  <Button type="submit">Install</Button>
                </form>
              </Sect>
            )}
            {open ? (
              <Sect title="Public page">
                <div className="fc-links">
                  <Out href={`/m/${app.app}`}>{app.app}</Out>
                </div>
              </Sect>
            ) : null}
          </div>
        </div>
      </Page>
    ),
  });
}

// ---- submissions ----

const Submissions = ({ here, list, base }: { here: Here; list: Submission[]; base: string }) => (
  <Rows
    label="Submissions"
    columns={[
      { label: "App" },
      { label: "State" },
      { label: "For", wide: true },
      { label: "Sent", end: true },
    ]}
    rows={list.map((s) => ({
      key: s.id,
      href: `${base}/${s.id}`,
      mark: <Stamp name={appStamp(s.app)} size={20} />,
      name: (
        <>
          {nameOf(s.about, s.app)}{" "}
          {s.version === null ? null : <span className="fg-mono fg-muted">{s.version}</span>}
        </>
      ),
      cells: [
        <SubmissionStateMark key="s" state={s.state} />,
        s.target === "profile" ? "Your profile" : "Marketplace",
        <When key="w" at={s.created} now={here.now} />,
      ],
    }))}
  />
);

/** Every version the account sent, newest first. */
export function submissionsPage(here: Here, list: Submission[], message?: Message): Rendered {
  return shell(here, undefined, {
    at: "/developer/submissions",
    title: "Submissions",
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        {list.length === 0 ? (
          <Empty
            stamp="submissions"
            title="No submission"
            text="Each version you publish shows here, with its build and Forgeron's answer."
            action={<More href="/developer/apps">Your apps</More>}
          />
        ) : (
          <Submissions here={here} list={list} base="/developer/submissions" />
        )}
      </Page>
    ),
  });
}

interface Step {
  title: string;
  state: TimelineState;
  line: ReactNode;
}

/** The steps a submission goes through, each done, current, declined or still to come. */
function stepsOf(s: Submission): Step[] {
  const profile = s.target === "profile";
  const order: SubmissionState[] = profile
    ? ["uploading", "building", "waiting-seal", "published"]
    : ["in-review", "published"];
  const at = order.indexOf(s.state);
  const last = order.length - 1;
  const stateOf = (i: number): TimelineState => {
    if (at !== -1)
      return at > i || (at === i && i === last) ? "done" : at === i ? "current" : "todo";
    if (s.state === "failed") {
      const failedAt = s.version === null ? 1 : last;
      return i < failedAt ? "done" : i === failedAt ? "declined" : "todo";
    }
    if (s.state === "withdrawn") return i < 1 ? "done" : "skipped";
    return i < last ? "done" : "declined";
  };
  const said: Omit<Step, "state">[] = profile
    ? [
        { title: "Source sent", line: plural(s.files.length, "file") },
        {
          title: "Built by Forgeron Cloud",
          line: s.digest === null ? "From the source" : <Mono>{`${s.digest.slice(0, 19)}…`}</Mono>,
        },
        {
          title: "Sealed by your device",
          line: s.seal === null ? "Asked for in your terminal" : <Mono>{s.seal.device}</Mono>,
        },
        { title: "On your profile", line: "Private until you share it" },
      ]
    : [
        {
          title: "Read by a person",
          line:
            s.decision === null
              ? "Someone at Forgeron reads the permissions and tries it"
              : s.decision.label,
        },
        { title: "Listed in the Marketplace", line: "Any organization can install it" },
      ];
  return said.map((step, i) => ({ ...step, state: stateOf(i) }));
}

/** What went wrong, or what was answered: the line that opens the page. */
function Answer({ s }: { s: Submission }) {
  if (s.state === "failed")
    return (
      <List>
        <Line
          mark={<Status tone="danger" label="" />}
          title={s.error ?? "The submission failed."}
        />
      </List>
    );
  const d = s.decision;
  if (d === null) return null;
  const tone = s.state === "published" ? "success" : s.state === "rejected" ? "danger" : "warning";
  return (
    <List>
      <Line
        mark={<Status tone={tone} label="" />}
        title={`${d.code}: ${d.label}`}
        {...(d.reason === "" ? {} : { sub: d.reason })}
        meta={<When at={d.at} />}
      />
    </List>
  );
}

/** One submission: its answer, its steps, what the app asks for. */
function Submitted({ s, children }: { s: Submission; children?: ReactNode }) {
  const permissions = s.about?.permissions ?? [];
  return (
    <div className="fc-two">
      <div className="fc-col">
        <Answer s={s} />
        <Sect title="Progress">
          <Timeline>
            {stepsOf(s).map((step) => (
              <TimelineItem key={step.title} state={step.state} title={step.title}>
                {step.line}
              </TimelineItem>
            ))}
          </Timeline>
        </Sect>
        {s.about === null ? null : (
          <Sect title="Permissions">
            {permissions.length === 0 ? (
              <p className="fc-prose fg-muted">It asks for nothing beyond its own data.</p>
            ) : (
              <Rows
                label="Permissions"
                columns={[
                  { label: "Permission" },
                  { label: "Level" },
                  { label: "Why", wide: true },
                ]}
                rows={permissions.map((p) => ({
                  key: p.permission,
                  name: <Mono>{p.permission}</Mono>,
                  cells: [
                    p.level === "sensitive" || p.level === "system" ? (
                      <State key="l" tone={p.level === "system" ? "danger" : "warning"}>
                        {p.level === "system" ? "System" : "Sensitive"}
                      </State>
                    ) : (
                      "Standard"
                    ),
                    p.why ?? (
                      <span key="w" className="fg-faint">
                        No reason given
                      </span>
                    ),
                  ],
                }))}
              />
            )}
          </Sect>
        )}
      </div>
      <div className="fc-side">
        <Sect title="Submission">
          <Facts
            items={[
              ["State", <SubmissionStateMark key="s" state={s.state} />],
              ["App", <Mono key="a">{s.app}</Mono>],
              [
                "Version",
                s.version === null ? "Known once built" : <Mono key="v">{s.version}</Mono>,
              ],
              ["For", s.target === "profile" ? "Your profile" : "The Marketplace"],
              ["Publisher", <Mono key="p">{`@${s.publisher}`}</Mono>],
              ["Sent", <When key="w" at={s.created} />],
              ...(s.note === "" ? [] : [["Note", s.note] as [string, ReactNode]]),
            ]}
          />
        </Sect>
        {children}
      </div>
    </div>
  );
}

const titleOf = (s: Submission) =>
  s.version === null ? nameOf(s.about, s.app) : `${nameOf(s.about, s.app)} ${s.version}`;

const OPEN = new Set<SubmissionState>(["uploading", "building", "waiting-seal", "in-review"]);

export function submissionPage(here: Here, s: Submission | null): Rendered {
  if (s === null)
    return notFoundPage(here, undefined, {
      at: "/developer/submissions",
      title: "No such submission",
      text: "It is not one of yours.",
      back: { label: "Your submissions", href: "/developer/submissions" },
    });
  return shell(here, undefined, {
    at: "/developer/submissions",
    crumbs: [{ label: "Submissions", href: "/developer/submissions" }],
    title: titleOf(s),
    ...(OPEN.has(s.state)
      ? {
          actions: (
            <Post action="/developer/submissions/withdraw" fields={{ id: s.id }}>
              Withdraw
            </Post>
          ),
        }
      : {}),
    children: (
      <Page>
        <Submitted s={s} />
      </Page>
    ),
  });
}

// ---- the publisher ----

/** Who the apps are from: a name, and the badge of a Partner. */
export function publisherPage(
  here: Here,
  view: { developer: Developer | null; partner: PartnerRequest | null },
  message?: Message,
): Rendered {
  const { developer, partner } = view;
  return shell(here, undefined, {
    at: "/developer/publisher",
    title: "Publisher",
    status: status(message),
    children: (
      <Page narrow>
        <Said message={message} />
        {developer === null ? (
          <Empty
            stamp="identity"
            title="No publisher yet"
            text="Joining the Developer Program gives your apps a name to be known by."
            action={<More href="/developer/apps">Join the Developer Program</More>}
          />
        ) : (
          <>
            <Sect title="Identity">
              <List>
                <Setting label="Name" help="Shown under your apps.">
                  <form method="post" action="/developer/join">
                    <Input
                      name="name"
                      defaultValue={developer.name}
                      maxLength={80}
                      aria-label="Publisher name"
                      required
                    />
                    <Button type="submit" size="sm">
                      Save
                    </Button>
                  </form>
                </Setting>
                <Setting label="Handle" help="The start of the name of each app.">
                  <Mono>@{developer.handle}</Mono>
                </Setting>
                <Setting label="Member since">
                  <When at={developer.joined} />
                </Setting>
              </List>
            </Sect>
            {partner?.state === "partner" ? (
              <Sect title="Trust">
                <List>
                  <Line
                    mark={<Stamp name="partner" size={24} />}
                    title="Partner"
                    sub="Your public apps carry the badge."
                    end={<State tone="success">Granted</State>}
                  />
                </List>
              </Sect>
            ) : partner?.state === "asking" ? (
              <Sect title="Trust">
                <List>
                  <Line
                    mark={<Stamp name="partner" size={24} />}
                    title="Become a Partner"
                    sub="Someone at Forgeron reads your request."
                    end={<State tone="info">Asked</State>}
                  />
                </List>
              </Sect>
            ) : (
              <Sect
                title="Become a Partner"
                line="A badge on your public apps, once Forgeron knows who is behind them."
              >
                {partner?.state === "declined" ? (
                  <Alert tone="warning">{`Not granted: ${partner.reason}`}</Alert>
                ) : null}
                <form method="post" action="/developer/partner" className="fc-ask">
                  <Field label="Your company" hint="Who is in it, and what you publish.">
                    {(control) => (
                      <Textarea {...control} name="note" rows={3} maxLength={2000} required />
                    )}
                  </Field>
                  <Button type="submit">Ask to become a Partner</Button>
                </form>
              </Sect>
            )}
          </>
        )}
      </Page>
    ),
  });
}

// ---- the keys ----

export interface KeysView {
  keys: ServiceKey[];
  /** A key just made: its secret, shown this once. */
  made?: { name: string; secret: string };
}

/** What signs in without a person: the terminals of the account and its service keys. */
export function keysPage(here: Here, view: KeysView, message?: Message): Rendered {
  const { account, now } = here;
  const active = view.keys.filter((k) => k.revoked === null && Date.parse(k.expires) > now);
  return shell(here, undefined, {
    at: "/developer/keys",
    title: "Keys",
    status: status(message),
    children: (
      <Page narrow>
        <Said message={message} />
        {view.made === undefined ? null : (
          <Alert tone="success" title={`Copy ${view.made.name} now`}>
            It is shown once. Keep it with the secrets of your robot.
            <Copy value={view.made.secret} />
          </Alert>
        )}
        <Sect title="Terminals" line="Computers signed in with the command line.">
          {account.devices.length === 0 ? (
            <>
              <p className="fc-prose fg-muted">No device yet. Sign one in with:</p>
              <CommandLine>stackforge login</CommandLine>
            </>
          ) : (
            <List>
              {account.devices.map((d) => (
                <Line
                  key={d.id}
                  mark={<Stamp name="terminal" size={20} />}
                  title={d.name}
                  sub={
                    <>
                      Used <When at={d.used * 1000} now={now} />
                    </>
                  }
                  end={
                    <Post action="/devices/revoke" fields={{ device: d.id }} variant="ghost">
                      Sign it out
                    </Post>
                  }
                />
              ))}
            </List>
          )}
        </Sect>
        <Sect
          title="Service keys"
          line="For a robot that sends builds in your place. Each lasts 90 days."
        >
          {active.length === 0 ? null : (
            <List>
              {active.map((k) => (
                <Line
                  key={k.id}
                  mark={<Stamp name="key" size={20} />}
                  title={k.name}
                  sub={
                    k.lastUsed === null ? (
                      "Never used"
                    ) : (
                      <>
                        Used <When at={k.lastUsed} now={now} />
                      </>
                    )
                  }
                  meta={
                    <>
                      Ends <When at={k.expires} />
                    </>
                  }
                  end={
                    <Post action="/developer/keys/revoke" fields={{ key: k.id }} variant="ghost">
                      Revoke
                    </Post>
                  }
                />
              ))}
            </List>
          )}
          <form method="post" action="/developer/keys" className="fc-row">
            <Input
              name="name"
              aria-label="Name of the key"
              placeholder="github-quotes"
              maxLength={80}
              required
            />
            <Button type="submit">New key</Button>
          </form>
        </Sect>
      </Page>
    ),
  });
}

// ---- the review ----

export interface ReviewView {
  waiting: Submission[];
  decided: Submission[];
  partners: PartnerRequest[];
}

/** For Forgeron's reviewers: what waits, oldest first, and the latest decisions. */
export function reviewPage(here: Here, view: ReviewView, message?: Message): Rendered {
  const asking = view.partners.filter((p) => p.state === "asking");
  const none = view.waiting.length + asking.length === 0;
  return shell(here, undefined, {
    at: "/developer/review",
    title: "Review",
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        {none ? (
          <Empty stamp="success" title="Nothing waits" text="New submissions show here." />
        ) : null}
        {view.waiting.length === 0 ? null : (
          <Submissions here={here} list={view.waiting} base="/developer/review" />
        )}
        {asking.map((p) => (
          <Sect key={p.account} title={`Partner: ${p.name} (@${p.handle})`} line={p.note}>
            <form method="post" action="/developer/review/partner" className="fc-ask">
              <Hidden fields={{ account: p.account }} />
              <Field label="Reason" hint="Needed to refuse.">
                {(control) => <Textarea {...control} name="reason" rows={2} maxLength={2000} />}
              </Field>
              <div className="fc-row">
                <Button type="submit" name="answer" value="grant" variant="primary">
                  Grant
                </Button>
                <Button type="submit" name="answer" value="refuse">
                  Refuse
                </Button>
              </div>
            </form>
          </Sect>
        ))}
        {view.decided.length === 0 ? null : (
          <Sect title="Decided lately">
            <Submissions here={here} list={view.decided} base="/developer/review" />
          </Sect>
        )}
      </Page>
    ),
  });
}

/** One submission for a reviewer: the same page, and the decision while it waits. */
export function reviewOnePage(here: Here, s: Submission | null, message?: Message): Rendered {
  if (s === null)
    return notFoundPage(here, undefined, {
      at: "/developer/review",
      title: "No such submission",
      text: "It may have been withdrawn.",
      back: { label: "What waits", href: "/developer/review" },
    });
  return shell(here, undefined, {
    at: "/developer/review",
    crumbs: [{ label: "Review", href: "/developer/review" }],
    title: titleOf(s),
    status: status(message),
    children: (
      <Page>
        <Said message={message} />
        <Submitted s={s}>
          {s.state !== "in-review" ? null : (
            <Sect title="Decision" line="The publisher reads your reason.">
              <form method="post" action="/developer/review/decide" className="fc-ask">
                <Hidden fields={{ id: s.id }} />
                <Field label="Answer">
                  {(control) => (
                    <Select
                      {...control}
                      name="code"
                      defaultValue="T-200"
                      options={Object.entries(DECISIONS).map(([code, d]) => ({
                        value: code,
                        label: `${code}: ${d.label}`,
                      }))}
                    />
                  )}
                </Field>
                <Field label="Reason" hint="Needed for any answer but T-200.">
                  {(control) => <Textarea {...control} name="reason" rows={3} maxLength={2000} />}
                </Field>
                <Button type="submit" variant="primary">
                  Send the answer
                </Button>
              </form>
            </Sect>
          )}
        </Submitted>
      </Page>
    ),
  });
}
