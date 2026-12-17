// The person's account: who they are for the Organization (name, address, teams) and the
// sessions they have open, with a way to end the ones they no longer use.
import {
  Badge,
  Blueprint,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link } from "@stackforge/sdk/pages";
import { useCallback, useEffect, useState } from "react";

import {
  ago,
  loadAccount,
  methodName,
  signOutOthers,
  signOutSession,
  type Account as Data,
} from "../../../../shared/ui/account.ts";
import { Frame, Loading } from "../../../../shared/ui/frame.tsx";

function Account() {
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
  if (!data) {
    return (
      <Frame title="Your account">
        <Loading error={error} />
      </Frame>
    );
  }
  const now = Date.now() / 1000;
  const others = data.sessions.filter((s) => !s.current);
  return (
    <Frame
      title="Your account"
      lead={
        <>
          <Link to="/">Back to your apps</Link>
        </>
      }
    >
      <div className="hb-stack">
        {error ? <p className="hb-error">{error.message}</p> : null}
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <CardDescription>How the Organization knows you. An admin changes it.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="hb-rows">
              <div className="hb-row">
                <div>
                  <small>Name</small>
                  {data.person.name ?? "No name yet"}
                </div>
              </div>
              <div className="hb-row">
                <div>
                  <small>Email</small>
                  {data.person.email}
                </div>
              </div>
              <div className="hb-row">
                <div>
                  <small>Teams</small>
                  <span className="hb-teams">
                    {data.person.teams.length === 0
                      ? "None"
                      : data.person.teams.map((team) => (
                          <Badge key={team.id} tone="neutral">
                            {team.name}
                          </Badge>
                        ))}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sessions</CardTitle>
            <CardDescription>
              Where you are signed in. Ending a session signs that browser out of every app.
            </CardDescription>
            {others.length > 0 ? (
              <CardAction>
                <Button disabled={busy} onClick={() => run(() => signOutOthers())}>
                  Sign out of the others
                </Button>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent>
            <div className="hb-rows">
              {data.sessions.map((session) => (
                <div key={session.id} className="hb-row">
                  <div>
                    {methodName(session.method)}
                    {session.current ? (
                      <>
                        {" "}
                        <Badge tone="success">This browser</Badge>
                      </>
                    ) : null}
                    <small>
                      Signed in {ago(session.created, now)}, last used {ago(session.lastUsed, now)}
                      {session.apps.length > 0 ? ` · ${session.apps.join(", ")}` : ""}
                    </small>
                  </div>
                  {session.current ? null : (
                    <Button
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
              <div className="hb-empty">
                <Blueprint scene="done" scale={1.5} />
                <span>This browser is the only one signed in.</span>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </Frame>
  );
}

export const account = page(
  { name: "account", path: "/account", title: "Your account", access: "read" },
  Account,
);
