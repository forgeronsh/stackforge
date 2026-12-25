// One request: what is asked, what deserves a look, the talk, its approval beside it and, held at
// the bottom, what the person can do.
import { Attachment01Icon } from "@forgeron/icons";
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { useSyncExternalStore } from "react";

import { euro, turnOf } from "../../../shared/flow/flow.ts";
import { shown } from "../../../shared/flow/form.ts";
import { Face, People, useApp, usePeople } from "../../../shared/ui/app.tsx";
import { Flow, StatusBadge, TypeMark } from "../../../shared/ui/flow-view.tsx";
import { heldStore } from "../../../shared/ui/held.ts";
import { useKept } from "../../../shared/ui/kept.ts";
import { sayError } from "../../../shared/ui/notices.ts";
import { Waiting } from "../../../shared/ui/patterns.tsx";
import { when } from "../../../shared/ui/time.ts";
import type { openFile } from "../actions/open-file.action.ts";
import type { getRequest } from "../queries/get-request.query.ts";
import { Checks, TeamDays, type Found } from "./checks.tsx";
import { Comments } from "./comments.tsx";
import { DecideBar } from "./decide-bar.tsx";

export const useRequest = (id: string) =>
  useKept<typeof getRequest>("requests.get", { id }, { live: "requests" });

export function Files({ request }: { request: Found["request"] }) {
  const open = useAction<typeof openFile>("requests.openFile");
  if (request.files.length === 0) return null;
  return (
    <span className="rq-files">
      {request.files.map((f) => (
        <Button
          key={f.key}
          size="sm"
          onClick={() =>
            void open
              .run({ id: request.id, key: f.key })
              .then(({ url }) => window.location.assign(url), sayError)
          }
        >
          <Icon icon={Attachment01Icon} size={12} variant="mono" />
          {f.name}
        </Button>
      ))}
    </span>
  );
}

function Head({ request }: { request: Found["request"] }) {
  const { me } = useApp();
  const { get, name } = usePeople();
  const { status } = request;
  const mine = (status === "waiting" || status === "doing") && turnOf(request.steps, me);
  const team = get(request.byId)?.team;
  return (
    <header className="rq-top">
      <span className="rq-kind">
        <TypeMark icon={request.icon} />
        {request.typeName}
        {mine ? null : <StatusBadge status={status} />}
      </span>
      <div className="rq-title">
        <h2>{request.title}</h2>
        {request.amount === null ? null : <strong>{euro(request.amount)}</strong>}
      </div>
      <span className="rq-by">
        <Face id={request.byId} />
        <b>{name(request.byId)}</b>
        <span className="fg-faint">
          {[team, request.sentAt ? when(request.sentAt) : null].filter(Boolean).join(", ")}
        </span>
      </span>
    </header>
  );
}

const nothing = () => {};

export function RequestView({ id, after = nothing }: { id: string; after?: () => void }) {
  const { data, error } = useRequest(id);
  const held = useSyncExternalStore(heldStore.subscribe, heldStore.hidden).has(id);
  if (!data) return <Waiting error={error} />;
  const { request, notes, warn, ok, team, people } = data;
  const facts = shown(request.fields, request.values);
  return (
    <People of={people}>
      <div className="rq-box">
        <div className="rq-req">
          <div className="rq-main">
            <div className="rq-page">
              <Head request={request} />
              <Checks warn={warn} ok={ok} />
              {team ? <TeamDays team={team} /> : null}
              {facts.length > 0 ? (
                <dl className="rq-facts">
                  {facts.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <Files request={request} />
              <Comments request={request} notes={notes} />
            </div>
            {held ? null : <DecideBar request={request} after={after} />}
          </div>
          <aside className="rq-side" aria-label="Approval">
            <h3>Approval</h3>
            <Flow
              steps={request.steps}
              after={request.after}
              sent={request.sentAt ? { by: request.byId, at: request.sentAt } : undefined}
              over={request.status === "approved" || request.status === "doing"}
            />
          </aside>
        </div>
      </div>
    </People>
  );
}
