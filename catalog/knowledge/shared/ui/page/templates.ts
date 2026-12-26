// The texts a page can start from.
import {
  AlertCircleIcon,
  BulbIcon,
  CheckIcon,
  CheckListIcon,
  UserMultipleIcon,
  type IconDefinition,
} from "@forgeron/icons";
import type { JSONContent } from "@tiptap/react";

const text = (words: string, bold = false): JSONContent => ({
  type: "text",
  text: words,
  ...(bold ? { marks: [{ type: "bold" }] } : {}),
});
const line = (words = ""): JSONContent => ({
  type: "paragraph",
  ...(words ? { content: [text(words)] } : {}),
});
const title = (words: string): JSONContent => ({
  type: "heading",
  attrs: { level: 2 },
  content: [text(words)],
});
const items = (type: string, item: string, lines: string[]): JSONContent => ({
  type,
  content: lines.map((words) => ({ type: item, content: [line(words)] })),
});
const steps = (...lines: string[]) => items("orderedList", "listItem", lines);
const dots = (...lines: string[]) => items("bulletList", "listItem", lines);
const tasks = (...lines: string[]) => items("taskList", "taskItem", lines);
const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((cells, i) => ({
    type: "tableRow",
    content: cells.map((words) => ({
      type: i === 0 ? "tableHeader" : "tableCell",
      content: [line(words)],
    })),
  })),
});
const folded = (summary: string, words: string): JSONContent => ({
  type: "details",
  attrs: { open: true },
  content: [
    { type: "detailsSummary", content: [text(summary)] },
    { type: "detailsContent", content: [line(words)] },
  ],
});

export interface Template {
  id: string;
  name: string;
  icon: IconDefinition;
  content: JSONContent[];
}

export const TEMPLATES: Template[] = [
  {
    id: "procedure",
    name: "Procedure",
    icon: CheckListIcon,
    content: [
      line("In one sentence: what this is for."),
      ...[title("Steps"), steps("First step", "Second step")],
      ...[title("Who decides what"), table(["Case", "Who decides", "Within"], ["", "", ""])],
      ...[title("When it goes wrong"), line()],
    ],
  },
  {
    id: "meeting",
    name: "Meeting notes",
    icon: UserMultipleIcon,
    content: [
      { type: "paragraph", content: [text("With", true), text(" ")] },
      ...[title("Decided"), dots("")],
      ...[title("To do"), tasks("")],
    ],
  },
  {
    id: "decision",
    name: "Decision",
    icon: CheckIcon,
    content: [
      line("We decided to…"),
      ...[title("Why"), line()],
      ...[title("What else we looked at"), dots("")],
    ],
  },
  {
    id: "incident",
    name: "Incident review",
    icon: AlertCircleIcon,
    content: [
      {
        type: "callout",
        attrs: { tone: "info" },
        content: [line("We look at how the work is organised, not at who did what.")],
      },
      ...[title("What happened"), line()],
      ...[title("What we change"), tasks("")],
    ],
  },
  {
    id: "faq",
    name: "Questions and answers",
    icon: BulbIcon,
    content: [
      folded("A question people ask", "The answer, in two lines."),
      folded("Another one", "Its answer."),
    ],
  },
];
