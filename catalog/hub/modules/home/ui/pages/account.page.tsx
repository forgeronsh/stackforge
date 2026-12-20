// The person's account: who they are for the Organization (name, address, teams) and the
// sessions they have open, with a way to end the ones they no longer use, and the keys apps ask
// each person for (the Vault): given here, sealed, never shown again. An app of its own in
// the switcher, in the same frame as the others (the workspace prototype's Your account).
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { page } from "@stackforge/sdk";
import { useLauncher } from "@stackforge/sdk/pages";
import { useCallback, useEffect, useState } from "react";

import {
  ago,
  deleteOwnSecret,
  loadAccount,
  methodName,
  signOutOthers,
  setOwnSecret,
  signOutSession,
  type Account as Data,
  type PersonSecret,
} from "../../../../shared/ui/account.ts";
import { AccountFrame, Loading } from "../../../../shared/ui/frame.tsx";

/** Asks for one of the person's keys: typed once, sealed, never shown again. */
function OwnSecretValue(props: { secret: PersonSecret; onClose: (saved: boolean) => void }) {
  const { secret } = props;
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    setOwnSecret(secret.app, secret.name, value)
      .then(
        () => props.onClose(true),
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      title={secret.set ? `Replace ${secret.label}` : `Give ${secret.label}`}
      description={`For ${secret.appName}, in your name only. Sealed in the Vault: nobody sees it again, you included.`}
      onClose={() => props.onClose(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || value === ""} onClick={save}>
            {secret.set ? "Replace" : "Save"}
          </Button>
        </>
      }
    >
      <Field label={secret.label} hint={secret.help ?? undefined} error={error ?? undefined}>
        {(control) => (
          <Input
            {...control}
            type="password"
            mono
            autoComplete="off"
            spellCheck={false}
            value={value}
            autoFocus
            onChange={(e) => setValue(e.currentTarget.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

function Account() {
  const launcher = useLauncher();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [giving, setGiving] = useState<PersonSecret | null>(null);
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
  const secrets = data.secrets ?? [];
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
      {secrets.length > 0 ? (
        <section className="fg-sect">
          <div className="fg-ws-head">
            <div className="fg-b-col">
              <h5 className="fg-b-h3">Your keys</h5>
              <p className="fg-muted">
                Keys some apps need in your own name, such as your access to another service. Sealed
                in the Vault: no one reads them back, admins included.
              </p>
            </div>
          </div>
          <div className="fg-rows">
            {secrets.map((secret) => (
              <div key={`${secret.app}/${secret.name}`} className="fg-frow">
                <div>
                  <b>
                    {secret.label}{" "}
                    {secret.set ? (
                      <Badge tone="success">Given</Badge>
                    ) : (
                      <Badge tone="warning">Missing</Badge>
                    )}
                  </b>
                  <p>
                    {secret.appName} · {secret.why}
                  </p>
                </div>
                <span className="fg-ws-line">
                  {secret.set ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => run(() => deleteOwnSecret(secret.app, secret.name))}
                    >
                      Remove
                    </Button>
                  ) : null}
                  <Button size="sm" disabled={busy} onClick={() => setGiving(secret)}>
                    {secret.set ? "Replace" : "Give"}
                  </Button>
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {giving ? (
        <OwnSecretValue
          secret={giving}
          onClose={(saved) => {
            setGiving(null);
            if (saved) reload();
          }}
        />
      ) : null}
    </AccountFrame>
  );
}

export const account = page(
  { name: "account", path: "/account", title: "Your account", access: "read" },
  Account,
);
