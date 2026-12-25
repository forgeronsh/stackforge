import { Button } from "@stackforge/ui/button";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { TYPE_NAMES } from "../../../shared/facts.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import type { saveTimes } from "../actions/save-times.action.ts";
import type { CustomerType } from "../index.ts";
import { HoursDialog } from "./hours-dialog.tsx";
import { Setting } from "./rows.tsx";
import { hoursWords, zoneWords } from "./sentences.ts";

const TIMES = [
  "15 minutes",
  "30 minutes",
  "1 hour",
  "2 hours",
  "4 hours",
  "8 hours",
  "1 working day",
  "2 working days",
  "3 working days",
];

export function ReplyTimes() {
  const desk = useDesk();
  const [editing, setEditing] = useState(false);
  const { run } = useAction<typeof saveTimes>("desk.saveTimes");
  const { times } = desk;
  if (!times) return null;
  const options = (now: string) =>
    (TIMES.includes(now) ? TIMES : [now, ...TIMES]).map((value) => ({ value, label: value }));
  return (
    <>
      <div>
        {(Object.keys(TYPE_NAMES) as CustomerType[]).map((type) => (
          <Setting key={type} label={TYPE_NAMES[type]} help="First reply within">
            <SelectMenu
              label={`First reply for ${TYPE_NAMES[type]}`}
              options={options(times.reply[type])}
              value={times.reply[type]}
              disabled={!desk.admin}
              onChange={(value) => {
                if (value) void desk.attempt(() => run({ reply: { [type]: value } }));
              }}
            />
          </Setting>
        ))}
      </div>
      <section className="fg-sect">
        <h2 className="fg-b-h3">When the clock runs</h2>
        <div>
          <Setting
            label="Opening hours"
            help={
              times.hours
                ? `${hoursWords(times.hours)}, ${zoneWords(times.hours.timeZone)} time`
                : hoursWords(null)
            }
          >
            {desk.admin ? (
              <Button size="sm" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
          </Setting>
          <Setting
            label="While we wait for the customer"
            help="The clock stops, and starts again when they write"
          />
        </div>
      </section>
      {editing ? <HoursDialog hours={times.hours} onClose={() => setEditing(false)} /> : null}
    </>
  );
}
