// Someone arrives, or someone leaves: who, when, and the checklist it starts from.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { DatePicker, SelectMenu } from "@stackforge/ui/overlays";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { Face } from "../../../shared/ui/parts.tsx";
import { nobody, PersonForm } from "../../../shared/ui/person-form.tsx";
import { useApp, useData, useRun } from "../../../shared/ui/store.tsx";
import { long } from "../../../shared/ui/words.ts";
import type { startJourney } from "../actions/start-journey.action.ts";
import type { listChecklists } from "../queries/list-checklists.query.ts";

type Kind = "arrival" | "departure";

export function NewJourneyDialog(props: {
  kind: Kind;
  personId: string | null;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const app = useApp();
  const { run, pending } = useRun<typeof startJourney>("journeys.start");
  const all = useData<typeof listChecklists>("journeys.checklists", {}).data ?? [];
  const [kind, setKind] = useState(props.kind);
  const [chosen, setChosen] = useState<string | null>(null);
  const [value, setValue] = useState(nobody);
  const [personId, setPerson] = useState(props.personId);
  const [last, setLast] = useState<string | null>(null);

  const arrives = kind === "arrival";
  const checklists = all.filter((c) => c.kind === kind);
  const checklistId = checklists.find((c) => c.id === chosen)?.id ?? checklists[0]?.id;
  const { on: firstDay, ...newcomer } = value;
  const leaver = app.people.get(personId ?? "");
  const ready = arrives
    ? value.name.trim() && value.title.trim() && firstDay
    : leaver !== undefined && last;
  const save = () =>
    run(
      {
        on: arrives ? firstDay! : last!,
        ...(checklistId ? { checklistId } : {}),
        ...(arrives ? { newcomer } : { personId: leaver!.id }),
      },
      (journey) => {
        app.say(
          "Checklist ready",
          arrives
            ? `${value.name.trim()}, first day ${long(firstDay!)}`
            : `${leaver!.name}, last day ${long(last!)}`,
        );
        props.onDone(journey.id);
      },
    );
  return (
    <Dialog
      title={arrives ? "New arrival" : "New departure"}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!ready || pending} onClick={save}>
            Create the checklist
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <Pills
          label="Kind"
          value={kind}
          onChange={setKind}
          options={[
            { value: "arrival", label: "Someone arrives" },
            { value: "departure", label: "Someone leaves" },
          ]}
        />
        {arrives ? (
          <PersonForm value={value} onChange={setValue} day="First day" />
        ) : (
          <div className="fg-ap-chips">
            <SelectMenu
              label="Who"
              variant="chip"
              placeholder="Who"
              value={personId}
              onChange={setPerson}
              options={app.here
                .filter((p) => p.leaveOn === null)
                .map((p) => ({ value: p.id, label: p.name, glyph: <Face id={p.id} /> }))}
            />
            <DatePicker
              label="Last day"
              placeholder="Last day"
              today={app.today}
              value={last}
              onChange={setLast}
            />
          </div>
        )}
        {checklists.length > 1 ? (
          <div className="fg-ap-chips">
            <SelectMenu
              label="Checklist"
              variant="chip"
              value={checklistId ?? null}
              onChange={setChosen}
              options={checklists.map((c) => ({
                value: c.id,
                label: c.name,
                hint: `${c.steps.length} steps`,
              }))}
            />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
