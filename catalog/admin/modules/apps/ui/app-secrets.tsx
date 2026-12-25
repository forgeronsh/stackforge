// The keys and passwords an app asks for: whether each is set, never its value.
import { useAction, type QueryState, type ResultOf } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { useState, type FormEvent } from "react";

import { dayIn, nameOf, type AppView } from "../../../shared/ui/org.ts";
import { Block, Confirm, Row } from "../../../shared/ui/parts.tsx";
import { Empty } from "../../../shared/ui/patterns.tsx";
import { useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { deleteSecret, setSecret } from "../actions/set-secret.action.ts";
import type { listSecrets } from "../queries/list-secrets.query.ts";

export function Secrets({
  app,
  state,
}: {
  app: AppView;
  state: QueryState<ResultOf<typeof listSecrets>>;
}) {
  const { org } = useHere();
  const change = useChange();
  const remove = useAction<typeof deleteSecret>("apps.deleteSecret");
  const [setting, setSetting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  if (!state.data)
    return state.error ? (
      <p className="ap-lead">{state.error.message}</p>
    ) : (
      <div className="ad-wait">
        <PixelLoader label="Loading" />
      </div>
    );
  const { secrets } = state.data;
  if (secrets.length === 0)
    return (
      <Empty
        scene="parts"
        title="No secret"
        text={`${app.name} doesn't need a key or a password to work.`}
      />
    );
  return (
    <>
      <Block
        title="Keys and passwords"
        about="Kept in the Vault. Once saved, nobody can read them again, not even you."
      >
        {secrets.map((s) => (
          <Row
            key={s.name}
            title={<span className="fg-mono">{s.name}</span>}
            text={s.why}
            end={
              <>
                {s.set ? (
                  <small>
                    {s.updated_at ? `Set ${dayIn(s.updated_at)}` : "Set"}
                    {s.updated_by ? ` by ${nameOf(org, s.updated_by)}` : ""}
                  </small>
                ) : (
                  <Badge variant="plain" dot tone="warning">
                    Missing
                  </Badge>
                )}
                {s.set ? (
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(s.name)}>
                    Remove
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => setSetting(s.name)}>
                  {s.set ? "Replace" : "Set"}
                </Button>
              </>
            }
          />
        ))}
      </Block>
      {setting ? <SetSecret app={app} name={setting} onClose={() => setSetting(null)} /> : null}
      {removing ? (
        <Confirm
          title={`Remove ${removing}?`}
          text={`${app.name} can't use it until someone sets it again. The value can't be brought back.`}
          action="Remove"
          onClose={() => setRemoving(null)}
          onDone={() => {
            const name = removing;
            setRemoving(null);
            void change(() => remove.run({ app: app.id, name }), `${name} removed`);
          }}
        />
      ) : null}
    </>
  );
}

function SetSecret({ app, name, onClose }: { app: AppView; name: string; onClose: () => void }) {
  const change = useChange();
  const set = useAction<typeof setSecret>("apps.setSecret");
  const [value, setValue] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value || set.pending) return;
    if (await change(() => set.run({ app: app.id, name, value }), `${name} saved`)) onClose();
  };
  return (
    <Dialog
      title={name}
      description={`${app.name} uses the new value at once.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="set-secret"
            variant="primary"
            disabled={!value || set.pending}
          >
            Save
          </Button>
        </>
      }
    >
      <form id="set-secret" className="ad-form" onSubmit={(e) => void save(e)}>
        <Field label="Value">
          {(control) => (
            <Input
              {...control}
              data-autofocus=""
              type="password"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
