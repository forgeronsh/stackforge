// What the desk does by itself, each rule as a sentence: when, if, then.
import { Switch } from "@stackforge/ui/controls";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { useMemo, useState } from "react";

import { factsOf, type FactName } from "../../../shared/facts.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import { Nothing, Waiting } from "../../../shared/ui/parts.tsx";
import type { People } from "../../../shared/ui/people.tsx";
import { useRead } from "../../../shared/ui/read.ts";
import type { saveRule } from "../actions/save-rule.action.ts";
import type { listReplies } from "../queries/list-replies.query.ts";
import type { listRules } from "../queries/list-rules.query.ts";
import type { SectionProps } from "./inboxes.tsx";
import { RuleDialog } from "./rule-dialog.tsx";
import { momentWords, stepWords, type Names } from "./sentences.ts";

type Rule = ResultOf<typeof listRules>[number];

export function Rules({ adding, onAdded, people }: SectionProps & { people: People }) {
  const desk = useDesk();
  const { data: rules, error } = useRead<typeof listRules>("desk.rules", {});
  const { data: replies = [] } = useRead<typeof listReplies>("desk.replies", {});
  const { run } = useAction<typeof saveRule>("desk.saveRule");
  const [editing, setEditing] = useState<Rule | null>(null);
  const facts = useMemo(() => factsOf(desk), [desk]);
  const names: Names = {
    person: people.name,
    label: (id) => desk.labels.find((l) => l.id === id)?.name ?? "a deleted label",
    reply: (id) => replies.find((r) => r.id === id)?.name ?? "a deleted reply",
  };
  if (!rules) return <Waiting error={error} />;
  const words = (rule: Rule) => {
    const conditions = rule.conditions.map((c) => ({ ...c, field: c.field as FactName }));
    const steps = new Intl.ListFormat("en-GB").format(rule.steps.map((s) => stepWords(s, names)));
    return (
      <>
        <span>When</span> {momentWords(rule.when)}
        {conditions.length ? (
          <>
            {" "}
            <span>and</span> {facts.sentence(conditions)}
          </>
        ) : null}
        <br />
        <span>then</span> {steps}
      </>
    );
  };
  const close = () => {
    setEditing(null);
    onAdded();
  };
  return (
    <div>
      {rules.map((rule) => (
        <div key={rule.id} className="hd-ruled" {...(rule.on ? {} : { "data-off": "" })}>
          {desk.admin ? (
            <button type="button" className="hd-rule" onClick={() => setEditing(rule)}>
              {words(rule)}
            </button>
          ) : (
            <p className="hd-rule">{words(rule)}</p>
          )}
          <Switch
            aria-label={`When ${momentWords(rule.when)}`}
            checked={rule.on}
            disabled={!desk.admin}
            onCheckedChange={(on) => void desk.attempt(() => run({ id: rule.id, on }))}
          />
        </div>
      ))}
      {rules.length === 0 ? (
        <Nothing
          scene="tray"
          title="No rule yet"
          text="A rule sorts, assigns or answers for you: when a ticket comes, when a reply is due."
        />
      ) : null}
      {adding || editing ? (
        <RuleDialog rule={editing} people={people} replies={replies} onClose={close} />
      ) : null}
    </div>
  );
}
