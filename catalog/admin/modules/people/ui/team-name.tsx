// The one window of a team: its name, when it is made or renamed.
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { useState, type FormEvent } from "react";

import type { TeamView } from "../../../shared/ui/org.ts";
import { useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { putTeam } from "../actions/put-team.action.ts";

export function TeamName({
  team,
  onClose,
  onDone,
}: {
  /** The team to rename; without it, a new one. */
  team?: TeamView;
  onClose: () => void;
  onDone?: (id: string) => void;
}) {
  const { org } = useHere();
  const change = useChange();
  const put = useAction<typeof putTeam>("people.putTeam");
  const [name, setName] = useState(team?.name ?? "");
  const wanted = name.trim();
  const taken = org.teams.some(
    (t) => t.id !== team?.id && t.name.toLowerCase() === wanted.toLowerCase(),
  );
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!wanted || taken || put.pending) return;
    let id = team?.id ?? "";
    const done = await change(
      async () => {
        id = (await put.run({ ...(team ? { id: team.id } : {}), name: wanted })).id;
      },
      team ? `${team.name} is now ${wanted}` : `${wanted} created`,
      ...(team ? [() => put.run({ id: team.id, name: team.name })] : []),
    );
    if (!done) return;
    onClose();
    onDone?.(id);
  };
  return (
    <Dialog
      title={team ? `Rename ${team.name}` : "New team"}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="team-name"
            variant="primary"
            disabled={!wanted || taken || put.pending}
          >
            {team ? "Rename" : "Create team"}
          </Button>
        </>
      }
    >
      <form id="team-name" className="ad-form" onSubmit={(e) => void save(e)}>
        <Field label="Name" error={taken ? "A team has this name already." : undefined}>
          {(control) => (
            <Input
              {...control}
              data-autofocus=""
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Deliveries"
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
