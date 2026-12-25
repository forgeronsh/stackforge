// The request types every Organization starts with. An admin changes them; what changed is kept in
// the table `request_types`, under the same id.
import type { AfterValue, RuleValue, Who } from "./flow.ts";
import { FormField, type FormFieldValue } from "./form.ts";

export const GROUPS = ["Time and people", "Money", "IT and access", "Office"] as const;

export interface TypeValue {
  id: string;
  name: string;
  group: string;
  line: string;
  /** A name of `TYPE_ICONS` (shared/ui/icons.ts). */
  icon: string;
  ownerId: string | null;
  /** The letters before the number of its requests: PUR-142. */
  code: string;
  fields: FormFieldValue[];
  rules: RuleValue[];
  after: AfterValue[];
  /** Offered to everyone. */
  live: boolean;
  /** Other words that find it, in English and in French. */
  words: string;
}

type Field = Partial<FormFieldValue> & Pick<FormFieldValue, "id" | "label" | "kind">;
const form = (...fields: Field[]) => fields.map((f) => FormField.parse(f));

const rule = (
  id: string,
  who: Who,
  more: { amount?: number; days?: number; together?: boolean } = {},
): RuleValue => ({
  id,
  who,
  when:
    more.amount !== undefined
      ? { field: "amount", op: "over", value: more.amount }
      : more.days !== undefined
        ? { field: "days", op: "over", value: more.days }
        : null,
  mode: "one",
  together: more.together ?? false,
});
const does = (id: string, who: Who, text: string): AfterValue => ({ id, kind: "do", who, text });

const why: Field = {
  id: "why",
  label: "Why",
  kind: "long",
  placeholder: "What it changes for the team",
};
const what: Field = { id: "title", label: "What", kind: "text" };
const files: Field = { id: "files", label: "Files", kind: "files", optional: true };

type Default = Omit<TypeValue, "ownerId" | "live" | "after"> &
  Partial<Pick<TypeValue, "live" | "after">>;
const type = (values: Default): TypeValue => ({ ownerId: null, live: true, after: [], ...values });

