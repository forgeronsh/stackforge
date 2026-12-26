// The teams, and the members of the Organization that the directory misses.
import { Cancel01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";
import { useApp, useData, useRun, type Team } from "./store.tsx";
import type {
  addMembers,
  freeAccounts,
  removeTeam,
  saveTeam,
} from "../../modules/directory/index.ts";
import { Section, Setting } from "./settings-parts.tsx";

export function TeamsSettings() {
  const app = useApp();
  const free = useData<typeof freeAccounts>("directory.accounts", {}).data ?? [];
  const members = useRun<typeof addMembers>("directory.addMembers");
  const { run, pending } = useRun<typeof saveTeam>("directory.saveTeam");
  const [name, setName] = useState("");
  return (
    <Section title="Teams">
      {free.length > 0 ? (
        <Setting
          title={`${free.length} ${free.length === 1 ? "member is" : "members are"} not in the directory`}
          text={free
            .slice(0, 3)
            .map((account) => account.name)
            .join(", ")}
        >
          <Button
            size="sm"
            disabled={members.pending}
            onClick={() => members.run({}, () => app.say("Added to the directory"))}
          >
            Add them
          </Button>
        </Setting>
      ) : null}
      {app.teams.map((team) => (
        <TeamLine key={team.id} of={team} />
      ))}
      <form
        className="pp-newstep"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) run({ name }, () => setName(""));
        }}
      >
        <Input
          aria-label="New team"
          placeholder="New team"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={!name.trim() || pending}>
          Add
        </Button>
      </form>
    </Section>
  );
}

function TeamLine({ of }: { of: Team }) {
  const app = useApp();
  const save = useRun<typeof saveTeam>("directory.saveTeam");
  const remove = useRun<typeof removeTeam>("directory.removeTeam");
  const [name, setName] = useState(of.name);
  const [minimum, setMinimum] = useState(of.minimum === null ? "" : String(of.minimum));
  const people = app.list.filter((p) => p.teamId === of.id).length;
  const rename = () => {
    if (!name.trim()) setName(of.name);
    else if (name.trim() !== of.name) save.run({ id: of.id, name }, () => app.say("Saved", name));
  };
  const limit = () => {
    const next = minimum === "" ? null : Math.max(1, Math.round(Number(minimum)));
    if (next !== of.minimum)
      save.run({ id: of.id, minimum: next }, () =>
        app.say("Saved", next ? `${next} needed each day in ${of.name}` : "No minimum"),
      );
  };
  return (
    <div className="fg-ap-set pp-team">
      <Input
        aria-label={`Name of ${of.name}`}
        maxLength={60}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={rename}
      />
      <small>{people === 1 ? "1 person" : `${people} people`}</small>
      <label>
        <small>Needed each day</small>
        <Input
          className="pp-n"
          type="number"
          min={1}
          max={999}
          placeholder="None"
          value={minimum}
          onChange={(event) => setMinimum(event.target.value)}
          onBlur={limit}
        />
      </label>
      <IconButton
        icon={Cancel01Icon}
        size="sm"
        disabled={people > 0 || remove.pending}
        label={people > 0 ? "A team with people stays" : `Remove ${of.name}`}
        onClick={() =>
          remove.run({ id: of.id }, () =>
            app.say("Removed", of.name, () => save.run({ name: of.name, minimum: of.minimum })),
          )
        }
      />
    </div>
  );
}
