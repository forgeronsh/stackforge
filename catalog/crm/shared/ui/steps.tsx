// The next steps of a record: ticked, dated, planned.
import { PlusIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Checkbox, Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { DatePicker } from "@stackforge/ui/overlays";
import { OptionPicker } from "@stackforge/ui/pickers";
import { useState, type ReactNode } from "react";

import { plusDays } from "../domain/day.ts";
import type { Step, Target } from "./api.ts";
import { Due, ic, STEP_ICON } from "./parts.tsx";
import { useCrm } from "./store.tsx";

const KINDS = [
  { value: "call", label: "Call" },
  { value: "email", label: "Email" },
  { value: "meeting", label: "Meeting" },
  { value: "todo", label: "To do" },
] as const;

export function StepLine({ step, where }: { step: Step; where?: ReactNode }) {
  const { act, say, can, setup } = useCrm();
  const done = async () => {
    const input = { stepId: step.id };
    if (!(await act("records.finishStep", input, { ids: [step.id], gone: true }))) return;
    say("Done", () => act("records.finishStep", { ...input, done: false }));
  };
  const date = (dueOn: string | null) =>
    void act(
      "records.editStep",
      { stepId: step.id, set: { dueOn } },
      { ids: [step.id], set: { dueOn } },
    );
  return (
    <div className="c-step">
      {can.write ? (
        <Checkbox
          label=""
          aria-label={`Done: ${step.title}`}
          checked={false}
          onChange={() => void done()}
        />
      ) : null}
      <span className="c-step-i">{ic(STEP_ICON[step.kind])}</span>
      <span className="c-step-t">{step.title}</span>
      {where}
      {can.write ? (
        <DatePicker label="Due" today={setup.today} value={step.dueOn} onChange={date}>
          <Due day={step.dueOn} />
        </DatePicker>
      ) : (
        <Due day={step.dueOn} />
      )}
    </div>
  );
}

export function NextSteps({ on, steps }: { on: Target; steps: readonly Step[] }) {
  const { live, can } = useCrm();
  const [adding, setAdding] = useState(false);
  const list = live(steps);
  if (!can.write && !list.length) return null;
  return (
    <section className="c-sec">
      <h3>
        Next step
        {can.write && !adding && list.length ? (
          <IconButton
            icon={PlusIcon}
            label="Add a next step"
            size="sm"
            onClick={() => setAdding(true)}
          />
        ) : null}
      </h3>
      {list.map((step) => (
        <StepLine key={step.id} step={step} />
      ))}
      {adding ? (
        <AddStep on={on} onClose={() => setAdding(false)} />
      ) : list.length ? null : (
        <button type="button" className="c-ghostline" onClick={() => setAdding(true)}>
          {ic(PlusIcon)}Plan the next step
        </button>
      )}
    </section>
  );
}

function AddStep({ on, onClose }: { on: Target; onClose: () => void }) {
  const { act, setup } = useCrm();
  const [kind, setKind] = useState<Step["kind"]>("call");
  const [title, setTitle] = useState("");
  const [dueOn, setDueOn] = useState<string | null>(plusDays(setup.today, 1));
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    const step = await act("records.addStep", { on, title: title.trim(), kind, dueOn });
    setBusy(false);
    if (step) onClose();
  };
  return (
    <form
      className="fg-bar c-addstep"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <OptionPicker
        label="Kind"
        markOnly
        value={kind}
        onChange={setKind}
        options={KINDS.map((k) => ({ ...k, glyph: ic(STEP_ICON[k.value]) }))}
      />
      <Input
        autoFocus
        aria-label="Next step"
        placeholder="Call about the price"
        maxLength={200}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      />
      <DatePicker label="Due" today={setup.today} value={dueOn} onChange={setDueOn}>
        <Due day={dueOn} />
      </DatePicker>
      <Button size="sm" type="submit" disabled={!title.trim() || busy}>
        Add
      </Button>
    </form>
  );
}
