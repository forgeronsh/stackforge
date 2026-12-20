// One app: who gets which role (Access), and its versions (Versions): the one waiting with what
// it asks for beyond the live one, approve or decline it; the kept ones, roll back to one.
import { Alert } from "@stackforge/ui/alert";
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@stackforge/ui/card";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Table } from "@stackforge/ui/table";
import { Tabs } from "@stackforge/ui/tabs";
import { page } from "@stackforge/sdk";
import { useAction, useParams, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Empty, Loading, Shell, failure, when, Crumbs } from "../../../../shared/ui/shell.tsx";
import type { listTeams } from "../../../people/index.ts";
import type { approveVersion } from "../../actions/approve-version.action.ts";
import type { declineVersion } from "../../actions/decline-version.action.ts";
import type { rollBack } from "../../actions/roll-back.action.ts";
import type { setAccess } from "../../actions/set-access.action.ts";
import type { getVersions } from "../../queries/get-versions.query.ts";
import type { listApps } from "../../queries/list-apps.query.ts";
import { grantOf, roleOptions, subjectLabel, type AppView } from "../../../../shared/ui/roles.ts";

const CHANGE = {
  new: { tone: "warning", label: "New" },
  widened: { tone: "warning", label: "Wider" },
  same: { tone: "neutral", label: "Same" },
} as const;

function Access(props: { app: AppView }) {
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const access = useAction<typeof setAccess>("apps.setAccess");
  const [error, setError] = useState<string | null>(null);
  const names = new Map((teams.data?.teams ?? []).map((t) => [t.id, t.name]));
  const subjects = ["everyone", ...[...names.keys()].map((id) => `team:${id}`)];
  return (
    <div className="fg-ws-stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <p className="fg-faint">
        {props.app.name} declares {props.app.profiles.length} roles. A person gets every level of
        each of their teams' roles.
      </p>
      {subjects.map((subject) => {
        const grant = grantOf(props.app.access, subject);
        return (
          <div key={subject} className="fg-ws-line" style={{ justifyContent: "space-between" }}>
            <span>{subjectLabel(subject, names)}</span>
            <SelectMenu
              label={`Role of ${subjectLabel(subject, names)}`}
              options={roleOptions(props.app)}
              value={
                grant === null ? "none" : grant.kind === "profile" ? grant.profile : grant.kind
              }
              onChange={(value) =>
                value &&
                void access
                  .run({
                    app: props.app.id,
                    subject,
                    grant:
                      value === "all" || value === "none"
                        ? { kind: value }
                        : { kind: "profile", profile: value },
                  })
                  .then(() => setError(null))
                  .catch((e: unknown) => setError(failure(e)))
              }
            />
          </div>
        );
      })}
    </div>
  );
}

