// The window that creates a team: its name, and the key its issues are numbered with.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import type { createTeam } from "../../modules/teams/index.ts";

/** Three letters of the name: Operations gives OPE. */
const keyOf = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[^a-z]/gi, "")
    .slice(0, 3)
    .toUpperCase();

export function NewTeam(props: { onClose: () => void }) {
  const create = useAction<typeof createTeam>("teams.create");
  const [name, setName] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const key = typed ?? keyOf(name);
  const ready = name.trim() !== "" && key.length > 1 && !create.pending;
  const send = async () => {
    if (!ready) return;
    const team = await create.run({ key, name: name.trim() }).catch(() => null); // Said below.
    if (team) navigate(`/teams/${team.key}`);
  };
  return (
    <Dialog
      title="New team"
      onClose={props.onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void send()}>
          Create
        </Button>
      }
    >
      <form
        className="tk-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Input
          data-autofocus
          aria-label="Name"
          placeholder="Name of the team"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="tk-line">
          <span>
            Issues are numbered {key || "OPS"}-1, {key || "OPS"}-2
          </span>
          <Input
            className="tk-key"
            aria-label="Key"
            maxLength={5}
            value={key}
            onChange={(event) =>
              setTyped(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))
            }
          />
        </div>
        <button type="submit" hidden />
        {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
      </form>
    </Dialog>
  );
}
