// The lines a rule is made of. Each is read from left to right, like the sentence it writes.
import {
  OPERATOR_WORDS,
  OPERATORS,
  type Fact,
  type Operator,
} from "@stackforge/app-kit/conditions";
import { Cancel01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { SelectMenu } from "@stackforge/ui/overlays";
import { priorityOptions } from "@stackforge/ui/pickers";

import { FACTS, type FactName } from "../../../shared/facts.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import type { People } from "../../../shared/ui/people.tsx";
import type { RuleRow, RuleStepValue } from "../index.ts";
import type { Moment } from "./sentences.ts";

type ConditionValue = RuleRow["conditions"][number];

const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button size="sm" variant="ghost" aria-label={label} onClick={onClick}>
    <Icon icon={Cancel01Icon} size={12} variant="mono" />
  </Button>
);

const MOMENTS = [
  { value: "opened", label: "A ticket is opened" },
  { value: "wrote", label: "The customer writes" },
  { value: "silent", label: "The customer is silent for" },
  { value: "due", label: "A reply is due in" },
];
const FIRST: Record<string, Moment> = {
  opened: { on: "opened" },
  wrote: { on: "wrote" },
  silent: { on: "silent", days: 5 },
  due: { on: "due", minutes: 30 },
};

export function MomentPart(props: { value: Moment; onChange: (value: Moment) => void }) {
  const { value, onChange } = props;
  const count = (text: string, most: number) =>
    Math.min(most, Math.max(1, Math.round(Number(text)) || 1));
  return (
    <div className="hd-part">
      <SelectMenu
        label="When"
        options={MOMENTS}
        value={value.on}
        onChange={(on) => onChange(FIRST[on ?? "opened"] ?? { on: "opened" })}
      />
      {value.on === "silent" ? (
        <>
          <Input
            type="number"
            min={1}
            max={60}
            aria-label="Days"
            value={value.days}
            onChange={(e) => onChange({ on: "silent", days: count(e.target.value, 60) })}
          />
          <span>days</span>
        </>
      ) : null}
      {value.on === "due" ? (
        <SelectMenu
          label="How long before"
          options={[...new Set([15, 30, 60, 120, 240, value.minutes])]
            .sort((a, b) => a - b)
            .map((m) => ({
              value: String(m),
              label: m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`,
            }))}
          value={String(value.minutes)}
          onChange={(m) => onChange({ on: "due", minutes: Number(m) })}
        />
      ) : null}
    </div>
  );
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const severalOf = (op: Operator) => op === "anyOf" || op === "noneOf";

/** What a condition starts with once its fact or its operator changed. */
function valueFor(fact: Fact, op: Operator, before?: ConditionValue["value"]) {
  const options = "options" in fact ? fact.options : [];
  const kept = [before ?? []].flat().map(String);
  const known = options.length ? kept.filter((v) => options.some((o) => o.value === v)) : kept;
  const first = known[0] ?? options[0]?.value ?? "";
  return severalOf(op) ? (known.length ? known : first ? [first] : []) : first;
}

interface ConditionPartProps {
  facts: Record<FactName, Fact>;
  value: ConditionValue;
  onChange: (value: ConditionValue | null) => void;
}

export function ConditionPart({ facts, value, onChange }: ConditionPartProps) {
  const fact = facts[value.field as FactName];
  const options = "options" in fact ? fact.options : null;
  const chosen = [value.value].flat().map(String);
  return (
    <div className="hd-part">
      <SelectMenu
        label="What to look at"
        options={FACTS.map((f) => ({ value: f, label: upper(facts[f].label) }))}
        value={value.field}
        onChange={(field) => {
          const next = facts[(field ?? "customer") as FactName];
          const op = OPERATORS[next.type][0];
          onChange({ field: field ?? "customer", op, value: valueFor(next, op) });
        }}
      />
      <SelectMenu
        label="How"
        options={OPERATORS[fact.type].map((op) => ({ value: op, label: OPERATOR_WORDS[op] }))}
        value={value.op}
        onChange={(picked) => {
          const op = (picked ?? value.op) as Operator;
          onChange({ ...value, op, value: valueFor(fact, op, value.value) });
        }}
      />
      {options === null ? (
        <Input
          aria-label="Words"
          placeholder="Words"
          value={String(value.value)}
          onChange={(e) => onChange({ ...value, value: e.target.value })}
        />
      ) : severalOf(value.op) ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button className="hd-many">
                <span className="hd-cut">
                  {options
                    .filter((o) => chosen.includes(o.value))
                    .map((o) => o.label)
                    .join(", ") || "Choose"}
                </span>
              </Button>
            }
          />
          <DropdownMenuContent>
            {options.map((o) => (
              <DropdownMenuCheckboxItem
                key={o.value}
                checked={chosen.includes(o.value)}
                onCheckedChange={(on) =>
                  onChange({
                    ...value,
                    value: on ? [...chosen, o.value] : chosen.filter((v) => v !== o.value),
                  })
                }
              >
                {o.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <SelectMenu
          label="Value"
          options={options}
          value={chosen[0] ?? null}
          onChange={(v) => {
            if (v) onChange({ ...value, value: v });
          }}
        />
      )}
      <Remove label="Remove the condition" onClick={() => onChange(null)} />
    </div>
  );
}

const STEPS: ReadonlyArray<{ value: RuleStepValue["do"]; label: string }> = [
  { value: "priority", label: "Set the priority to" },
  { value: "assign", label: "Assign to" },
  { value: "label", label: "Add the label" },
  { value: "reply", label: "Send the reply" },
  { value: "solve", label: "Solve the ticket" },
  { value: "tell", label: "Tell its assignee" },
];

const START: Record<RuleStepValue["do"], RuleStepValue> = {
  priority: { do: "priority", priority: 2 },
  assign: { do: "assign", personId: "" },
  label: { do: "label", labelId: "" },
  reply: { do: "reply", replyId: "" },
  solve: { do: "solve" },
  tell: { do: "tell" },
};

interface StepPartProps {
  value: RuleStepValue;
  people: People;
  replies: ReadonlyArray<{ id: string; name: string }>;
  onChange: (value: RuleStepValue | null) => void;
}

export function StepPart({ value, people, replies, onChange }: StepPartProps) {
  const desk = useDesk();
  const named = (list: ReadonlyArray<{ id: string; name: string }>) =>
    list.map((x) => ({ value: x.id, label: x.name }));
  return (
    <div className="hd-part">
      <SelectMenu
        label="What to do"
        options={STEPS}
        value={value.do}
        onChange={(next) => onChange(START[(next ?? "tell") as RuleStepValue["do"]])}
      />
      {value.do === "priority" ? (
        <SelectMenu
          label="Priority"
          options={priorityOptions}
          value={String(value.priority)}
          onChange={(p) => onChange({ do: "priority", priority: Number(p) })}
        />
      ) : value.do === "assign" ? (
        <SelectMenu
          label="Person"
          placeholder="Choose someone"
          options={named(people.list)}
          value={value.personId || null}
          onChange={(id) => onChange({ do: "assign", personId: id ?? "" })}
        />
      ) : value.do === "label" ? (
        <SelectMenu
          label="Label"
          placeholder="Choose a label"
          options={named(desk.labels)}
          value={value.labelId || null}
          onChange={(id) => onChange({ do: "label", labelId: id ?? "" })}
        />
      ) : value.do === "reply" ? (
        <SelectMenu
          label="Reply"
          placeholder="Choose a saved reply"
          options={named(replies)}
          value={value.replyId || null}
          onChange={(id) => onChange({ do: "reply", replyId: id ?? "" })}
        />
      ) : (
        <span />
      )}
      <Remove label="Remove the step" onClick={() => onChange(null)} />
    </div>
  );
}
