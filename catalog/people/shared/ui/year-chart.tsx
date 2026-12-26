// The working days off taken in the year, month by month.
import { useState } from "react";
import { useApp, useData } from "./store.tsx";
import type { yearOfTimeOff } from "../../modules/timeoff/index.ts";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

function Bars(props: { title: string; unit: string; values: readonly number[]; now: number }) {
  const { title, unit, values } = props;
  const [over, setOver] = useState<number | null>(null);
  const at = over ?? props.now;
  const top = Math.max(10, Math.ceil(Math.max(...values) / 20) * 20);
  return (
    <section className="pp-chartbox">
      <header>
        <h2>{title}</h2>
        <span className="pp-num">
          <b>{values[at]}</b> {unit}, {MONTHS[at]}
        </span>
      </header>
      <div className="pp-bars" onPointerLeave={() => setOver(null)}>
        {[top, top / 2].map((mark) => (
          <small key={mark} style={{ bottom: `${(mark / top) * 100}%` }}>
            {mark}
          </small>
        ))}
        {values.map((value, i) => (
          <button
            type="button"
            key={MONTHS[i]}
            aria-label={`${MONTHS[i]}: ${value} ${unit}`}
            data-on={over === i ? "" : undefined}
            onPointerEnter={() => setOver(i)}
            onFocus={() => setOver(i)}
            onBlur={() => setOver(null)}
          >
            <i style={{ height: `${(value / top) * 100}%` }} />
          </button>
        ))}
      </div>
      <div className="pp-x">
        {MONTHS.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
    </section>
  );
}

export function YearChart() {
  const { today } = useApp();
  const year = Number(today.slice(0, 4));
  const months = useData<typeof yearOfTimeOff>("timeoff.year", { year }).data?.months;
  if (!months) return null;
  return (
    <Bars title="Days off taken" unit="days" values={months} now={Number(today.slice(5, 7)) - 1} />
  );
}
