/**
 * The Developer Program's pages of the console: joining it (Apps), what the account submitted to
 * the Marketplace (Submissions, and one submission with its steps), and, for Forgeron's
 * reviewers, the queue of versions waiting for a decision. Drawn with the kit's components on
 * the server, forms only, like the rest of the console (`console-page.tsx` puts them in its
 * frame).
 */
import { Button } from "@stackforge/ui/button";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { Select } from "@stackforge/ui/select";
import { Timeline, TimelineItem, type TimelineState } from "@stackforge/ui/timeline";
import type { ReactNode } from "react";

import {
  Empty,
  Facts,
  Faint,
  Grid,
  Heading,
  LinkKey,
  Mono,
  Notice,
  Post,
  Tag,
  type Tone,
} from "./console-ui.tsx";
import {
  DECISIONS,
  type Developer,
  type PartnerRequest,
  type ProfileApp,
  type Release,
  type Submission,
  type SubmissionState,
  type Visibility,
} from "./developer.ts";

/** An app of the account's profile with its releases, as the Apps page reads it. */
export type ProfileEntry = ProfileApp & { releases: Release[] };

/** What the Developer Program's pages read. */
export interface DeveloperView {
  developer: Developer | null;
  apps: ProfileEntry[];
  partner: PartnerRequest | null;
  submissions: Submission[];
  /** The account's handle and name, for the join form. */
  handle: string;
  name: string;
}

const VISIBILITY: Record<Visibility, [string, Tone, string]> = {
  private: ["Private", "gray", "Only your own Organizations install it."],
  shared: ["Shared", "blue", "Whoever has the link installs it."],
  public: ["Public", "amber", "Anyone installs it from your profile."],
  marketplace: ["Marketplace", "green", "Listed in the Marketplace of Forgeron Cloud."],
};

function VisibilityTag({ visibility }: { visibility: Visibility }) {
  const [label, tone] = VISIBILITY[visibility];
  return (
    <Tag tone={tone} dot>
      {label}
    </Tag>
  );
}

const STATE: Record<SubmissionState, [string, Tone]> = {
  uploading: ["Uploading", "gray"],
  building: ["Building", "blue"],
  "waiting-seal": ["Waiting for your seal", "amber"],
  "in-review": ["In review", "amber"],
  published: ["Published", "green"],
  "changes-requested": ["Changes requested", "amber"],
  rejected: ["Refused", "red"],
  withdrawn: ["Withdrawn", "gray"],
  failed: ["Failed", "red"],
};

function SubmissionTag({ state }: { state: SubmissionState }) {
  const [label, tone] = STATE[state];
  return (
    <Tag tone={tone} dot>
      {label}
    </Tag>
  );
}

const day = (iso: string) => iso.slice(0, 10);
const minute = (iso: string) => iso.slice(0, 16).replace("T", " ");
const Code = ({ children }: { children: ReactNode }) => <code className="fg-mono">{children}</code>;

/** The steps a submission goes through, each done, current, declined or still to come. */
function steps(s: Submission): { title: string; state: TimelineState; line: ReactNode }[] {
  const profile = s.target === "profile";
  const order: SubmissionState[] = profile
    ? ["uploading", "building", "waiting-seal", "published"]
    : ["in-review", "published"];
  const at = order.indexOf(s.state);
  const last = order.length - 1;
  const stepState = (i: number): TimelineState => {
    if (at !== -1)
      return at > i || (at === i && i === last) ? "done" : at === i ? "current" : "todo";
    if (s.state === "failed") {
      const failedAt = s.version === null ? 1 : last;
      return i < failedAt ? "done" : i === failedAt ? "declined" : "todo";
    }
    if (s.state === "withdrawn") return i < 1 ? "done" : "skipped";
    return i < last ? "done" : "declined";
  };
  if (profile)
    return [
      {
        title: "Source sealed by you",
        state: stepState(0),
        line: `${s.files.length} file${s.files.length === 1 ? "" : "s"}, listed by a call your device signed`,
      },
      {
        title: "Built and sealed by Forgeron Cloud",
        state: stepState(1),
        line:
          s.digest === null ? (
            "Built for every Organization, then sealed."
          ) : (
            <Mono>{`${s.digest.slice(0, 19)}…`}</Mono>
          ),
      },
      {
        title: "On your profile",
        state: stepState(2),
        line:
          s.state === "published"
            ? "Private until you share it."
            : "A release of your profile once it is sealed.",
      },
    ];
  return [
    {
      title: "Review by Forgeron",
      state: stepState(0),
      line:
        s.decision === null
          ? "A person of Forgeron reads the listing, the permissions and tries the app."
          : `${s.decision.code} · ${s.decision.label}`,
    },
    {
      title: "In the Marketplace",
      state: stepState(1),
      line:
        s.state === "published"
          ? "Every Organization's admin can install it."
          : "Listed once the review approves it.",
    },
  ];
}

