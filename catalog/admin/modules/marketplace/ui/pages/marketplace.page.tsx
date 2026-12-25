// Marketplace: Forgeron's apps this Organization can install. An admin reads what an app asks for
// before installing it; anyone else asks the admins, with a line on why. Requests wait here.
import { Alert } from "@stackforge/ui/alert";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { page } from "@stackforge/sdk";
import { useAction, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import {
  AppIcon,
  Empty,
  Head,
  Loading,
  Section,
  Shell,
  failure,
  when,
} from "../../../../shared/ui/shell.tsx";
import type { dismissRequests } from "../../actions/dismiss-requests.action.ts";
import type { installApp } from "../../actions/install-app.action.ts";
import type { requestApp } from "../../actions/request-app.action.ts";
import type { listMembers } from "../../../people/index.ts";
import type { listMarketplace } from "../../queries/list-marketplace.query.ts";

const LEVEL = { sensitive: "warning", system: "danger" } as const;

function Marketplace() {
  const list = useQuery<typeof listMarketplace>("marketplace.list", {});
  const install = useAction<typeof installApp>("marketplace.install");
  const ask = useAction<typeof requestApp>("marketplace.request");
  const dismiss = useAction<typeof dismissRequests>("marketplace.dismiss");
  // Refused to anyone but an admin, whose list alone holds other people's requests.
  const members = useQuery<typeof listMembers>("people.members", {});
  const nameOf = (id: string) => {
    const person = members.data?.people.find((m) => m.id === id);
    if (person) return person.name || person.email;
    return members.data ? "Someone who left" : members.error ? "You" : "…";
  };
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const apps = list.data?.apps ?? [];
  const requests = list.data?.requests ?? [];
  // Only an admin's list holds other people's requests; a member's holds their own.
  const run = (work: Promise<unknown>, after: () => void = () => {}) =>
    work
      .then(() => {
        setError(null);
        setOpen(null);
        setNote("");
        after();
      })
      .catch((e: unknown) => setError(failure(e)));
  return (
    <Shell title="Marketplace">
      <Head
        title="Marketplace"
        sub="Forgeron's apps for your Organization. Read what an app asks for, then install it, or ask the admins."
      />
      <Loading error={list.error} loading={list.loading && !list.data} />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {list.data && apps.length === 0 ? (
        <Empty
          scene="tray"
          title="Nothing to install yet"
          description="Forgeron's apps show up here as they are sealed."
        />
      ) : null}
      {apps.length > 0 ? (
        <div className="adm-list">
          {apps.map((app) => (
            <div key={app.app_id} className="adm-row">
              <div
                className="fg-ws-line"
                style={{ justifyContent: "space-between", width: "100%" }}
              >
                <span className="fg-ws-line">
                  <AppIcon id={app.app_id.replace(/^forgeron\./, "")} name={app.name} size={32} />
                  <span className="fg-ws-row-t">
                    <span>
                      {app.name} <span className="fg-faint fg-mono">{app.version}</span>
                    </span>
                    <span className="fg-faint">{app.summary}</span>
                  </span>
                </span>
                <span className="fg-ws-line">
                  <Badge tone="info">By Forgeron</Badge>
                  {app.requests > 0 ? (
                    <Badge tone="warning" dot>
                      {app.requests === 1 ? "1 request" : `${app.requests} requests`}
                    </Badge>
                  ) : null}
                  {app.installed ? (
                    <Badge tone="success" dot>
                      Installed
                    </Badge>
                  ) : app.requested ? (
                    <Badge tone="neutral">You asked</Badge>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => setOpen(open === app.app_id ? null : app.app_id)}
                    >
                      {open === app.app_id ? "Close" : "Review"}
                    </Button>
                  )}
                </span>
              </div>
              {open === app.app_id && !app.installed ? (
                <div className="fg-ws-stack">
                  <b>{app.name} asks for</b>
                  {app.permissions.length === 0 ? (
                    <p className="fg-muted">Nothing beyond the roles of its own members.</p>
                  ) : (
                    app.permissions.map((p) => (
                      <div key={p.permission} className="fg-ws-line">
                        <Badge tone={LEVEL[p.level as keyof typeof LEVEL] ?? "neutral"}>
                          {p.level ?? "standard"}
                        </Badge>
                        <span className="fg-mono">{p.permission}</span>
                        <span className="fg-muted">{p.why}</span>
                      </div>
                    ))
                  )}
                  <p className="fg-faint">
                    Sealed by Forgeron. Members get a role in it from Roles and permissions; an
                    admin can remove it later.
                  </p>
                  <div className="fg-ws-line">
                    <Input
                      aria-label="Why do you need it?"
                      placeholder="Why do you need it? (optional)"
                      maxLength={280}
                      value={note}
                      onChange={(e) => setNote(e.currentTarget.value)}
                    />
                    <Button
                      variant="secondary"
                      onClick={() => void run(ask.run({ app: app.app_id, note }))}
                    >
                      Ask the admins
                    </Button>
                    <Button onClick={() => void run(install.run({ app: app.app_id }))}>
                      Install {app.name}
                    </Button>
                  </div>
                  <p className="fg-faint">Installing is for admins: anyone else is refused.</p>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {requests.length > 0 ? (
        <Section title="Requests">
          {requests.map((r) => (
            <div
              key={`${r.app_id}-${r.person}`}
              className="adm-row"
              style={{ justifyContent: "space-between" }}
            >
              <span>
                <b>{nameOf(r.person)}</b> asked for{" "}
                <b>{apps.find((a) => a.app_id === r.app_id)?.name ?? r.app_id}</b>
                {r.note ? <span className="fg-muted">: {r.note}</span> : null}
                <span className="fg-faint"> · {when(r.requested_at)}</span>
              </span>
              <Button variant="secondary" onClick={() => void run(dismiss.run({ app: r.app_id }))}>
                Dismiss
              </Button>
            </div>
          ))}
        </Section>
      ) : null}
    </Shell>
  );
}

export const marketplacePage = page(
  { name: "marketplace", path: "/marketplace", title: "Marketplace", access: "request" },
  Marketplace,
);
