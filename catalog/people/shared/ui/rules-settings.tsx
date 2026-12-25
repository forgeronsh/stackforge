// The rules of time off.
import { Switch } from "@stackforge/ui/controls";
import { SelectMenu } from "@stackforge/ui/overlays";
import { holidaysOf } from "../days.ts";
import { useApp, useRun } from "./store.tsx";
import { weekday } from "./words.ts";
import type { saveRules } from "../../modules/timeoff/index.ts";
import { Section, Setting } from "./settings-parts.tsx";

export function RulesSettings() {
  const app = useApp();
  const { run } = useRun<typeof saveRules>("timeoff.saveRules");
  const rules = app.mine?.rules;
  if (!rules) return null;
  const save = (part: Parameters<typeof run>[0]) => run(part, () => app.say("Saved"));
  /** A number among the usual ones, and the one in use when it is not. */
  const numbers = (usual: readonly number[], now: number) =>
    [...new Set([...usual, now])]
      .sort((a, b) => a - b)
      .map((n) => ({ value: String(n), label: n === 0 ? "None" : `${n} days` }));
  const { today } = app;
  const year = Number(today.slice(0, 4));
  const holidays = Object.entries({
    ...holidaysOf(year, rules.region),
    ...holidaysOf(year + 1, rules.region),
  })
    .filter(([on]) => on >= today)
    .slice(0, 2)
    .map(([on, name]) => `${name}, ${weekday(on)}`);
  return (
    <Section title="Time off">
      <Setting
        title="Count the days left"
        text="Turn it on, then correct the days left of each person on their profile"
      >
        <Switch
          label=""
          aria-label="Count the days left"
          checked={rules.counting}
          onChange={(event) => save({ counting: event.target.checked })}
        />
      </Setting>
      {rules.counting ? (
        <>
          <Setting title="Paid leave" text="Days earned each month">
            <SelectMenu
              label="Paid leave"
              size="sm"
              value={String(rules.paidPerMonth)}
              onChange={(value) => save({ paidPerMonth: Number(value) })}
              options={numbers([2.08, 2.5, 3], rules.paidPerMonth)}
            />
          </Setting>
          <Setting title="RTT" text="Days for the year">
            <SelectMenu
              label="RTT"
              size="sm"
              value={String(rules.rttPerYear)}
              onChange={(value) => save({ rttPerYear: Number(value) })}
              options={numbers([0, 8, 10, 12], rules.rttPerYear)}
            />
          </Setting>
          {rules.rttPerYear > 0 ? (
            <Setting
              title="RTT lost on December 31"
              text="The days not taken do not pass to the next year"
            >
              <Switch
                label=""
                aria-label="RTT lost on December 31"
                checked={rules.rttLost}
                onChange={(event) => save({ rttLost: event.target.checked })}
              />
            </Setting>
          ) : null}
        </>
      ) : null}
      <Setting title="Who decides" text="HR can always answer too">
        <SelectMenu
          label="Who decides"
          size="sm"
          value={rules.decide}
          onChange={(value) => save({ decide: value === "hr" ? "hr" : "manager" })}
          options={[
            { value: "manager", label: "Their manager" },
            { value: "hr", label: "HR" },
          ]}
        />
      </Setting>
      <Setting title="Public holidays" text={holidays.join(" · ")}>
        <SelectMenu
          label="Public holidays"
          size="sm"
          value={rules.region}
          onChange={(value) => save({ region: value === "alsace" ? "alsace" : "france" })}
          options={[
            { value: "france", label: "France" },
            { value: "alsace", label: "Alsace-Moselle" },
          ]}
        />
      </Setting>
    </Section>
  );
}
