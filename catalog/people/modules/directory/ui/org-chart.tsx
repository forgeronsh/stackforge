// The org chart: an indented tree, folded under the second level in a big company.
import { ArrowDown01Icon, ArrowRight01Icon } from "@forgeron/icons";
import { Icon } from "@stackforge/ui/icon";
import { useState } from "react";

import { Face } from "../../../shared/ui/parts.tsx";
import { useApp, type Entry } from "../../../shared/ui/store.tsx";
import { cls, count } from "../../../shared/ui/words.ts";

/** Up to this many people, the whole company shows at once. */
const SMALL = 40;

export function OrgChart(props: {
  see: string | null;
  onSee: (id: string) => void;
  /** Those the filters keep; null without a filter. */
  hit: ReadonlySet<string> | null;
}) {
  const app = useApp();
  const { see, onSee, hit } = props;
  const [flipped, setFlipped] = useState<readonly string[]>([]);
  const unfolded = app.list.length > SMALL ? 1 : 9;
  const branch = (person: Entry, depth: number) => {
    const team = app.reports(person.id);
    const open =
      depth < unfolded !== flipped.includes(person.id) ||
      (hit !== null && team.some((p) => hit.has(p.id)));
    return (
      <li key={person.id}>
        <div
          className={cls(
            "pp-node",
            see === person.id && "pp-on",
            hit !== null && !hit.has(person.id) && "pp-dim",
          )}
        >
          <button type="button" className="pp-node-b" onClick={() => onSee(person.id)}>
            <Face id={person.id} size={24} />
            <span>
              <b>{person.name}</b>
              <small>{person.title}</small>
            </span>
          </button>
          {team.length > 0 ? (
            <button
              type="button"
              className="pp-node-n"
              aria-expanded={open}
              aria-label={`${count(team.length, "report")} of ${person.name}`}
              onClick={() =>
                setFlipped((all) =>
                  all.includes(person.id)
                    ? all.filter((id) => id !== person.id)
                    : [...all, person.id],
                )
              }
            >
              {team.length}
              <Icon icon={open ? ArrowDown01Icon : ArrowRight01Icon} size={12} variant="mono" />
            </button>
          ) : null}
        </div>
        {team.length > 0 && open ? <ul>{team.map((p) => branch(p, depth + 1))}</ul> : null}
      </li>
    );
  };
  // Someone whose manager left the directory stands at the top too: nobody is lost.
  const top = app.list.filter((p) => p.managerId === null || !app.people.has(p.managerId));
  return (
    <div className="pp-chart">
      <ul>{top.map((person) => branch(person, 0))}</ul>
    </div>
  );
}
