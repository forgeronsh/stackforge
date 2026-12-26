// The keys some apps ask each person for (the Vault): given here, sealed, never shown again.
import { page } from "@stackforge/sdk";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { useToast } from "@stackforge/ui/overlays";
import { useState } from "react";

import { deleteOwnSecret, setOwnSecret, type PersonSecret } from "../../../../shared/ui/account.ts";
import { AccountFrame, Row } from "../../../../shared/ui/frame.tsx";
import { AccountState, useAccount } from "../../../../shared/ui/use-account.tsx";

/** Asks for one key: typed once, sealed, never shown again. */
function KeyDialog(props: { secret: PersonSecret; onClose: (saved: boolean) => void }) {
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
      title={secret.set ? `Replace ${secret.label}` : `Add ${secret.label}`}
      description={`For ${secret.appName}, in your name only.`}
      onClose={() => props.onClose(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || value === ""} onClick={save}>
            Save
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

function List() {
  const { data, error, busy, run, reload } = useAccount();
  const toast = useToast();
  const [giving, setGiving] = useState<PersonSecret | null>(null);
  if (!data) return <AccountState error={error} />;
  const secrets = data.secrets ?? [];
  return (
    <>
      {error ? <AccountState error={error} /> : null}
      <p className="hub-lead">
        Some apps need a key in your own name. It is kept in the Vault: nobody can read it back, you
        included.
      </p>
      <div>
        {secrets.map((secret) => (
          <Row
            key={`${secret.app}/${secret.name}`}
            title={secret.label}
            help={`${secret.appName} · ${secret.why}`}
          >
            {secret.set ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  run(
                    () => deleteOwnSecret(secret.app, secret.name),
                    () => toast.add({ title: "Key removed", type: "success" }),
                  )
                }
              >
                Remove
              </Button>
            ) : (
              <Badge tone="warning" variant="plain" dot>
                Missing
              </Badge>
            )}
            <Button size="sm" disabled={busy} onClick={() => setGiving(secret)}>
              {secret.set ? "Replace" : "Add"}
            </Button>
          </Row>
        ))}
      </div>
      {secrets.length === 0 ? <p className="hub-note">No app asks you for a key.</p> : null}
      {giving ? (
        <KeyDialog
          secret={giving}
          onClose={(saved) => {
            setGiving(null);
            if (!saved) return;
            toast.add({ title: "Key saved", type: "success" });
            reload();
          }}
        />
      ) : null}
    </>
  );
}

const Keys = () => (
  <AccountFrame title="Keys">
    <List />
  </AccountFrame>
);

export const keys = page(
  { name: "keys", path: "/account/keys", title: "Your keys", access: "read" },
  Keys,
);