function Permissions({ s }: { s: Submission }) {
  const permissions = s.about?.permissions ?? [];
  if (permissions.length === 0)
    return <Faint>It asks for no permission beyond its own data.</Faint>;
  return (
    <Grid
      head={["Permission", "Level", "Why, as the app says"]}
      rows={permissions.map((p) => [
        <Mono key="p">{p.permission}</Mono>,
        <Tag
          key="l"
          tone={p.level === "sensitive" ? "amber" : p.level === "system" ? "red" : "gray"}
        >
          {p.level ?? "standard"}
        </Tag>,
        p.why ?? <Faint>No reason given</Faint>,
      ])}
    />
  );
}

function DecisionNotice({ s }: { s: Submission }) {
  const d = s.decision;
  if (s.state === "failed")
    return <Notice tone="red">{s.error ?? "The submission failed."}</Notice>;
  if (d === null) return null;
  const tone = s.state === "published" ? "green" : s.state === "rejected" ? "red" : "amber";
  return (
    <Notice tone={tone}>
      <b>{`${d.code} · ${d.label}`}</b>
      {d.reason === "" ? null : <> {d.reason}</>}
      <Faint>{` · ${minute(d.at)}`}</Faint>
    </Notice>
  );
}

/** Developer Program, Apps: the join form, then the apps of the profile. */
export function DeveloperAppsBody({ view }: { view: DeveloperView }) {
  if (view.developer === null)
    return (
      <>
        <Facts
          items={[
            [
              "Your apps",
              <>
                Published under your handle: <Mono>{`${view.handle}.<app>`}</Mono>
              </>,
            ],
            ["Each version", "Built and sealed by Forgeron Cloud, sealed by you, private at first"],
            ["Then", "Share it by link, make it public, ask for the Marketplace"],
            ["Trust level", "Developer, until a Partner program says more"],
          ]}
        />
        <form method="post" action="/developer/join" className="fg-b-col">
          <Field label="Publisher name" hint="The name the Marketplace shows under your apps.">
            {(control) => (
              <Input {...control} name="name" defaultValue={view.name} maxLength={80} required />
            )}
          </Field>
          <div className="fg-b-row">
            <Button type="submit" variant="primary">
              Join the Developer Program
            </Button>
          </div>
        </form>
      </>
    );
  return (
    <>
      <Facts
        items={[
          ["Publisher", view.developer.name],
          ["Handle", <Mono key="h">{`@${view.developer.handle}`}</Mono>],
          ["Member since", day(view.developer.joined)],
          [
            "Trust level",
            <Tag key="t" tone={view.partner?.state === "partner" ? "green" : "blue"}>
              {view.partner?.state === "partner" ? "Partner" : "Developer"}
            </Tag>,
          ],
        ]}
      />
      <PartnerBlock partner={view.partner} />
      {view.apps.length === 0 ? (
        <Empty
          stamp="marketplace"
          title="No app yet"
          text={
            <>
              Publish one from its folder with <Code>stackforge publish</Code>: Forgeron Cloud
              builds and seals it, and it lands here, private.
            </>
          }
        />
      ) : (
        <Grid
          head={["App", "Who installs it", "Latest", ""]}
          rows={view.apps.map((a) => [
            <div key="a" className="fg-b-col">
              <b>{a.releases[0]?.about.name || a.app}</b>
              <Mono>{a.app}</Mono>
            </div>,
            <VisibilityTag key="v" visibility={a.visibility} />,
            <Mono key="l">{a.latest}</Mono>,
            <LinkKey key="o" href={`/developer/apps/${a.app}`}>
              Open
            </LinkKey>,
          ])}
        />
      )}
      <Heading
        title="Publish a version"
        line={
          <>
            From the app's folder: <Code>stackforge publish --note "What it brings"</Code>. Then
            follow it here or with <Code>stackforge submissions</Code>.
          </>
        }
      />
      <form method="post" action="/developer/join" className="fg-b-row">
        <Input
          className="fg-grow"
          name="name"
          defaultValue={view.developer.name}
          maxLength={80}
          aria-label="Publisher name"
          required
        />
        <Button type="submit" variant="secondary" size="sm">
          Rename the publisher
        </Button>
      </form>
    </>
  );
}

