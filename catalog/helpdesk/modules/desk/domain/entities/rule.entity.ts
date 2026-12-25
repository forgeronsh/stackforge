import { condition } from "@stackforge/app-kit/conditions";
import { entity, z } from "@stackforge/sdk";

/** When a rule looks at a ticket. `silent` counts days, `due` minutes. */
export const RuleMoment = z.discriminatedUnion("on", [
  z.object({ on: z.literal("opened") }),
  z.object({ on: z.literal("wrote") }),
  z.object({ on: z.literal("silent"), days: z.int().min(1).max(60) }),
  z.object({ on: z.literal("due"), minutes: z.int().min(5).max(480) }),
]);

/** What a rule does. */
export const RuleStep = z.discriminatedUnion("do", [
  z.object({ do: z.literal("priority"), priority: z.int().min(0).max(4) }),
  z.object({ do: z.literal("assign"), personId: z.string().min(1) }),
  z.object({ do: z.literal("label"), labelId: z.string().min(1) }),
  z.object({ do: z.literal("reply"), replyId: z.string().min(1) }),
  z.object({ do: z.literal("solve") }),
  z.object({ do: z.literal("tell") }),
]);

const RuleSchema = z.object({
  id: z.string(),
  when: RuleMoment,
  /** All of them hold; an empty list always does. */
  conditions: z.array(condition).max(10),
  steps: z.array(RuleStep).min(1).max(6),
  on: z.boolean(),
  position: z.int().min(0),
});

export type RuleRow = Readonly<z.output<typeof RuleSchema>>;
export type RuleMomentValue = z.output<typeof RuleMoment>;
export type RuleStepValue = z.output<typeof RuleStep>;

const HOUR = 3_600_000;

export const Rule = entity("Rule", RuleSchema, {
  /**
   * Whether the time of a rule has come: `since` is when the wait for the customer began, `due`
   * when a reply is due. A rule of another moment never waits.
   */
  ripe(rule, now: Date, { since, due }: { since: Date | null; due: Date | null }): boolean {
    if (rule.when.on === "silent") {
      return since !== null && now.getTime() - since.getTime() >= rule.when.days * 24 * HOUR;
    }
    if (rule.when.on === "due") {
      return due !== null && due.getTime() - now.getTime() <= rule.when.minutes * 60_000;
    }
    return false;
  },
});
