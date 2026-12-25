// What the conditions of a rule can look at. The server checks a rule with it before it is
// stored, the settings page writes its sentences with it.
import { conditions, type Conditions, type Fact } from "@stackforge/app-kit/conditions";

export const TYPE_NAMES = { key: "Key account", standard: "Standard", small: "Small" } as const;

export const FACTS = ["customer", "subject", "text", "inbox", "labels"] as const;
export type FactName = (typeof FACTS)[number];

interface Named {
  id: string;
  name: string;
}

export function factsOf(desk: {
  inboxes: readonly Named[];
  labels: readonly Named[];
}): Conditions<FactName> {
  const options = (list: readonly Named[]) => list.map((x) => ({ value: x.id, label: x.name }));
  const facts: Record<FactName, Fact> = {
    customer: {
      type: "choice",
      label: "the customer",
      options: Object.entries(TYPE_NAMES).map(([value, label]) => ({ value, label })),
    },
    subject: { type: "text", label: "the subject" },
    text: { type: "text", label: "the message" },
    inbox: { type: "choice", label: "the inbox", options: options(desk.inboxes) },
    labels: { type: "tags", label: "the labels", options: options(desk.labels) },
  };
  return conditions(facts);
}
