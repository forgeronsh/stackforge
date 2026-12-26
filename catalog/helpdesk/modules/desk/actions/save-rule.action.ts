import { action, domainError, z } from "@stackforge/sdk";

import { factsOf } from "../../../shared/facts.ts";
import { Rule, type RuleRow } from "../domain/entities/rule.entity.ts";

export const saveRule = action(
  {
    name: "desk.saveRule",
    description:
      "Add a rule, or change the one given by id (on: false switches it off). when: a ticket is opened, the customer wrote, the customer is silent for some days, a reply is due in some minutes. conditions on customer (key, standard, small), subject, text, inbox, labels must all hold. steps: set the priority, assign, add a label, send a saved reply, solve, tell the assignee.",
    access: "admin",
    input: z.object({
      id: z.string().optional(),
      when: Rule.shape.when.optional(),
      conditions: Rule.shape.conditions.optional(),
      steps: Rule.shape.steps.optional(),
      on: z.boolean().optional(),
    }),
    output: Rule,
  },
  async ({ id, ...fields }, { rules, inboxes, labels, replies, ids }) => {
    const known: RuleRow | undefined = id === undefined ? undefined : await rules.get(id);
    const { when = known?.when, steps = known?.steps } = fields;
    if (when === undefined || steps === undefined)
      throw domainError("INVALID_INPUT", "A rule says when it runs and what it does.");
    const next = Rule.create({
      conditions: [],
      on: true,
      position: await rules.count(),
      ...known,
      ...fields,
      id: known?.id ?? ids.next("ru"),
      when,
      steps,
    });
    const facts = factsOf({ inboxes: await inboxes.list(), labels: await labels.list() });
    for (const condition of next.conditions) {
      const checked = facts.schema.safeParse(condition);
      if (!checked.success)
        throw domainError("INVALID_INPUT", checked.error.issues[0]?.message ?? "Not a condition.");
    }
    for (const step of next.steps) {
      if (step.do === "label") await labels.get(step.labelId);
      if (step.do === "reply") await replies.get(step.replyId);
    }
    return known ? rules.update(next) : rules.insert(next);
  },
);
