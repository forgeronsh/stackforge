// The steps of an arrival or a departure, beside the list.
import { ArrowDown01Icon, ArrowUp01Icon, Cancel01Icon, MoreHorizontalIcon } from "@forgeron/icons";
import { navigate } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { RowPick, SidePanel } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Checkbox, Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { DatePicker, SelectMenu } from "@stackforge/ui/overlays";
import { PixelBar } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { Face, Facts } from "../../../shared/ui/parts.tsx";
import { useApp, useRun, type Journey } from "../../../shared/ui/store.tsx";
import { day, first, inDays, long, role } from "../../../shared/ui/words.ts";
import type { addStep } from "../actions/add-step.action.ts";
import type { cancelJourney } from "../actions/cancel-journey.action.ts";
import type { editStep } from "../actions/edit-step.action.ts";
import type { moveJourney } from "../actions/move-journey.action.ts";
import type { removeStep } from "../actions/remove-step.action.ts";
import type { tickStep } from "../actions/tick-step.action.ts";
import { PHASES } from "../domain/entities/checklist.entity.ts";

const HR = "hr";

export function JourneyPanel(props: {
  of: Journey;
  onClose: () => void;
  onMove: (step: 1 | -1) => void;
}) {
  const app = useApp();
  const { of, onClose, onMove } = props;
  const cancel = useRun<typeof cancelJourney>("journeys.cancel");
  const move = useRun<typeof moveJourney>("journeys.move");
  const who = app.people.get(of.personId);
  const boss = app.people.get(who?.managerId ?? "");
  const name = who?.name ?? "Someone who left";
  const arrives = of.kind === "arrival";
  const done = of.steps.filter((step) => step.done).length;
  const cancelled = () =>
    cancel.run({ id: of.id }, () => {
      app.say(arrives ? "Arrival cancelled" : "Departure cancelled", name, () =>
        cancel.run({ id: of.id, undo: true }),
      );
      onClose();
    });
  return (
    <SidePanel
      label={name}
      onClose={onClose}
      bar={
        <>
          <span className="fg-mline fg-muted pp-num">
            <PixelBar value={done} max={Math.max(1, of.steps.length)} label="Progress" />
            {done} of {of.steps.length}
          </span>
          <span className="fg-ap-end">
            <IconButton
              icon={ArrowUp01Icon}
              size="sm"
              label="Previous"
              onClick={() => onMove(-1)}
            />
            <IconButton icon={ArrowDown01Icon} size="sm" label="Next" onClick={() => onMove(1)} />
            {app.hr ? (
              <ActionMenu
                align="end"
                trigger={<IconButton icon={MoreHorizontalIcon} size="sm" label="More" />}
                items={[
                  { id: "profile", label: "Open the profile" },
                  { separator: true },
                  {
                    id: "cancel",
                    label: arrives ? "Cancel the arrival" : "Cancel the departure",
                    danger: true,
                  },
                ]}
                onSelect={(id) =>
                  id === "cancel" ? cancelled() : navigate(`/people/${of.personId}`)
                }
              />
            ) : null}
            <IconButton icon={Cancel01Icon} size="sm" label="Close (Esc)" onClick={onClose} />
          </span>
        </>
      }
    >
      <div className="pp-who">
        <Avatar name={name} size={44} />
        <div>
          <h2 className="fg-ap-title">{name}</h2>
          <p className="fg-muted">
            {arrives ? "Starts" : "Leaves"} {long(of.on)}, {inDays(of.on, app.today)}
          </p>
        </div>
      </div>
      <Facts
        items={[
          who ? ["Job", <span key="job">{role(who.title, app.team(who.teamId))}</span>] : null,
          boss
            ? [
                "Manager",
                <span key="boss" className="fg-mline">
                  <Face id={boss.id} />
                  {boss.name}
                </span>,
              ]
            : null,
          app.hr
            ? [
                arrives ? "First day" : "Last day",
                <DatePicker
                  key="on"
                  label={arrives ? "First day" : "Last day"}
                  today={app.today}
                  value={of.on}
                  onChange={(on) => {
                    if (on && on !== of.on)
                      move.run({ id: of.id, on }, () =>
                        app.say(`Moved to ${long(on)}`, "The steps to do moved with it", () =>
                          move.run({ id: of.id, on: of.on }),
                        ),
                      );
                  }}
                />,
              ]
            : null,
          ["Checklist", <span key="list">{of.checklist}</span>],
        ]}
      />
      {PHASES[of.kind].map((phase, i) => (
        <Phase key={phase} of={of} phase={i} name={phase} />
      ))}
    </SidePanel>
  );
}