export const DEFAULT_TYPES: readonly TypeValue[] = [
  type({
    id: "timeoff",
    name: "Time off",
    group: "Time and people",
    line: "Holidays, RTT, family events",
    icon: "beach",
    code: "TIM",
    words: "holiday holidays vacation leave days off rtt sick congé congés vacances",
    fields: form(
      {
        id: "kind",
        label: "Type",
        kind: "choice",
        options: ["Paid holidays", "RTT", "Family event", "Unpaid"],
      },
      { id: "period", label: "Dates", kind: "period" },
      { id: "why", label: "Note", kind: "long", optional: true },
    ),
    rules: [rule("m", "manager"), rule("h", "hr", { days: 10 })],
    after: [does("book", "hr", "Book the days")],
  }),
  type({
    id: "remote",
    name: "Remote day",
    group: "Time and people",
    line: "A day away from the office",
    icon: "home",
    code: "REM",
    words: "home work remote télétravail",
    fields: form({ id: "date", label: "Day", kind: "date" }, { ...why, optional: true }),
    rules: [rule("m", "manager")],
  }),
  type({
    id: "training",
    name: "Training",
    group: "Time and people",
    line: "A course, a conference",
    icon: "graduation",
    code: "TRA",
    words: "course conference learn formation",
    fields: form(what, { id: "amount", label: "Price", kind: "money" }, why, files),
    rules: [
      rule("m", "manager"),
      rule("h", "hr"),
      rule("f", "finance", { amount: 1000, together: true }),
    ],
    after: [does("register", "hr", "Register the person")],
  }),
  type({
    id: "document",
    name: "HR document",
    group: "Time and people",
    line: "Certificate, payslip copy",
    icon: "certificate",
    code: "DOC",
    words: "certificate payslip attestation bulletin",
    fields: form({
      id: "title",
      label: "Document",
      kind: "choice",
      options: ["Employment certificate", "Payslip copy", "Salary statement"],
    }),
    rules: [rule("h", "hr")],
    after: [does("send", "hr", "Send the document")],
  }),
  type({
    id: "purchase",
    name: "Purchase",
    group: "Money",
    line: "Anything the company buys",
    icon: "shopping",
    code: "PUR",
    words: "buy order supplier quote machine achat acheter commande",
    fields: form(
      { ...what, placeholder: "Edge bander, 12 boxes of screws" },
      { id: "amount", label: "Total, taxes included", kind: "money" },
      { id: "supplier", label: "Supplier", kind: "text", optional: true },
      why,
      { ...files, label: "Quotes", hint: "Two quotes over €5,000." },
    ),
    rules: [
      rule("m", "manager"),
      rule("f", "finance", { amount: 500 }),
      rule("d", "direction", { amount: 5000, together: true }),
    ],
    after: [does("order", "office", "Order and delivery")],
  }),
  type({
    id: "travel",
    name: "Business trip",
    group: "Money",
    line: "Train, hotel, meals",
    icon: "airplane",
    code: "TRV",
    words: "train hotel travel plane trip voyage déplacement",
    fields: form(
      { ...what, label: "Where and what for" },
      { id: "period", label: "Dates", kind: "period" },
      { id: "amount", label: "Estimated cost", kind: "money" },
      files,
    ),
    rules: [rule("m", "manager"), rule("f", "finance", { amount: 1000 })],
  }),
  type({
    id: "advance",
    name: "Expense advance",
    group: "Money",
    line: "Cash before you spend",
    icon: "euro",
    code: "ADV",
    words: "cash money advance avance",
    fields: form({ id: "amount", label: "Amount", kind: "money" }, why),
    rules: [rule("f", "finance")],
    after: [does("pay", "finance", "Pay the advance")],
  }),
  type({
    id: "access",
    name: "Access to an app",
    group: "IT and access",
    line: "A role, for a set time if you want",
    icon: "key",
    code: "ACC",
    words: "role permission login right access accès droit",
    fields: form(
      { id: "title", label: "App", kind: "text", lead: "Access to" },
      { id: "role", label: "Role", kind: "text", optional: true },
      {
        id: "until",
        label: "For",
        kind: "choice",
        options: ["1 day", "7 days", "30 days", "No end"],
      },
      why,
    ),
    rules: [rule("o", "owner")],
    after: [does("give", "it", "Give the access")],
  }),
  type({
    id: "software",
    name: "Software",
    group: "IT and access",
    line: "A new tool or more seats",
    icon: "laptop",
    code: "SFT",
    words: "licence license seat seats subscription tool logiciel abonnement",
    fields: form(what, { id: "amount", label: "Price per year", kind: "money" }, why),
    rules: [rule("m", "manager"), rule("i", "it")],
    after: [does("set", "it", "Set it up")],
  }),
  type({
    id: "arrival",
    name: "New arrival",
    group: "IT and access",
    line: "Laptop, accounts, badge, desk",
    icon: "arrival",
    code: "NEW",
    words: "onboarding hire laptop newcomer arrivée",
    fields: form(
      { ...what, label: "Who arrives" },
      { id: "date", label: "First day", kind: "date" },
      why,
    ),
    rules: [rule("h", "hr"), rule("i", "it", { together: true })],
    after: [does("laptop", "it", "Laptop and accounts"), does("desk", "office", "Badge and desk")],
  }),
  type({
    id: "badge",
    name: "Badge and keys",
    group: "Office",
    line: "Doors, depot, parking",
    icon: "door",
    code: "BAD",
    words: "door parking badge key clé clés",
    fields: form(what, why),
    rules: [rule("o", "office")],
    after: [does("give", "office", "Hand it over")],
  }),
  type({
    id: "contract",
    name: "Contract review",
    group: "Office",
    line: "Before you sign anything",
    icon: "contract",
    code: "CTR",
    live: false,
    words: "legal sign contract contrat",
    fields: form(what, files, why),
    rules: [rule("d", "direction")],
  }),
  type({
    id: "other",
    name: "Something else",
    group: "Office",
    line: "In your words, to your manager",
    icon: "help",
    code: "REQ",
    words: "other autre",
    fields: form(what, why, files),
    rules: [rule("m", "manager")],
  }),
];
