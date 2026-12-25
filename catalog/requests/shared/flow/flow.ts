// The approval flow. One set of rules per request type; the same function draws the flow in the
// form ("Who approves"), in the editor ("Try it") and on a request once it is sent. No I/O: the
// people behind each role are given.
import { z } from "@stackforge/sdk";

/** Who a rule asks. The manager and the owner depend on the request, the others on Settings. */
export const WHO_KEYS = ["manager", "owner", "finance", "direction", "it", "hr", "office"] as const;
export const WhoKey = z.enum(WHO_KEYS);
export type Who = z.output<typeof WhoKey>;

/** The roles that Settings gives to a team or to people. */
export const ROLES = ["direction", "finance", "it", "hr", "office"] as const;
export type Role = (typeof ROLES)[number];

export const WHO: Readonly<Record<Who, { label: string; title: string }>> = {
  manager: { label: "Their manager", title: "Manager" },
  owner: { label: "Owner of the type", title: "Owner" },
  finance: { label: "Finance", title: "Finance" },
  direction: { label: "Direction", title: "Direction" },
  it: { label: "IT", title: "IT" },
  hr: { label: "HR", title: "HR" },
  office: { label: "Office", title: "Office" },
};

export const Condition = z.object({
  field: z.enum(["amount", "days"]),
  op: z.literal("over"),
  value: z.number().min(0),
});

export const Rule = z.object({
  id: z.string().min(1).max(40),
  who: WhoKey,
  /** null: always. */
  when: Condition.nullable(),
  /** One person of the group is enough, or everyone. */
  mode: z.enum(["one", "all"]),
  /** Runs at the same time as the step above. */
  together: z.boolean().default(false),
});
export type RuleValue = z.output<typeof Rule>;

/** What happens after the last yes: someone is told, or someone has something to do. */
export const After = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(["tell", "do"]),
  who: WhoKey,
  text: z.string().trim().min(1).max(120),
});
export type AfterValue = z.output<typeof After>;

export const StepState = z.enum(["done", "current", "todo", "declined", "skipped"]);

export const Answer = z.object({
  by: z.string(),
  ok: z.boolean(),
  at: z.string(),
  note: z.string().nullable(),
});

/** One person or group that decides, or that has something to do once it is approved. */
export const Lane = z.object({
  id: z.string(),
  kind: z.enum(["approval", "task"]),
  who: WhoKey,
  title: z.string(),
  state: StepState,
  /** Those who are asked; who already answered stays in the list. */
  people: z.array(z.string()),
  /** How many must say yes. */
  need: z.int().min(0),
  answers: z.array(Answer),
  /** Why this step is here, or why it was passed over. */
  why: z.string().nullable(),
});
export type LaneValue = z.output<typeof Lane>;

/** A step: one lane, or several that run at the same time. */
export const Step = z.object({ id: z.string(), state: StepState, lanes: z.array(Lane).min(1) });
export type StepValue = z.output<typeof Step>;

export interface Facts {
  amount: number | null;
  days: number | null;
}

/** The people behind each role for one requester, the requester left out. */
export type Approvers = Readonly<Record<Who, readonly string[]>>;