function Phase({ of, phase, name }: { of: Journey; phase: number; name: string }) {
  const app = useApp();
  const steps = of.steps.filter((step) => step.phase === phase);
  const [adding, setAdding] = useState(false);
  if (steps.length === 0 && !app.hr) return null;
  return (
    <div className="fg-ap-sec">
      <div className="fg-ap-sec-h">
        {name}
        <span className="fg-faint">
          {steps.filter((step) => step.done).length} of {steps.length}
        </span>
        {app.hr ? (
          <span className="fg-ap-end">
            <Button size="sm" variant="ghost" onClick={() => setAdding(!adding)}>
              Add
            </Button>
          </span>
        ) : null}
      </div>
      {steps.map((step) => (
        <Step key={step.id} of={step} journey={of} />
      ))}
      {adding ? <NewStep of={of} phase={phase} onDone={() => setAdding(false)} /> : null}
    </div>
  );
}

function Step({ of, journey }: { of: Journey["steps"][number]; journey: Journey }) {
  const app = useApp();
  const tick = useRun<typeof tickStep>("journeys.tick");
  const edit = useRun<typeof editStep>("journeys.editStep");
  const remove = useRun<typeof removeStep>("journeys.removeStep");
  const add = useRun<typeof addStep>("journeys.addStep");
  const owner = of.ownerId === null ? "HR" : first(app.people.get(of.ownerId)?.name ?? "?");
  const late = !of.done && of.due < app.today;
  // The one who arrives or leaves stands first: most lists give them something to do.
  const people = [...app.here.filter((p) => p.id !== journey.personId)];
  const self = app.people.get(journey.personId);
  if (self) people.unshift(self);
  return (
    <div className="fg-ap-row pp-step" data-done={of.done ? "" : undefined}>
      <Checkbox
        label={of.title}
        checked={of.done}
        onChange={(event) => tick.run({ id: of.id, done: event.target.checked })}
      />
      <span className="fg-ap-meta">
        {app.hr ? (
          <>
            <RowPick title="Who does it">
              <SelectMenu
                label={`Who does “${of.title}”`}
                variant="chip"
                value={of.ownerId ?? HR}
                onChange={(id) => edit.run({ id: of.id, ownerId: id === HR ? null : id })}
                options={[
                  { value: HR, label: "HR" },
                  ...people.map((p) => ({
                    value: p.id,
                    label: p.name,
                    glyph: <Face id={p.id} />,
                  })),
                ]}
              >
                {owner}
              </SelectMenu>
            </RowPick>
            <RowPick title="By when">
              <DatePicker
                label={`Day of “${of.title}”`}
                className={late ? "pp-late" : ""}
                today={app.today}
                value={of.due}
                onChange={(due) => {
                  if (due) edit.run({ id: of.id, due });
                }}
              >
                {day(of.due, app.today)}
              </DatePicker>
            </RowPick>
            <IconButton
              icon={Cancel01Icon}
              size="sm"
              className="pp-hide"
              label={`Remove “${of.title}”`}
              onClick={() =>
                remove.run({ id: of.id }, () =>
                  app.say("Removed", of.title, () =>
                    add.run({
                      journeyId: journey.id,
                      phase: of.phase,
                      title: of.title,
                      due: of.due,
                      ownerId: of.ownerId,
                    }),
                  ),
                )
              }
            />
          </>
        ) : (
          <>
            <span>{owner}</span>
            <span className={late ? "pp-late" : ""}>{day(of.due, app.today)}</span>
          </>
        )}
      </span>
    </div>
  );
}

function NewStep({ of, phase, onDone }: { of: Journey; phase: number; onDone: () => void }) {
  const { run, pending } = useRun<typeof addStep>("journeys.addStep");
  const [title, setTitle] = useState("");
  return (
    <form
      className="pp-newstep"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim()) run({ journeyId: of.id, phase, title, due: of.on }, onDone);
      }}
    >
      <Input
        aria-label="New step"
        placeholder="What has to be done"
        autoFocus
        maxLength={160}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <Button type="submit" disabled={!title.trim() || pending}>
        Add
      </Button>
    </form>
  );
}
