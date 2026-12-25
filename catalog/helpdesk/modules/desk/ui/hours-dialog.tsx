// The opening hours: each day of the week, a break in the middle, the days closed.
import type { OpeningHours, Weekday } from "@stackforge/app-kit/hours";
import { Cancel01Icon, PlusIcon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Checkbox, Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { DatePicker } from "@stackforge/ui/overlays";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import type { saveTimes } from "../actions/save-times.action.ts";
import { DAYS } from "./sentences.ts";

type Span = { from: string; to: string };
const OFFICE: Span[] = [{ from: "09:00", to: "18:00" }];

const zones = () => {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [...new Set([here, ...Intl.supportedValuesOf("timeZone")])].map((value) => ({
    value,
    label: value.replaceAll("_", " "),
  }));
};

const fresh = (): OpeningHours => ({
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  week: Object.fromEntries(DAYS.slice(0, 5).map((d) => [d.id, OFFICE])),
  closed: [],
});

const dateWords = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

interface HoursDialogProps {
  hours: OpeningHours | null;
  onClose: () => void;
}

export function HoursDialog({ hours, onClose }: HoursDialogProps) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveTimes>("desk.saveTimes");
  const [always, setAlways] = useState(hours === null);
  const [draft, setDraft] = useState<OpeningHours>(hours ?? fresh);
  const setDay = (day: Weekday, spans: Span[]) =>
    setDraft((d) => ({ ...d, week: { ...d.week, [day]: spans } }));
  const save = async () => {
    if (await desk.attempt(() => run({ hours: always ? null : draft }), "Opening hours saved"))
      onClose();
  };
  return (
    <Dialog
      title="Opening hours"
      description="Outside them, the time to reply does not run."
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={pending} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <div className="hd-form">
        <Switch
          label="Open day and night"
          checked={always}
          onChange={(e) => setAlways(e.target.checked)}
        />
        {always ? null : (
          <>
            <Combobox
              label="Time zone"
              options={zones()}
              value={draft.timeZone}
              onChange={(timeZone) => {
                if (timeZone) setDraft((d) => ({ ...d, timeZone }));
              }}
            />
            <div className="hd-week">
              {DAYS.map((day) => (
                <Day
                  key={day.id}
                  name={day.name}
                  spans={draft.week[day.id] ?? []}
                  onChange={(spans) => setDay(day.id, spans)}
                />
              ))}
            </div>
            <div className="hd-closed">
              {draft.closed.map((day) => (
                <Badge
                  key={day}
                  variant="tag"
                  removeLabel={`Open on ${dateWords(day)}`}
                  onRemove={() =>
                    setDraft((d) => ({ ...d, closed: d.closed.filter((x) => x !== day) }))
                  }
                >
                  {dateWords(day)}
                </Badge>
              ))}
              <DatePicker
                label="Closed on"
                placeholder="Add a day closed"
                value={null}
                onChange={(day) => {
                  if (day)
                    setDraft((d) => ({ ...d, closed: [...new Set([...d.closed, day])].sort() }));
                }}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

interface DayProps {
  name: string;
  spans: readonly Span[];
  onChange: (spans: Span[]) => void;
}

function Day({ name, spans, onChange }: DayProps) {
  const set = (at: number, change: Partial<Span>) =>
    onChange(spans.map((s, i) => (i === at ? { ...s, ...change } : s)));
  const last = spans.at(-1);
  return (
    <div className="hd-day">
      <Checkbox
        label={name}
        checked={spans.length > 0}
        onChange={(e) => onChange(e.target.checked ? OFFICE : [])}
      />
      <div>
        {spans.length === 0 ? <span className="fg-faint">Closed</span> : null}
        {spans.map((span, i) => (
          <span key={i} className="hd-closed">
            <Input
              type="time"
              aria-label={`${name}, opens`}
              value={span.from}
              onChange={(e) => set(i, { from: e.target.value })}
            />
            <Input
              type="time"
              aria-label={`${name}, closes`}
              value={span.to}
              onChange={(e) => set(i, { to: e.target.value })}
            />
            {i > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                aria-label="Remove these hours"
                onClick={() => onChange(spans.filter((_, at) => at !== i))}
              >
                <Icon icon={Cancel01Icon} size={12} variant="mono" />
              </Button>
            ) : null}
          </span>
        ))}
        {spans.length === 1 && last && last.from < "12:00" && last.to > "14:00" ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Add a break on ${name}`}
            title="Add a break"
            onClick={() =>
              onChange([
                { from: last.from, to: "12:00" },
                { from: "14:00", to: last.to },
              ])
            }
          >
            <Icon icon={PlusIcon} size={12} variant="mono" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