function Versions(props: { app: AppView }) {
  const versions = useQuery<typeof getVersions>("apps.versions", { app: props.app.id });
  const approve = useAction<typeof approveVersion>("apps.approve");
  const decline = useAction<typeof declineVersion>("apps.decline");
  const back = useAction<typeof rollBack>("apps.rollback");
  const [error, setError] = useState<string | null>(null);
  const report = (e: unknown) => setError(failure(e));
  if (!props.app.installed) {
    return (
      <Empty
        scene="parts"
        title="Not installed from sealed bundles"
        description="This app runs from its folder: it has no versions to approve or roll back."
      />
    );
  }
  const data = versions.data;
  const waiting = data?.waiting ?? null;
  return (
    <div className="fg-ws-stack">
      <Loading error={versions.error} loading={versions.loading && !data} />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {waiting ? (
        <Card>
          <CardHeader>
            <CardTitle>Version {waiting.version.version} waits for you</CardTitle>
            <CardDescription>
              It asks for more than the live version. Until you approve it, the live version keeps
              serving.
            </CardDescription>
            <div className="fg-ws-line">
              <TrustBadge level={waiting.version.trust_level} />
              {waiting.version.trust_note === "SF6018" ? (
                <span className="fg-faint">
                  It asks for more than its Partner approval allows, so it shows as Developer.
                </span>
              ) : null}
              {waiting.version.trust_note === "SF6017" ? (
                <span className="fg-faint">
                  Its Partner approval is not valid, so it shows as Developer.
                </span>
              ) : null}
            </div>
            <CardAction>
              <div className="fg-ws-line">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={decline.pending}
                  onClick={() => void decline.run({ app: props.app.id }).catch(report)}
                >
                  Decline
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={approve.pending}
                  onClick={() => void approve.run({ app: props.app.id }).catch(report)}
                >
                  Approve
                </Button>
              </div>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="fg-ws-stack fg-ws-list" aria-label="What it asks for">
              {waiting.permissions.map((p) => (
                <li key={p.permission} className="fg-ws-line">
                  <Badge tone={CHANGE[p.change].tone} dot>
                    {CHANGE[p.change].label}
                  </Badge>
                  <span className="fg-mono">{p.permission}</span>
                  {p.level ? <span className="fg-faint">{p.level}</span> : null}
                  {p.why ? <span>{p.why}</span> : null}
                </li>
              ))}
            </ul>
            {waiting.added
              .filter((line) => line.startsWith("SF"))
              .map((line) => (
                <p key={line} className="fg-faint">
                  {line}
                </p>
              ))}
          </CardContent>
        </Card>
      ) : null}
      {data ? (
        <Table
          label="Versions"
          rows={[
            ...(data.live ? [{ ...data.live, live: true }] : []),
            ...data.kept.map((v) => ({ ...v, live: false })),
          ]}
          rowKey={(v) => v.digest}
          empty={<span className="fg-faint">No version installed yet.</span>}
          columns={[
            { key: "version", header: "Version", mono: true },
            {
              key: "state",
              header: "",
              render: (v) =>
                v.live ? (
                  <Badge tone="success" dot>
                    Live
                  </Badge>
                ) : (
                  <Badge>Kept</Badge>
                ),
            },
            {
              key: "received_at",
              header: "Received",
              render: (v) => <span className="fg-faint">{when(v.received_at)}</span>,
            },
            {
              key: "trust_level",
              header: "Trust",
              render: (v) => <TrustBadge level={v.trust_level} />,
            },
            { key: "distribution", header: "Seal", render: (v) => v.distribution },
            {
              key: "actions",
              header: "",
              align: "end",
              render: (v) =>
                v.live ? null : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={back.pending}
                    onClick={() =>
                      void back.run({ app: props.app.id, to: v.version }).catch(report)
                    }
                  >
                    Roll back
                  </Button>
                ),
            },
          ]}
        />
      ) : null}
    </div>
  );
}

/** Who stands behind a version: Forgeron (Official), a reviewed partner, or its developer. */
function TrustBadge(props: { level: "official" | "partner" | "developer" | undefined }) {
  if (props.level === "official") return <Badge tone="success">Official</Badge>;
  if (props.level === "partner") return <Badge tone="info">Partner</Badge>;
  return <Badge>Developer</Badge>;
}

function App() {
  const { id } = useParams<{ id: string }>();
  const apps = useQuery<typeof listApps>("apps.list", {});
  const [tab, setTab] = useState("access");
  const app = apps.data?.find((a) => a.id === id);
  return (
    <Shell title={<Crumbs parts={[["Apps", "/apps"], [app?.name ?? id]]} />}>
      {app ? (
        <div className="fg-ws-head">
          <div className="fg-b-row">
            <AppMark app={{ name: app.name }} size={36} system={app.app_id === "forgeron.admin"} />
            <div className="fg-b-col">
              <h2 className="fg-b-h2">{app.name}</h2>
              <p className="fg-faint fg-mono">
                {app.app_id} · {app.version}
              </p>
            </div>
          </div>
        </div>
      ) : null}
      <Loading error={apps.error} loading={apps.loading && !apps.data} />
      {apps.data && !app ? (
        <Empty scene="lost" title="No such app" description={`No app ${id} on this server.`} />
      ) : null}
      {app ? (
        <Tabs
          label={app.name}
          tabs={[
            { id: "access", label: "Access" },
            {
              id: "versions",
              label: app.waiting ? "Versions · waiting" : "Versions",
            },
          ]}
          value={tab}
          onChange={setTab}
        >
          {tab === "access" ? <Access app={app} /> : <Versions app={app} />}
        </Tabs>
      ) : null}
    </Shell>
  );
}

export const appPage = page({ name: "app", path: "/apps/:id", title: "App", access: "read" }, App);