/** Partner: the badge on the apps made public, asked for from the profile. */
function PartnerBlock({ partner }: { partner: PartnerRequest | null }) {
  if (partner?.state === "partner")
    return <Notice tone="green">You are a Partner: your public apps carry the badge.</Notice>;
  return (
    <>
      <Heading
        title="Become a Partner"
        line="A Partner badge shows on the apps you make public. Forgeron checks who is in your organization and applies stronger legal rules: one more level of trust."
      />
      {partner?.state === "asking" ? (
        <Notice tone="blue">Your request waits for a person of Forgeron.</Notice>
      ) : null}
      {partner?.state === "declined" ? (
        <Notice tone="amber">{`Not granted: ${partner.reason}`}</Notice>
      ) : null}
      {partner?.state === "asking" ? null : (
        <form method="post" action="/developer/partner" className="fg-b-col">
          <Field label="Your organization" hint="Who is in it, and what you publish.">
            {(control) => <Textarea {...control} name="note" rows={3} maxLength={2000} required />}
          </Field>
          <div className="fg-b-row">
            <Button type="submit" variant="secondary" size="sm">
              Ask to become a Partner
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

/** One app of the profile: who installs it, its link, its releases and their seals. */
export function AppBody({
  app,
  organizations,
  origin,
  error,
}: {
  app: ProfileEntry;
  /** The Organizations of the account, to install in. */
  organizations: { handle: string; name: string }[];
  origin: string;
  error?: string;
}) {
  const [, , line] = VISIBILITY[app.visibility];
  const release = app.releases[0];
  const link = app.share === null ? null : `${origin}/m/${app.app}?share=${app.share}`;
  const marketplace = app.visibility === "public" || app.visibility === "marketplace";
  return (
    <>
      {error === undefined ? null : <Notice tone="red">{error}</Notice>}
      <Facts
        items={[
          ["App", <Mono key="a">{app.app}</Mono>],
          ["Latest", <Mono key="l">{app.latest}</Mono>],
          ["Who installs it", <VisibilityTag key="v" visibility={app.visibility} />],
          ["Built by", release?.provenance === "developer" ? "You" : "Forgeron Cloud"],
        ]}
      />
      <Heading title="Who installs it" line={line} />
      <form method="post" action="/developer/apps/visibility" className="fg-b-row">
        <input type="hidden" name="app" value={app.app} />
        <Select
          name="visibility"
          defaultValue={app.visibility === "marketplace" ? "public" : app.visibility}
          aria-label="Who installs it"
          options={[
            { value: "private", label: "Private: only my Organizations" },
            { value: "shared", label: "Shared: whoever has the link" },
            { value: "public", label: "Public: anyone, from my profile" },
          ]}
        />
        <Button type="submit" variant="secondary" size="sm">
          Save
        </Button>
      </form>
      {app.visibility === "marketplace" ? (
        <Faint>Saving another choice takes the app out of the Marketplace.</Faint>
      ) : null}
      {link === null ? null : (
        <div className="fg-b-col">
          <Heading title="Link" line="Anyone with it installs this app on their Organization." />
          <Mono>{link}</Mono>
          <Post
            action="/developer/apps/share"
            label="New link (the old one stops working)"
            fields={{ app: app.app }}
          />
        </div>
      )}
      <Heading
        title="Marketplace"
        line={
          marketplace
            ? "A person of Forgeron reads a first version, or one that asks for a new permission. Any other is listed at once."
            : "Make the app public first: the Marketplace lists public apps."
        }
      />
      {marketplace ? (
        <form method="post" action="/developer/apps/marketplace" className="fg-b-col">
          <input type="hidden" name="app" value={app.app} />
          <Field label="A word for the reviewer" hint="What this version brings, how to try it.">
            {(control) => <Textarea {...control} name="note" rows={2} maxLength={2000} />}
          </Field>
          <div className="fg-b-row">
            <Button type="submit" variant="primary" size="sm">
              {`Ask for ${app.latest} in the Marketplace`}
            </Button>
          </div>
        </form>
      ) : null}
      <Heading title="Releases" line="Each one is sealed by your device and by Forgeron Cloud." />
      <Grid
        head={["Version", "Built by", "Sealed by your device", "Published"]}
        rows={app.releases.map((r) => [
          <Mono key="v">{r.version}</Mono>,
          r.provenance === "developer" ? "You" : "Forgeron Cloud",
          r.seal === null ? (
            <Faint>No seal</Faint>
          ) : (
            <span className="fg-b-col">
              <Mono>{r.seal.device}</Mono>
              <Faint>{minute(r.seal.at)}</Faint>
            </span>
          ),
          <Faint key="p">{minute(r.published)}</Faint>,
        ])}
      />
      {organizations.length === 0 ? null : (
        <>
          <Heading title="Install" line="In one of your Organizations, as its admin would." />
          <form method="post" action="/developer/apps/install" className="fg-b-row">
            <input type="hidden" name="app" value={app.app} />
            <Select
              name="org"
              aria-label="Organization"
              options={organizations.map((o) => ({
                value: o.handle,
                label: `${o.name} (${o.handle})`,
              }))}
            />
            <Button type="submit" variant="secondary" size="sm">
              Install
            </Button>
          </form>
        </>
      )}
    </>
  );
}

function SubmissionsTable({ list, base }: { list: Submission[]; base: string }) {
  return (
    <Grid
      head={["App", "Version", "State", "Sent", ""]}
      rows={list.map((s) => [
        <div key="a" className="fg-b-col">
          <b>{s.about?.name || s.app}</b>
          <Mono>{s.app}</Mono>
        </div>,
        s.version === null ? <Faint>…</Faint> : <Mono>{s.version}</Mono>,
        <span key="s" className="fg-b-row">
          <SubmissionTag state={s.state} />
          {s.decision === null ? null : <Faint>{s.decision.code}</Faint>}
        </span>,
        <Faint key="d">{minute(s.created)}</Faint>,
        <LinkKey key="o" href={`${base}/${s.id}`}>
          Open
        </LinkKey>,
      ])}
    />
  );
}

/** Developer Program, Submissions: every version the account sent, newest first. */
export function SubmissionsBody({ view }: { view: DeveloperView }) {
  if (view.submissions.length === 0)
    return (
      <Empty
        stamp="submissions"
        title="No submission"
        text={
          view.developer === null ? (
            <>Join the Developer Program in Apps, then publish an app from its folder.</>
          ) : (
            <>
              Publish an app from its folder with <Code>stackforge publish</Code>.
            </>
          )
        }
        holds={[
          "Each publication on your profile, and each Marketplace request",
          "Each decision, with its code and its reason",
        ]}
        {...(view.developer === null
          ? { action: <LinkKey href="/developer/apps">Join the Developer Program</LinkKey> }
          : {})}
      />
    );
  return <SubmissionsTable list={view.submissions} base="/developer/submissions" />;
}

/** One submission: its steps, the decision, what it asks for. */
export function SubmissionBody({ s, reviewer }: { s: Submission; reviewer?: boolean }) {
  return (
    <>
      <DecisionNotice s={s} />
      <Facts
        items={[
          ["App", <Mono key="a">{s.app}</Mono>],
          ["Version", s.version ?? "Known once built"],
          ["Asks for", s.target === "profile" ? "A release on your profile" : "The Marketplace"],
          ["Publisher", <Mono key="p">{`@${s.publisher}`}</Mono>],
          ["Sent", minute(s.created)],
        ]}
      />
      <div className="fg-frame">
        <div className="fc-finish">
          <Timeline compact>
            {steps(s).map((step) => (
              <TimelineItem key={step.title} state={step.state} title={step.title}>
                <p className="fg-muted">{step.line}</p>
              </TimelineItem>
            ))}
          </Timeline>
        </div>
      </div>
      {s.about === null ? null : (
        <>
          <Heading
            title={s.about.name || s.app}
            line={s.about.summary || <Faint>No summary in the manifest</Faint>}
          />
          <Permissions s={s} />
        </>
      )}
      <Heading
        title={s.target === "profile" ? "Note" : "Note for the reviewer"}
        line={s.note === "" ? <Faint>None</Faint> : s.note}
      />
      {!reviewer && ["uploading", "building", "waiting-seal", "in-review"].includes(s.state) ? (
        <div className="fg-b-row">
          <Post
            action="/developer/submissions/withdraw"
            label="Withdraw this submission"
            variant="secondary"
            fields={{ id: s.id }}
          />
        </div>
      ) : null}
    </>
  );
}

/** Review, for Forgeron's reviewers: what waits, oldest first, and the latest decisions. */
export function ReviewQueueBody({
  waiting,
  decided,
  partners,
}: {
  waiting: Submission[];
  decided: Submission[];
  partners: PartnerRequest[];
}) {
  return (
    <>
      {partners
        .filter((p) => p.state === "asking")
        .map((p) => (
          <form
            key={p.account}
            method="post"
            action="/developer/review/partner"
            className="fg-b-col"
          >
            <input type="hidden" name="account" value={p.account} />
            <Heading title={`Partner request: ${p.name} (@${p.handle})`} line={p.note} />
            <Field label="Reason" hint="Needed to refuse.">
              {(control) => <Textarea {...control} name="reason" rows={2} maxLength={2000} />}
            </Field>
            <div className="fg-b-row">
              <Button type="submit" name="answer" value="grant" variant="primary" size="sm">
                Grant Partner
              </Button>
              <Button type="submit" name="answer" value="refuse" variant="secondary" size="sm">
                Refuse
              </Button>
            </div>
          </form>
        ))}
      {waiting.length === 0 ? (
        <Empty
          stamp="success"
          title="Nothing waits"
          text="Every requested version has its decision."
        />
      ) : (
        <SubmissionsTable list={waiting} base="/developer/review" />
      )}
      {decided.length === 0 ? null : (
        <>
          <Heading title="Decided lately" />
          <SubmissionsTable list={decided} base="/developer/review" />
        </>
      )}
    </>
  );
}

/** One submission for a reviewer: the same page, and the decision form while it waits. */
export function ReviewBody({ s, error }: { s: Submission; error?: string }) {
  return (
    <>
      {error === undefined ? null : <Notice tone="red">{error}</Notice>}
      <SubmissionBody s={s} reviewer />
      {s.state !== "in-review" ? null : (
        <form method="post" action="/developer/review/decide" className="fg-b-col">
          <input type="hidden" name="id" value={s.id} />
          <Heading title="Decision" line="The developer reads the code and your reason." />
          <Field label="Code">
            {(control) => (
              <Select
                {...control}
                name="code"
                defaultValue="T-200"
                options={Object.entries(DECISIONS).map(([code, d]) => ({
                  value: code,
                  label: `${code} · ${d.label}`,
                }))}
              />
            )}
          </Field>
          <Field label="Reason" hint="Needed for any decision but T-200.">
            {(control) => <Textarea {...control} name="reason" rows={3} maxLength={2000} />}
          </Field>
          <div className="fg-b-row">
            <Button type="submit" variant="primary">
              Record the decision
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
