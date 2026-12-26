// A rule, part by part: when it runs, what must be true, what it does.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { useMemo, useState } from "react";

import { factsOf } from "../../../shared/facts.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import type { People } from "../../../shared/ui/people.tsx";
import type { deleteRule } from "../actions/delete-rule.action.ts";
import type { saveRule } from "../actions/save-rule.action.ts";
import type { RuleRow, RuleStepValue } from "../index.ts";
import type { listReplies } from "../queries/list-replies.query.ts";
import type { listRules } from "../queries/list-rules.query.ts";
import { ConditionPart, MomentPart, StepPart } from "./rule-parts.tsx";
import type { Moment } from "./sentences.ts";

type ConditionValue = RuleRow["conditions"][number];

interface RuleDialogProps {
  rule: ResultOf<typeof listRules>[number] | null;
  people: People;
  replies: ResultOf<typeof listReplies>;
  onClose: () => void;
}

const replaced = <T,>(list: readonly T[], at: number, value: T | null): T[] =>
  list.flatMap((x, i) => (i === at ? (value === null ? [] : [value]) : [x]));

/** A step still waits for its person, its label or its reply. */
const whole = (step: RuleStepValue) =>
  step.do === "assign"
    ? step.personId !== ""
    : step.do === "label"
      ? step.labelId !== ""
      : step.do !== "reply" || step.replyId !== "";

export function RuleDialog({ rule, people, replies, onClose }: RuleDialogProps) {
  const desk = useDesk();
  const facts = useMemo(() => factsOf(desk), [desk]);
  const { run, pending } = useAction<typeof saveRule>("desk.saveRule");
  const { run: remove } = useAction<typeof deleteRule>("desk.deleteRule");
  const [when, setWhen] = useState<Moment>(rule?.when ?? { on: "opened" });
  const [conditions, setConditions] = useState<ConditionValue[]>(rule?.conditions ?? []);
  const [steps, setSteps] = useState<RuleStepValue[]>(
    rule?.steps ?? [{ do: "priority", priority: 2 }],
  );
  const ready =
    steps.length > 0 &&
    steps.every(whole) &&
    conditions.every((c) => facts.schema.safeParse(c).success) &&
    !pending;
  const save = async () => {
    const values = { ...(rule ? { id: rule.id } : {}), when, conditions, steps };
    if (await desk.attempt(() => run(values), "Rule saved")) onClose();
  };
  const drop = async (id: string) => {
    const done = await desk.attempt(
      async () => {
        await remove({ id });
        return true;
      },
      "Rule deleted",
      () => remove({ id, restore: true }),
    );
    if (done) onClose();
  };
  return (
    <Dialog
      title={rule ? "Edit the rule" : "New rule"}
      onClose={onClose}
      footer={
        <>
          {rule ? (
            <Button variant="ghost" onClick={() => void drop(rule.id)}>
              Delete
            </Button>
          ) : null}
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            {rule ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      <div className="hd-form">
        <fieldset className="hd-parts">
          <legend>When</legend>
          <MomentPart value={when} onChange={setWhen} />
        </fieldset>
        <fieldset className="hd-parts">
          <legend>And if</legend>
          {conditions.map((c, i) => (
            <ConditionPart
              key={i}
              facts={facts.facts}
              value={c}
              onChange={(next) => setConditions((list) => replaced(list, i, next))}
            />
          ))}
          {conditions.length < 10 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setConditions((list) => [...list, { field: "customer", op: "is", value: "key" }])
              }
            >
              Add a condition
            </Button>
          ) : null}
        </fieldset>
        <fieldset className="hd-parts">
          <legend>Then</legend>
          {steps.map((step, i) => (
            <StepPart
              key={i}
              value={step}
              people={people}
              replies={replies}
              onChange={(next) => setSteps((list) => replaced(list, i, next))}
            />
          ))}
          {steps.length < 6 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSteps((list) => [...list, { do: "tell" }])}
            >
              Add a step
            </Button>
          ) : null}
        </fieldset>
      </div>
    </Dialog>
  );
}
