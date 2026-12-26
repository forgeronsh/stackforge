// Who approves, as sentences: each person, each condition and each order is a choice.
import { Add01Icon, ArrowDown01Icon, Delete02Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";

import {
  conditionText,
  WHO,
  WHO_KEYS,
  type RuleValue,
  type Who,
} from "../../../shared/flow/flow.ts";
import type { FormFieldValue } from "../../../shared/flow/form.ts";
import { freshId } from "./fresh-id.ts";

const OVER = { amount: [250, 500, 1000, 2000, 5000, 10_000], days: [2, 5, 10, 15] } as const;
const MAX_RULES = 8;

export const whoOptions = WHO_KEYS.map((value) => ({ value, label: WHO[value].label }));

interface RulesEditorProps {
  fields: readonly FormFieldValue[];
  rules: readonly RuleValue[];
  change: (rules: RuleValue[]) => void;
}

/** The first step has nothing above it to run with. */
const ordered = (rules: readonly RuleValue[]): RuleValue[] =>
  rules.map((r, i) => (i === 0 ? { ...r, together: false } : r));

export function RulesEditor({ fields, rules, change }: RulesEditorProps) {
  const field = fields.some((f) => f.kind === "money")
    ? "amount"
    : fields.some((f) => f.kind === "period")
      ? "days"
      : null;
  const edit = (id: string, part: Partial<RuleValue>) =>
    change(rules.map((r) => (r.id === id ? { ...r, ...part } : r)));
  const up = (i: number) =>
    change(ordered([...rules.slice(0, i - 1), rules[i]!, rules[i - 1]!, ...rules.slice(i + 1)]));
  const limits = (rule: RuleValue) => {
    if (!field) return [];
    const values = new Set<number>(OVER[field]);
    if (rule.when?.field === field) values.add(rule.when.value);
    return [...values]
      .sort((a, b) => a - b)
      .map((value) => ({
        value: String(value),
        label: conditionText({ field, op: "over", value }).toLowerCase(),
      }));
  };
  return (
    <div className="rq-rules">
      {rules.map((r, i) => (
        <div key={r.id} className="rq-rule">
          <span className="rq-rule-n">{i + 1}</span>
          <div>
            <div className="rq-rule-1">
              <SelectMenu
                label="Who approves"
                variant="chip"
                value={r.who}
                onChange={(who) => who && edit(r.id, { who: who as Who })}
                options={whoOptions}
              />
              <span>approves</span>
              <SelectMenu
                label="When"
                variant="chip"
                value={r.when ? String(r.when.value) : "always"}
                onChange={(v) =>
                  edit(r.id, {
                    when:
                      !v || v === "always" || !field
                        ? null
                        : { field, op: "over", value: Number(v) },
                  })
                }
                options={[{ value: "always", label: "always" }, ...limits(r)]}
              />
            </div>
            <div className="rq-rule-2">
              <SelectMenu
                label="How many"
                variant="chip"
                value={r.mode}
                onChange={(mode) => edit(r.id, { mode: mode === "all" ? "all" : "one" })}
                options={[
                  { value: "one", label: "One person is enough" },
                  { value: "all", label: "Everyone must agree" },
                ]}
              />
              {i > 0 ? (
                <SelectMenu
                  label="Order"
                  variant="chip"
                  value={r.together ? "with" : "after"}
                  onChange={(order) => edit(r.id, { together: order === "with" })}
                  options={[
                    { value: "after", label: "After the step above" },
                    { value: "with", label: "With the step above" },
                  ]}
                />
              ) : null}
            </div>
          </div>
          <span className="rq-rule-t">
            {i > 0 ? (
              <IconButton
                icon={ArrowDown01Icon}
                className="rq-up"
                size="sm"
                label="Move up"
                onClick={() => up(i)}
              />
            ) : null}
            {rules.length > 1 ? (
              <IconButton
                icon={Delete02Icon}
                size="sm"
                label="Remove this step"
                onClick={() => change(ordered(rules.filter((x) => x.id !== r.id)))}
              />
            ) : null}
          </span>
        </div>
      ))}
      {rules.length < MAX_RULES ? (
        <span>
          <Button
            size="sm"
            onClick={() =>
              change([
                ...rules,
                { id: freshId("r"), who: "direction", when: null, mode: "one", together: false },
              ])
            }
          >
            <Icon icon={Add01Icon} size={12} variant="mono" />
            Add a step
          </Button>
        </span>
      ) : null}
    </div>
  );
}
