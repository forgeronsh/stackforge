// What changed between two texts of a page: block by block first, then word by word inside a
// block that changed. The result is a text too, where `added` and `removed` are marks (on words)
// or an attribute (on whole blocks), so the page draws it with its usual editor, read only.
import { isTextBlock, words, type DocNode, type Mark } from "./doc.ts";

type Change = "added" | "removed";
type Step<T> =
  | { kind: "same"; from: T; to: T }
  | { kind: "added"; item: T }
  | { kind: "removed"; item: T };

/** Past this many comparisons, the middle is shown as replaced: exact, only less fine. */
const MAX_CELLS = 4_000_000;

/** The shortest way from one list to the other, by their longest common part. */
function steps<T>(from: readonly T[], to: readonly T[], key: (item: T) => string): Step<T>[] {
  const a = from.map(key);
  const b = to.map(key);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const same = (i: number, j: number): Step<T> => ({ kind: "same", from: from[i]!, to: to[j]! });
  const out: Step<T>[] = [];
  for (let i = 0; i < start; i += 1) out.push(same(i, i));
  const rows = endA - start;
  const columns = endB - start;
  if (rows * columns > MAX_CELLS) {
    for (let i = start; i < endA; i += 1) out.push({ kind: "removed", item: from[i]! });
    for (let j = start; j < endB; j += 1) out.push({ kind: "added", item: to[j]! });
  } else {
    const width = columns + 1;
    const long = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i -= 1)
      for (let j = columns - 1; j >= 0; j -= 1)
        long[i * width + j] =
          a[start + i] === b[start + j]
            ? long[(i + 1) * width + j + 1]! + 1
            : Math.max(long[(i + 1) * width + j]!, long[i * width + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < rows || j < columns) {
      if (i < rows && j < columns && a[start + i] === b[start + j]) {
        out.push(same(start + i, start + j));
        i += 1;
        j += 1;
      } else if (
        i < rows &&
        (j === columns || long[(i + 1) * width + j]! >= long[i * width + j + 1]!)
      ) {
        out.push({ kind: "removed", item: from[start + i]! });
        i += 1;
      } else {
        out.push({ kind: "added", item: to[start + j]! });
        j += 1;
      }
    }
  }
  for (let i = endA, j = endB; i < a.length; i += 1, j += 1) out.push(same(i, j));
  return out;
}

/** JSON with its keys in order: the same block saved twice reads the same. */
const same = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === "object" && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

/** The words of a block, one node each, so that they can be compared. */
function split(nodes: readonly DocNode[]): DocNode[] {
  return nodes.flatMap((node) =>
    node.type === "text"
      ? (node.text ?? "")
          .split(/(\s+|[.,;:!?()"“”«»])/u)
          .filter((text) => text !== "")
          .map((text) => ({ ...node, text }))
      : [node],
  );
}

const marked = (node: DocNode, change: Change): DocNode =>
  node.type === "text"
    ? { ...node, marks: [...(node.marks ?? []), { type: change } as Mark] }
    : { ...node, attrs: { ...node.attrs, change } };

const join = (nodes: readonly DocNode[]): DocNode[] => {
  const out: DocNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (last?.type === "text" && node.type === "text" && same(last.marks) === same(node.marks))
      out[out.length - 1] = { ...last, text: `${last.text ?? ""}${node.text ?? ""}` };
    else out.push(node);
  }
  return out;
};

/** Every word of a block, marked. */
const whole = (node: DocNode, change: Change): DocNode =>
  node.content === undefined
    ? marked(node, change)
    : { ...node, content: node.content.map((child) => whole(child, change)) };

/** How much two blocks have in common, from 0 to 1, by their words. */
function likeness(a: DocNode, b: DocNode): number {
  if (a.type !== b.type) return 0;
  const left = words(a).toLowerCase().split(/\s+/).filter(Boolean);
  const right = words(b).toLowerCase().split(/\s+/).filter(Boolean);
  if (left.length + right.length === 0) return 1;
  const bag = new Map<string, number>();
  for (const word of left) bag.set(word, (bag.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of right) {
    const n = bag.get(word) ?? 0;
    if (n > 0) {
      shared += 1;
      bag.set(word, n - 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

function blocks(from: readonly DocNode[], to: readonly DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  let gone: DocNode[] = [];
  let come: DocNode[] = [];
  /** What left and what came at one place: the ones that look alike are one block that changed. */
  const flush = () => {
    let at = 0;
    for (const next of come) {
      const twin = gone.findIndex((old, i) => i >= at && likeness(old, next) >= 0.4);
      if (twin === -1) {
        out.push(whole(next, "added"));
        continue;
      }
      for (; at < twin; at += 1) out.push(whole(gone[at]!, "removed"));
      out.push(changed(gone[twin]!, next));
      at = twin + 1;
    }
    for (; at < gone.length; at += 1) out.push(whole(gone[at]!, "removed"));
    gone = [];
    come = [];
  };
  for (const step of steps(from, to, same)) {
    if (step.kind === "removed") gone.push(step.item);
    else if (step.kind === "added") come.push(step.item);
    else {
      flush();
      out.push(step.to);
    }
  }
  flush();
  return out;
}

function changed(from: DocNode, to: DocNode): DocNode {
  if (!isTextBlock(from) || !isTextBlock(to))
    return { ...to, content: blocks(from.content ?? [], to.content ?? []) };
  const content = steps(split(from.content ?? []), split(to.content ?? []), same).map((step) =>
    step.kind === "same" ? step.to : marked(step.item, step.kind),
  );
  return { ...to, content: join(content) };
}

/** The text `to`, with what it added and removed since `from`. */
export function compare(from: DocNode, to: DocNode): DocNode {
  return { type: "doc", content: blocks(from.content ?? [], to.content ?? []) };
}

const quote = (text: string): string => {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return `“${line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line}”`;
};

/** One line that says what changed, for the history: `Added “On Saturdays, use rack 4.”`. */
export function summary(from: DocNode, to: DocNode): string {
  const added: string[] = [];
  const removed: string[] = [];
  const visit = (node: DocNode): void => {
    if (!isTextBlock(node)) {
      for (const child of node.content ?? []) visit(child);
      return;
    }
    added.push(changedText(node, "added", "removed"));
    removed.push(changedText(node, "removed", "added"));
  };
  visit(compare(from, to));
  const longest = (texts: string[]) => texts.reduce((a, b) => (b.length > a.length ? b : a), "");
  if (longest(added) !== "")
    return `${longest(removed) === "" ? "Added" : "Changed to"} ${quote(longest(added))}`;
  if (longest(removed) !== "") return `Removed ${quote(longest(removed))}`;
  return "Changed the layout";
}

/** What one change did to a block, from its first word to its last: `8:00 and 16:00`. */
function changedText(block: DocNode, change: Change, other: Change): string {
  const is = (n: DocNode, kind: Change) =>
    n.attrs?.["change"] === kind || n.marks?.some((m) => m.type === kind) === true;
  let text = "";
  let from = -1;
  let to = -1;
  for (const node of (block.content ?? []).filter((n) => !is(n, other))) {
    if (is(node, change) && from < 0) from = text.length;
    text += words(node);
    if (is(node, change)) to = text.length;
  }
  if (from < 0 || text.slice(from, to).trim() === "") return "";
  while (from > 0 && /\S{2}/.test(text.slice(from - 1, from + 1))) from -= 1;
  // Up to the end of the word, without the point after it.
  to += /^(?:[^\s\p{P}]|\p{P}(?=[^\s\p{P}]))*/u.exec(text.slice(to))![0].length;
  return text.slice(from, to).trim();
}
