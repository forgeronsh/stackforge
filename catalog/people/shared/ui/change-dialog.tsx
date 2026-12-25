// One form for every change of a person's file: what, to what, from when.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { DatePicker, SelectMenu, type SelectMenuOption } from "@stackforge/ui/overlays";
import { useState } from "react";

import type { ChangeFieldValue, changePerson } from "../../modules/directory/index.ts";
import { Face } from "./parts.tsx";
import { useApp, useRun, type Entry } from "./store.tsx";
import { CONTRACT, day, FIELD, long } from "./words.ts";

export interface Planned {
  /** Without a person, the form asks for one. */
  personId?: string;
  field?: ChangeFieldValue;
}

const NONE = "none";
const PICKED = ["teamId", "managerId", "contract"];

export function ChangeDialog({ planned }: { planned: Planned }) {
  const app = useApp();
  const { run, pending } = useRun<typeof changePerson>("directory.changePerson");
  const [personId, setPerson] = useState(planned.personId ?? null);
  const [field, setField] = useState<ChangeFieldValue>(planned.field ?? "title");
  const [to, setTo] = useState("");
  const [on, setOn] = useState<string | null>(app.today);
  const who = app.people.get(personId ?? "");
  const shut = () => app.change(null);

  const now = (person: Entry): string => {
    if (field === "teamId") return app.team(person.teamId);
    if (field === "managerId") return app.people.get(person.managerId ?? "")?.name ?? "";
    if (field === "contract") return person.contract ? CONTRACT[person.contract] : "";
    return person[field] ?? "";
  };
  const people = app.list.map((p) => ({ value: p.id, label: p.name, glyph: <Face id={p.id} /> }));
  const choices: Partial<Record<ChangeFieldValue, SelectMenuOption[]>> = {
    teamId: app.teams.map((team) => ({ value: team.id, label: team.name })),
    managerId: [{ value: NONE, label: "Nobody" }, ...people.filter((p) => p.value !== personId)],
    contract: Object.entries(CONTRACT).map(([value, label]) => ({ value, label })),
  };
  const later = on !== null && on > app.today;
  const save = () =>
    run({ personId: who!.id, field, to: to === NONE ? null : to.trim(), on: on! }, () => {
      app.say(
        later ? `Planned for ${long(on)}` : "Changed",
        `${who!.name}, ${FIELD[field].toLowerCase()}`,
      );
      shut();
    });

  return (
    <Dialog
      title={who && planned.personId ? `Change ${who.name}'s file` : "Plan a change"}
      onClose={shut}
      footer={
        <>
          <Button variant="ghost" onClick={shut}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!who || !to.trim() || !on || pending} onClick={save}>
            {later ? `Plan for ${day(on, app.today)}` : "Change now"}
          </Button>
        </>
      }
    >
      <div className="pp-form">
        {planned.personId ? null : (
          <Field label="Who">
            {() => (
              <SelectMenu
                label="Who"
                placeholder="Choose"
                value={personId}
                onChange={setPerson}
                options={people}
              />
            )}
          </Field>
        )}
        <Field label="What changes">
          {() => (
            <SelectMenu
              label="What changes"
              value={field}
              onChange={(value) => {
                setField((value ?? "title") as ChangeFieldValue);
                setTo("");
              }}
              options={Object.entries(FIELD).map(([value, label]) => ({ value, label }))}
            />
          )}
        </Field>
        <Field label="New value" {...(who ? { hint: `Now: ${now(who) || "nothing"}` } : {})}>
          {(control) =>
            PICKED.includes(field) ? (
              <SelectMenu
                label="New value"
                placeholder="Choose"
                value={to || null}
                onChange={(value) => setTo(value ?? "")}
                options={choices[field]!}
              />
            ) : (
              <Input
                {...control}
                maxLength={field === "workTime" ? 60 : field === "site" ? 80 : 120}
                value={to}
                onChange={(event) => setTo(event.target.value)}
              />
            )
          }
        </Field>
        <Field label="From" hint="Everything stays as it is until that day.">
          {() => (
            <DatePicker
              label="From"
              variant="field"
              today={app.today}
              value={on}
              onChange={setOn}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
