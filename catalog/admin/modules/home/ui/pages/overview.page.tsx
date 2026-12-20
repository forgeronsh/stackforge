// Overview: the Organization at a glance. What waits for an admin (versions that ask for more,
// invitations not taken yet), its figures, and the last things done in its apps.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { page } from "@stackforge/sdk";
import { Link, useLauncher, useQuery } from "@stackforge/sdk/pages";

import type { listApps } from "../../../apps/index.ts";
import type { searchAudit } from "../../../audit/index.ts";
import type { listMembers, listTeams } from "../../../people/index.ts";
import { Empty, Head, Loading, Shell, when } from "../../../../shared/ui/shell.tsx";

function Stat(props: { label: string; value: string; hint: string; to: string }) {
  return (
    <div data-slot="stat" className="fg-stat">
      <p className="fg-stat-label">{props.label}</p>
      <p className="fg-stat-value">{props.value}</p>
      <p className="fg-stat-hint">
        <Link to={props.to}>{props.hint}</Link>
      </p>
    </div>
  );
}

/** What an admin did that changes something: reads of Administration itself are left out. */
const READS = /\.(list|search|get|teams|members)$/;

function Overview() {
  const launcher = useLauncher();
  const members = useQuery<typeof listMembers>("people.members", {});
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const apps = useQuery<typeof listApps>("apps.list", {});
  const audit = useQuery<typeof searchAudit>("audit.search", { limit: 50 });
  const people = members.data?.people ?? [];
  const invitations = members.data?.invitations ?? [];
  const waiting = (apps.data ?? []).filter((app) => app.waiting);
  const names = new Map(people.map((p) => [p.id, p.name ?? p.email]));
  const needs = waiting.length + invitations.length;
  const done = (audit.data?.events ?? []).filter((event) => !READS.test(event.op)).slice(0, 6);
  return (
    <Shell title="Overview">
      <Head
        title={launcher?.organization.name ?? "Overview"}
        sub="What waits for you, the Organization in figures, and what was done last."
      />
      <Loading
        error={members.error ?? apps.error}
        loading={(members.loading && !members.data) || (apps.loading && !apps.data)}
      />
      <div
        className="fg-ws-cards"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}
      >
        <Stat
          label="Members"
          value={String(people.filter((p) => !p.disabled).length)}
          hint={`${people.filter((p) => p.disabled).length} turned off`}
          to="/members"
        />
        <Stat
          label="Teams"
          value={String(teams.data?.teams.length ?? 0)}
          hint="Each gets roles in apps"
          to="/teams"
        />
        <Stat
          label="Apps"
          value={String(apps.data?.length ?? 0)}
          hint={waiting.length === 0 ? "All up to date" : `${waiting.length} waiting for you`}
          to="/apps"
        />
        <Stat
          label="Invitations"
          value={String(invitations.length)}
          hint="Not taken yet"
          to="/members"
        />
      </div>
      <div className="fg-slab fg-ws-card">
        <span className="fg-b-row">
          <b>Needs you</b>
          <span className="fg-sp fg-faint">{needs}</span>
        </span>
        {needs === 0 ? (
          <p className="fg-muted">Nothing waits for you.</p>
        ) : (
          <>
            {waiting.map((app) => (
              <Link key={app.id} to={`/apps/${app.id}`} className="fg-ws-row-link">
                <AppMark app={{ name: app.name }} size={24} />
                <span className="fg-ws-row-t">
                  <span>A new version of {app.name} asks for more</span>
                  <span className="fg-faint">Approve it, or keep {app.version}.</span>
                </span>
                <Button size="sm">Review</Button>
              </Link>
            ))}
            {invitations.map((invitation) => (
              <Link key={invitation.id} to="/members" className="fg-ws-row-link">
                <span className="fg-ws-row-t">
                  <span>{invitation.email} has not joined yet</span>
                  <span className="fg-faint">The link expires {when(invitation.expires_at)}.</span>
                </span>
                <Badge tone="warning">Invited</Badge>
              </Link>
            ))}
          </>
        )}
      </div>
      <div className="fg-slab fg-ws-card">
        <span className="fg-b-row">
          <b>Last done</b>
          <Link to="/audit" className="fg-sp fg-faint">
            Audit log
          </Link>
        </span>
        {audit.data && done.length === 0 ? (
          <Empty
            scene="search"
            title="Nothing yet"
            description="What members do in apps shows here."
          />
        ) : null}
        {done.map((event) => (
          <div key={event.seq} className="fg-ws-row-link">
            <span className="fg-ws-row-t">
              <span>
                <span className="fg-mono">{event.op}</span>{" "}
                <span className="fg-faint">in {event.app_id}</span>
              </span>
              <span className="fg-faint">
                {event.actor.id === null
                  ? event.actor.kind
                  : (names.get(event.actor.id) ?? event.actor.id)}
                {" · "}
                {when(event.at)}
              </span>
            </span>
            {event.decision === "deny" ? <Badge tone="danger">Refused</Badge> : null}
          </div>
        ))}
      </div>
    </Shell>
  );
}

export const overviewPage = page(
  { name: "overview", path: "/", title: "Overview", access: "read" },
  Overview,
);
