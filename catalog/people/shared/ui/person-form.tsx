// Who someone is, for a person added by hand and for an arrival: name, job, team, manager, day.
import { DatePicker, SelectMenu } from "@stackforge/ui/overlays";
import { Field, Input } from "@stackforge/ui/form";

import { Face } from "./parts.tsx";
import { useApp } from "./store.tsx";

export interface Newcomer {
  name: string;
  title: string;
  teamId: string | null;
  managerId: string | null;
  on: string | null;
}
export const nobody: Newcomer = { name: "", title: "", teamId: null, managerId: null, on: null };

export function PersonForm(props: {
  value: Newcomer;
  onChange: (value: Newcomer) => void;
  /** What the day is: "First day", "Here since". */
  day: string;
}) {
  const app = useApp();
  const { value } = props;
  const change = (part: Partial<Newcomer>) => props.onChange({ ...value, ...part });
  return (
    <>
      <div className="pp-two">
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              autoFocus
              maxLength={120}
              value={value.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          )}
        </Field>
        <Field label="Job title">
          {(control) => (
            <Input
              {...control}
              maxLength={120}
              value={value.title}
              onChange={(event) => change({ title: event.target.value })}
            />
          )}
        </Field>
      </div>
      <div className="fg-ap-chips">
        {app.teams.length > 0 ? (
          <SelectMenu
            label="Team"
            variant="chip"
            placeholder="Team"
            value={value.teamId}
            onChange={(teamId) => change({ teamId })}
            options={app.teams.map((team) => ({ value: team.id, label: team.name }))}
          />
        ) : null}
        {app.list.length > 0 ? (
          <SelectMenu
            label="Manager"
            variant="chip"
            placeholder="Manager"
            value={value.managerId}
            onChange={(managerId) => change({ managerId })}
            options={app.here.map((p) => ({
              value: p.id,
              label: p.name,
              glyph: <Face id={p.id} />,
            }))}
          />
        ) : null}
        <DatePicker
          label={props.day}
          placeholder={props.day}
          today={app.today}
          value={value.on}
          onChange={(on) => change({ on })}
        />
      </div>
    </>
  );
}
