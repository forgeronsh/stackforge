// The history of an issue in words: "changed the status from Todo to Done", never the name of a
// field or an id.
import { PRIORITIES, shortDay } from "./model.ts";

export interface Change {
  field: string;
  from?: unknown;
  to?: unknown;
}

export interface Names {
  person: (id: string) => string;
  status: (id: string) => string | undefined;
  label: (id: string) => string | undefined;
  project: (id: string) => string | undefined;
  cycle: (id: string) => string | undefined;
  milestone: (id: string) => string | undefined;
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

/** "set", "changed" or "removed" a field that holds one thing. */
function one(what: string, from: string | null, to: string | null): string {
  if (to === null) return `removed the ${what}${from ? ` ${from}` : ""}`;
  return from === null ? `set the ${what} to ${to}` : `changed the ${what} from ${from} to ${to}`;
}

function change(c: Change, names: Names): string {
  const from = text(c.from);
  const to = text(c.to);
  const named = (what: string, name: (id: string) => string | undefined) =>
    to && name(to) === undefined
      ? `changed the ${what}`
      : one(what, from && (name(from) ?? null), to && (name(to) ?? null));
  switch (c.field) {
    case "title":
      return `renamed it to “${to ?? ""}”`;
    case "description":
      return "edited the description";
    case "statusId":
      return named("status", names.status);
    case "priority":
      return `set the priority to ${PRIORITIES[Number(c.to)] ?? "No priority"}`;
    case "estimate":
      return c.to === null ? "removed the estimate" : `set the estimate to ${String(c.to)}`;
    case "assigneeId":
      return to ? `assigned it to ${names.person(to)}` : "removed the assignee";
    case "labelIds": {
      const before = list(c.from);
      const after = list(c.to);
      const say = (ids: string[]) => ids.map((id) => names.label(id) ?? "a label").join(", ");
      const added = after.filter((id) => !before.includes(id));
      const removed = before.filter((id) => !after.includes(id));
      return [
        added.length ? `added ${say(added)}` : "",
        removed.length ? `removed ${say(removed)}` : "",
      ]
        .filter(Boolean)
        .join(" and ");
    }
    case "dueDate":
      return one("due date", from && shortDay(from), to && shortDay(to));
    case "projectId":
      return named("project", names.project);
    case "milestoneId":
      return named("milestone", names.milestone);
    case "cycleId":
      return named("cycle", names.cycle);
    case "parentId":
      return to ? "made it a sub-issue" : "took it out of its parent";
    case "links":
      return "changed the links";
    case "blocks":
      return to ? `marked it as blocking ${to}` : `no longer blocks ${from ?? ""}`;
    case "blockedBy":
      return to ? `marked it as blocked by ${to}` : `is no longer blocked by ${from ?? ""}`;
    case "related":
      return to ? `related it to ${to}` : `unrelated it from ${from ?? ""}`;
    default:
      return "changed the issue";
  }
}

const KINDS: Record<string, string> = {
  created: "created the issue",
  moved: "moved it to another team",
  archived: "archived it",
  unarchived: "brought it back from the archive",
  trashed: "deleted it",
  restored: "restored it",
  duplicate: "marked it as a duplicate",
};

export function describe(
  entry: { kind: string; changes: readonly Change[] },
  names: Names,
): string {
  const kind = KINDS[entry.kind];
  if (kind) return kind;
  return (
    entry.changes
      .map((c) => change(c, names))
      .filter(Boolean)
      .join(", ") || "changed the issue"
  );
}

const MENTION = /\[([^\]]+)\]\(person:([^)]+)\)/g;

/** A comment as people read it: its text, with each mention `[Name](person:id)` apart. */
export function partsOf(body: string): { text: string; mention: boolean }[] {
  const parts: { text: string; mention: boolean }[] = [];
  let at = 0;
  for (const found of body.matchAll(MENTION)) {
    if (found.index > at) parts.push({ text: body.slice(at, found.index), mention: false });
    parts.push({ text: `@${found[1]}`, mention: true });
    at = found.index + found[0].length;
  }
  if (at < body.length) parts.push({ text: body.slice(at), mention: false });
  return parts;
}

/** What is sent for what was typed: `@Name` of someone known becomes a mention they hear of. */
export function withMentions(
  text: string,
  people: readonly { id: string; name: string }[],
): string {
  // The longest name first: "@Ana Silva" is not "@Ana".
  const known = [...people].sort((a, b) => b.name.length - a.name.length);
  return text
    .split(/(?=@)/)
    .map((piece) => {
      const person = known.find(
        (p) =>
          piece.startsWith(`@${p.name}`) && !/^[\p{L}\p{N}]/u.test(piece.slice(p.name.length + 1)),
      );
      return person
        ? `[${person.name}](person:${person.id})${piece.slice(person.name.length + 1)}`
        : piece;
    })
    .join("");
}