export const euro = (n: number): string =>
  `€${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const conditionText = (when: RuleValue["when"]): string =>
  when === null
    ? "Always"
    : when.field === "amount"
      ? `Over ${euro(when.value)}`
      : `Over ${when.value} days`;

const applies = (rule: RuleValue, facts: Facts): boolean =>
  rule.when === null || (facts[rule.when.field] ?? 0) > rule.when.value;

export const titleOf = (step: StepValue): string => step.lanes.map((l) => l.title).join(" and ");

/** The steps a request goes through: its approvals, then what people do once it is approved. */
export function flowOf(
  rules: readonly RuleValue[],
  after: readonly AfterValue[],
  facts: Facts,
  approvers: Approvers,
): StepValue[] {
  const out: StepValue[] = [];
  for (const rule of rules) {
    const on = applies(rule, facts);
    const people = on ? [...approvers[rule.who]] : [];
    const text = conditionText(rule.when);
    const lane: LaneValue = {
      id: rule.id,
      kind: "approval",
      who: rule.who,
      title: WHO[rule.who].title,
      state: on ? "todo" : "skipped",
      people,
      need: rule.mode === "all" ? people.length : Math.min(1, people.length),
      answers: [],
      why: on ? (rule.when === null ? null : text) : `Only ${text.toLowerCase()}`,
    };
    const last = out.at(-1);
    if (rule.together && on && last !== undefined && last.state !== "skipped")
      out[out.length - 1] = { ...last, lanes: [...last.lanes, lane] };
    else out.push({ id: rule.id, state: lane.state, lanes: [lane] });
  }
  for (const task of after) {
    if (task.kind !== "do") continue;
    const people = [...approvers[task.who]];
    out.push({
      id: task.id,
      state: "todo",
      lanes: [
        {
          id: task.id,
          kind: "task",
          who: task.who,
          title: task.text,
          state: "todo",
          people,
          need: 1,
          answers: [],
          why: null,
        },
      ],
    });
  }
  return out;
}

const isTask = (step: StepValue): boolean => step.lanes[0]?.kind === "task";
export const approvalsOf = (steps: readonly StepValue[]): StepValue[] =>
  steps.filter((s) => !isTask(s));

/** The steps nobody can do: their roles have no one in Settings. */
export const emptyLanes = (steps: readonly StepValue[]): LaneValue[] =>
  steps.flatMap((s) => s.lanes).filter((l) => l.state !== "skipped" && l.people.length === 0);

/** Who the request waits for now, those who already answered left out. */
export const waitingOn = (steps: readonly StepValue[]): string[] => [
  ...new Set(
    steps
      .flatMap((s) => s.lanes)
      .filter((l) => l.state === "current")
      .flatMap((l) => l.people.filter((p) => !l.answers.some((a) => a.by === p))),
  ),
];

/** The lane that waits for `person`. */
export const turnOf = (steps: readonly StepValue[], person: string): LaneValue | undefined =>
  steps
    .flatMap((s) => s.lanes)
    .find(
      (l) =>
        l.state === "current" &&
        l.people.includes(person) &&
        !l.answers.some((a) => a.by === person),
    );

/** One no is enough: those asked at the same time have nothing left to say. */
function settle(step: StepValue): StepValue {
  const { lanes } = step;
  if (lanes.some((l) => l.state === "declined")) {
    const over = (l: LaneValue): LaneValue =>
      l.state === "current" ? { ...l, state: "skipped", why: "Not needed any more" } : l;
    return { ...step, state: "declined", lanes: lanes.map(over) };
  }
  return { ...step, state: lanes.every((l) => l.state === "done") ? "done" : step.state };
}

/** Writes an answer on its lane. The same answer twice changes nothing. */
export function answer(
  steps: readonly StepValue[],
  laneId: string,
  given: z.output<typeof Answer>,
): StepValue[] {
  return steps.map((step) =>
    settle({
      ...step,
      lanes: step.lanes.map((lane) => {
        if (lane.id !== laneId || lane.state !== "current") return lane;
        if (lane.answers.some((a) => a.by === given.by)) return lane;
        const answers = [...lane.answers, given];
        const yes = answers.filter((a) => a.ok).length;
        const state = !given.ok ? "declined" : yes >= lane.need ? "done" : "current";
        return { ...lane, answers, state };
      }),
    }),
  );
}

const start = (step: StepValue): StepValue => ({
  ...step,
  state: "current",
  lanes: step.lanes.map((l) => ({ ...l, state: "current" as const })),
});

/**
 * Opens what comes next once nothing waits: the next approval, or, after the last one, every task
 * at once. Gives back the same steps when something still waits or was declined.
 */
export function advance(steps: readonly StepValue[]): StepValue[] {
  if (steps.some((s) => s.state === "current" || s.state === "declined")) return [...steps];
  const next = steps.find((s) => s.state === "todo");
  if (next === undefined) return [...steps];
  return steps.map((s) => (s === next || (isTask(next) && s.state === "todo") ? start(s) : s));
}

/** The status the steps give a request that was sent. */
export function statusOf(
  steps: readonly StepValue[],
): "waiting" | "declined" | "doing" | "approved" {
  if (steps.some((s) => s.state === "declined")) return "declined";
  const open = steps.filter((s) => s.state === "current" || s.state === "todo");
  if (open.length === 0) return "approved";
  return open.every(isTask) ? "doing" : "waiting";
}
