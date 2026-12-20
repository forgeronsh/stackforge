// The person's account: who they are for the Organization (name, address, teams) and the
// sessions they have open, with a way to end the ones they no longer use. An app of its own in
// the switcher, in the same frame as the others (the workspace prototype's Your account).
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import { page } from "@stackforge/sdk";
import { useLauncher } from "@stackforge/sdk/pages";
import { useCallback, useEffect, useState } from "react";

import {
  ago,
  loadAccount,
  methodName,
  signOutOthers,
  signOutSession,
  type Account as Data,
} from "../../../../shared/ui/account.ts";
import { AccountFrame, Loading } from "../../../../shared/ui/frame.tsx";

function Account() {
  const launcher = useLauncher();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    loadAccount().then(setData, setError);
  }, []);
  useEffect(reload, [reload]);
  const run = (task: () => Promise<void>) => {
    setBusy(true);
    task()
      .then(reload, setError)
      .finally(() => setBusy(false));
  };
  if (!launcher || !data) return <Loading error={error} />;
  const now = Date.now() / 1000;
  const others = data.sessions.filter((s) => !s.current);
  const name = data.person.name ?? data.person.email ?? "";
  return (
    <AccountFrame
      launcher={launcher}
      title={
        <>
          <span className="fg-faint">Your account</span>
          <span className="fg-faint">/</span>
          <b>Profile</b>
        </>
      }
    >
      {error ? <p className="fg-ws-error">{error.message}</p> : null}
      <div className="fg-slab fg-ws-card">
        <div className="fg-frow" style={{ borderBottom: 0 }}>
          <Avatar name={name} size={36} />
          <div>
            <b>{data.person.name ?? "No name yet"}</b>
            <p>{data.person.email}</p>
          </div>
          <span className="fg-ws-line">
            {data.person.teams.length === 0 ? (
              <span className="fg-faint">No team</span>
            ) : (
              data.person.teams.map((team) => (
                <Badge key={team.id} variant="outline">
                  {team.name}
                </Badge>
              ))
            )}
          </span>
        </div>
      </div>
      <p className="fg-faint">How the Organization knows you. An admin changes it.</p>
      <section className="fg-sect">
        <div className="fg-ws-head">
          <div className="fg-b-col">
            <h5 className="fg-b-h3">Sessions</h5>
            <p className="fg-muted">
              Where you are signed in. Ending a session signs that browser out of every app.
            </p>
          </div>
          {others.length > 0 ? (
            <span className="fg-ws-head-end">
              <Button size="sm" disabled={busy} onClick={() => run(() => signOutOthers())}>
                Sign out of the others
              </Button>
            </span>
          ) : null}
        </div>
        <div className="fg-rows">
          {data.sessions.map((session) => (
            <div key={session.id} className="fg-frow">
              <div>
                <b>
                  {methodName(session.method)}{" "}
                  {session.current ? <Badge tone="success">This browser</Badge> : null}
                </b>
                <p>
                  Signed in {ago(session.created, now)}, last used {ago(session.lastUsed, now)}
                  {session.apps.length > 0 ? ` · ${session.apps.join(", ")}` : ""}
                </p>
              </div>
              {session.current ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => signOutSession(session.id))}
                >
                  Sign out
                </Button>
              )}
            </div>
          ))}
        </div>
        {others.length === 0 ? (
          <div className="fg-bempty">
            <Blueprint scene="done" />
            <b>Only this browser</b>
            <p>This browser is the only one signed in.</p>
          </div>
        ) : null}
      </section>
    </AccountFrame>
  );
}

export const account = page(
  { name: "account", path: "/account", title: "Your account", access: "read" },
  Account,
);
