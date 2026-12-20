// The audit log of every app, newest first: who, what, on what, allowed or refused. Filters by
// member, app and decision; older events page in below.
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Table } from "@stackforge/ui/table";
import { page } from "@stackforge/sdk";
import { useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Empty, Head, Loading, Shell, when } from "../../../../shared/ui/shell.tsx";
import type { listApps } from "../../../apps/index.ts";
import type { listMembers } from "../../../people/index.ts";
import type { searchAudit } from "../../queries/search-audit.query.ts";

interface Event {
  seq: number;
  at: string;
  app_id: string;
  op: string;
  resource: string | null;
  decision: "allow" | "deny";
  reason: string | null;
  actor: { kind: string; id: string | null };
  permission: string | null;
  hash: string;
}

const ALL = "*";

function Audit() {
  const members = useQuery<typeof listMembers>("people.members", {});
  const apps = useQuery<typeof listApps>("apps.list", {});
  const [person, setPerson] = useState(ALL);
  const [app, setApp] = useState(ALL);
  const [decision, setDecision] = useState(ALL);
  const [before, setBefore] = useState<string | undefined>(undefined);
  const events = useQuery<typeof searchAudit>("audit.search", {
    ...(person === ALL ? {} : { person }),
    ...(app === ALL ? {} : { app }),
    ...(decision === ALL ? {} : { decision: decision as "allow" | "deny" }),
    ...(before === undefined ? {} : { before }),
    limit: 50,
  });
  const names = new Map(
    (members.data?.people ?? []).map((p) => [p.id, p.name ?? p.email] as const),
  );
  const rows = (events.data?.events ?? []) as Event[];
  const reset = (set: (v: string) => void) => (v: string | null) => {
    set(v ?? ALL);
    setBefore(undefined);
  };
  return (
    <Shell title="Audit log">
      <Head
        title="Audit log"
        sub="Who did what in every app: the sensitive actions, the permissions and the calls from assistants."
      />
      <div className="fg-ws-line">
        <SelectMenu
          label="Member"
          showLabel
          size="sm"
          options={[
            { value: ALL, label: "Everyone" },
            ...(members.data?.people ?? []).map((p) => ({ value: p.id, label: p.name ?? p.email })),
          ]}
          value={person}
          onChange={reset(setPerson)}
        />
        <SelectMenu
          label="App"
          showLabel
          size="sm"
          options={[
            { value: ALL, label: "Every app" },
            ...(apps.data ?? []).map((a) => ({ value: a.id, label: a.name })),
          ]}
          value={app}
          onChange={reset(setApp)}
        />
        <SelectMenu
          label="Decision"
          showLabel
          size="sm"
          options={[
            { value: ALL, label: "Any" },
            { value: "allow", label: "Allowed" },
            { value: "deny", label: "Refused" },
          ]}
          value={decision}
          onChange={reset(setDecision)}
        />
      </div>
      <Loading error={events.error} loading={events.loading && !events.data} />
      {events.data && rows.length === 0 ? (
        <Empty scene="search" title="Nothing here" description="No event matches these filters." />
      ) : null}
      {rows.length > 0 ? (
        <Table
          label="Audit log"
          rows={rows}
          rowKey={(e) => e.hash}
          columns={[
            {
              key: "at",
              header: "When",
              render: (e) => <span className="fg-faint">{when(e.at)}</span>,
            },
            {
              key: "actor",
              header: "Who",
              render: (e) =>
                e.actor.id === null ? (
                  <span className="fg-faint">{e.actor.kind}</span>
                ) : (
                  (names.get(e.actor.id) ?? e.actor.id)
                ),
            },
            { key: "app_id", header: "App", mono: true },
            {
              key: "op",
              header: "What",
              render: (e) => (
                <span>
                  <span className="fg-mono">{e.op}</span>{" "}
                  {e.resource ? <span className="fg-faint">{e.resource}</span> : null}
                </span>
              ),
            },
            {
              key: "decision",
              header: "Decision",
              render: (e) =>
                e.decision === "allow" ? (
                  <Badge tone="success" dot>
                    Allowed
                  </Badge>
                ) : (
                  <Badge tone="danger" dot>
                    Refused{e.reason ? ` · ${e.reason}` : ""}
                  </Badge>
                ),
            },
          ]}
        />
      ) : null}
      {events.data?.more ? (
        <div className="fg-ws-line">
          <Button size="sm" onClick={() => setBefore(rows.at(-1)?.at)}>
            Older events
          </Button>
        </div>
      ) : null}
    </Shell>
  );
}

export const auditPage = page(
  { name: "audit", path: "/audit", title: "Audit log", access: "read" },
  Audit,
);
