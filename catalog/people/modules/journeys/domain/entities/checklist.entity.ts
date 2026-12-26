import { entity, z } from "@stackforge/sdk";

export const JourneyKind = z.enum(["arrival", "departure"]);
export type JourneyKindValue = z.output<typeof JourneyKind>;

export const PHASES: Record<JourneyKindValue, readonly [string, string, string]> = {
  arrival: ["Before day 1", "Day 1", "First weeks"],
  departure: ["Handover", "Last day", "End documents"],
};

const TemplateStep = z.object({
  title: z.string().trim().min(1).max(160),
  phase: z.number().int().min(0).max(2),
  /** `person` who arrives or leaves, their `manager`, `hr`, or the id of someone. */
  owner: z.string().min(1),
  /** Days before (negative) or after the first or the last day. */
  days: z.number().int().min(-365).max(365),
});
export type TemplateStepRow = z.output<typeof TemplateStep>;

/** The steps a new arrival or departure starts with. */
export const Checklist = entity(
  "Checklist",
  z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(80),
    kind: JourneyKind,
    steps: z.array(TemplateStep).max(100),
  }),
  {},
);
export type ChecklistRow = Readonly<z.output<typeof Checklist>>;

const step = (title: string, phase: number, owner: string, days: number): TemplateStepRow => ({
  title,
  phase,
  owner,
  days,
});

/** What HR starts from, and changes. */
export const DEFAULT_CHECKLISTS: readonly ChecklistRow[] = [
  {
    id: "arrival",
    name: "Newcomer",
    kind: "arrival",
    steps: [
      step("Sign the contract", 0, "person", -20),
      step("Declare the hire (DPAE)", 0, "hr", -8),
      step("Order the laptop and the badge", 0, "manager", -14),
      step("Pick a buddy", 0, "manager", -14),
      step("Collect the ID and the health insurance form", 0, "hr", -7),
      step("Open the account in Administration", 1, "hr", 0),
      step("Welcome coffee and tour", 1, "manager", 0),
      step("Hand over the laptop, the badge and the keys", 1, "manager", 0),
      step("Book the medical visit", 1, "hr", 0),
      step("First week check-in", 2, "manager", 4),
      step("Confirm the health insurance", 2, "hr", 11),
      step("Review the trial period", 2, "manager", 75),
    ],
  },
  {
    id: "departure",
    name: "Leaver",
    kind: "departure",
    steps: [
      step("Write the handover page", 0, "person", -10),
      step("Give their work to someone", 0, "manager", -7),
      step("Exit interview", 0, "hr", -7),
      step("Return the laptop, the phone and the badge", 1, "person", 0),
      step("Close the account in Administration", 1, "hr", 0),
      step("Work certificate", 2, "hr", 0),
      step("France Travail certificate", 2, "hr", 0),
      step("Final pay statement", 2, "hr", 0),
    ],
  },
];
