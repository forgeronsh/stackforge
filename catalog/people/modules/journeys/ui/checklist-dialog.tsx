// The steps an arrival or a departure starts with: what, who, and how many days before or after.
import { Cancel01Icon } from "@forgeron/icons";
import type { ResultOf } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { Face } from "../../../shared/ui/parts.tsx";
import { useApp, useRun } from "../../../shared/ui/store.tsx";
import type { saveChecklist } from "../actions/save-checklist.action.ts";
import { PHASES } from "../domain/entities/checklist.entity.ts";
import type { listChecklists } from "../queries/list-checklists.query.ts";

export type Checklist = ResultOf<typeof listChecklists>[number];

export function ChecklistDialog(props: {
  /** Without an id, a new one. */
  of: Omit<Checklist, "id"> & { id?: string };
  onClose: () => void;
}) {
  const app = useApp();
  const { of, onClose } = props;
  const { run, pending } = useRun<typeof saveChecklist>("journeys.saveChecklist");
  const [name, setName] = useState(of.name);
  const [steps, setSteps] = useState(() => of.steps.map((step, key) => ({ ...step, key })));
  type Step = (typeof steps)[number];
  const change = (key: number, part: Partial<Step>) =>
    setSteps((all) => all.map((step) => (step.key === key ? { ...step, ...part } : step)));
  const arrives = of.kind === "arrival";
  const owners = [
    { value: "hr", label: "HR" },
    { value: "manager", label: "Their manager" },
    { value: "person", label: arrives ? "The newcomer" : "The leaver" },
    ...app.here.map((p) => ({ value: p.id, label: p.name, glyph: <Face id={p.id} /> })),
  ];
  const kept = steps.filter((step) => step.title.trim() !== "");
  const save = () =>
    run(
      {
        ...(of.id ? { id: of.id } : {}),
        name,
        kind: of.kind,
        steps: kept
          .sort((a, b) => a.phase - b.phase)
          .map(({ key: _key, days, ...step }) => ({ ...step, days: Number(days) || 0 })),
      },
      () => {
        app.say("Saved", "What has already started keeps its own steps");
        onClose();
      },
    );
  return (
    <Dialog
      title={of.id ? of.name : arrives ? "New arrival checklist" : "New departure checklist"}
      className="pp-ask"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim() || pending} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        {PHASES[of.kind].map((phase, i) => (
          <div className="pp-steps" key={phase}>
            <div className="fg-ap-sec-h">
              {phase}
              <span className="fg-ap-end">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setSteps((all) => [
                      ...all,
                      {
                        key: Math.max(-1, ...all.map((step) => step.key)) + 1,
                        title: "",
                        phase: i,
                        owner: "hr",
                        days: [-7, 0, 7][i]!,
                      },
                    ])
                  }
                >
                  Add
                </Button>
              </span>
            </div>
            {steps
              .filter((step) => step.phase === i)
              .map((step) => (
                <div className="pp-stepform" key={step.key}>
                  <Input
                    aria-label="Step"
                    maxLength={160}
                    autoFocus={step.title === ""}
                    value={step.title}
                    onChange={(event) => change(step.key, { title: event.target.value })}
                  />
                  <SelectMenu
                    label={`Who does “${step.title}”`}
                    value={step.owner}
                    onChange={(owner) => change(step.key, { owner: owner ?? "hr" })}
                    options={owners}
                  />
                  <Input
                    type="number"
                    min={-365}
                    max={365}
                    aria-label={`Days after the ${arrives ? "first" : "last"} day, less than 0 for before`}
                    title={`Days after the ${arrives ? "first" : "last"} day (less than 0: before)`}
                    value={step.days}
                    onChange={(event) => change(step.key, { days: event.target.valueAsNumber })}
                  />
                  <IconButton
                    icon={Cancel01Icon}
                    size="sm"
                    label={`Remove “${step.title}”`}
                    onClick={() => setSteps((all) => all.filter((s) => s.key !== step.key))}
                  />
                </div>
              ))}
          </div>
        ))}
        <p className="fg-muted">
          The number is the days after the {arrives ? "first" : "last"} day; less than 0, before it.
        </p>
      </div>
    </Dialog>
  );
}
