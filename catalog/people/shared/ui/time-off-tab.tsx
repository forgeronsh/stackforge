// The time off of a person, for them, their managers and HR.
import { Cancel01Icon, Download01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";
import { openFile } from "./files.ts";
import { Balance, Group, KindIcon, Row, State } from "./parts.tsx";
import { useApp, useData, useRun, type Entry } from "./store.tsx";
import { count, KIND, span } from "./words.ts";
import type { cancel, correct, ofPerson } from "../../modules/timeoff/index.ts";

export function TimeOffTab({ of }: { of: Entry }) {
  const app = useApp();
  const data = useData<typeof ofPerson>("timeoff.of", { personId: of.id }).data;
  const { run } = useRun<typeof cancel>("timeoff.cancel");
  const [correcting, setCorrecting] = useState(false);
  if (!data) return null;
  return (
    <>
      <Balance left={data.left} />
      <Group
        title="Time off"
        end={
          app.hr ? (
            <>
              {data.left ? (
                <Button size="sm" variant="ghost" onClick={() => setCorrecting(true)}>
                  Correct the days left
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => app.ask({ from: null, to: null, personId: of.id })}
              >
                Add
              </Button>
            </>
          ) : null
        }
      >
        {data.leaves.length === 0 ? <p className="pp-quiet">Nothing booked.</p> : null}
        {data.leaves.map((leave) => (
          <Row
            key={leave.id}
            lead={<KindIcon kind={leave.kind} />}
            title={span(leave.from, leave.to, app.today)}
            note={`${leave.kind ? KIND[leave.kind] : "Away"}, ${count(leave.days, "day")}`}
            end={
              <>
                <State of={leave.state} />
                {leave.certificate ? (
                  <IconButton
                    icon={Download01Icon}
                    size="sm"
                    label="Open the certificate"
                    onClick={() => openFile("timeoff.openCertificate", leave.id, app.refused)}
                  />
                ) : null}
                {app.hr && leave.state !== "declined" ? (
                  <IconButton
                    icon={Cancel01Icon}
                    size="sm"
                    label={`Cancel ${span(leave.from, leave.to, app.today)}`}
                    onClick={() =>
                      run({ id: leave.id }, () =>
                        app.say("Cancelled", of.name, () => run({ id: leave.id, undo: true })),
                      )
                    }
                  />
                ) : null}
              </>
            }
          />
        ))}
      </Group>
      {correcting && data.left ? (
        <CorrectDialog of={of} left={data.left} onClose={() => setCorrecting(false)} />
      ) : null}
    </>
  );
}

function CorrectDialog(props: {
  of: Entry;
  left: { paid: number; rtt: number };
  onClose: () => void;
}) {
  const app = useApp();
  const { run, pending } = useRun<typeof correct>("timeoff.correct");
  const [kind, setKind] = useState<"paid" | "rtt">("paid");
  const [left, setLeft] = useState(String(props.left.paid));
  const [reason, setReason] = useState("");
  const days = Number(left.replace(",", "."));
  const wrong = left.trim() === "" || Number.isNaN(days) || days < -100 || days > 200;
  return (
    <Dialog
      title={`Days left to ${props.of.name}`}
      description="The difference is written in their history."
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={wrong || pending}
            onClick={() =>
              run(
                {
                  personId: props.of.id,
                  kind,
                  left: days,
                  ...(reason.trim() ? { reason } : {}),
                },
                () => {
                  app.say("Corrected", `${KIND[kind]}, ${count(days, "day")} left`);
                  props.onClose();
                },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <div className="pp-two">
          <Field label="Counter">
            {() => (
              <SelectMenu
                label="Counter"
                value={kind}
                onChange={(value) => {
                  const next = value === "rtt" ? "rtt" : "paid";
                  setKind(next);
                  setLeft(String(props.left[next]));
                }}
                options={[
                  { value: "paid", label: KIND.paid },
                  { value: "rtt", label: KIND.rtt },
                ]}
              />
            )}
          </Field>
          <Field label="Days left">
            {(control) => (
              <Input
                {...control}
                inputMode="decimal"
                value={left}
                onChange={(event) => setLeft(event.target.value)}
              />
            )}
          </Field>
        </div>
        <Field label="Why">
          {(control) => (
            <Input
              {...control}
              maxLength={200}
              placeholder="Corrected by HR"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
