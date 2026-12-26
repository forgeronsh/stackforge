// The text of a page: the JSON of its editor (Tiptap), read here without an editor or a browser.
// The server, the history and the exports all go through these functions.

export interface Mark {
  type: string;
  attrs?: Record<string, unknown> | undefined;
}
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown> | undefined;
  content?: DocNode[] | undefined;
  marks?: Mark[] | undefined;
  text?: string | undefined;
}

const NODES = new Set(
  `doc paragraph text heading bulletList orderedList listItem taskList taskItem blockquote codeBlock
  horizontalRule hardBreak table tableRow tableHeader tableCell details detailsSummary
  detailsContent callout ref file`.split(/\s+/),
);
const MARKS = new Set("bold italic strike code link underline".split(" "));
const INLINE = new Set(["text", "ref", "hardBreak"]);

const MAX_DEPTH = 60;
const MAX_NODES = 60_000;

/** Calls `see` on every node, in the order they are read. */
function walk(doc: DocNode, see: (node: DocNode) => void): void {
  see(doc);
  for (const child of doc.content ?? []) walk(child, see);
}

/** Why this is not the text of a page; null when it is. */
export function problem(doc: DocNode): string | null {
  if (doc.type !== "doc") return "The text of a page starts with a `doc`.";
  let nodes = 0;
  const visit = (node: DocNode, depth: number): string | null => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return "This page is too big.";
    if (!NODES.has(node.type)) return `A page holds no \`${node.type}\`.`;
    for (const mark of node.marks ?? []) {
      if (!MARKS.has(mark.type)) return `A text holds no \`${mark.type}\`.`;
      if (mark.type === "link" && !safeLink(mark.attrs?.["href"]))
        return "A link goes to a web page, a mail address or a page of the app.";
    }
    for (const child of node.content ?? []) {
      const found = visit(child, depth + 1);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(doc, 0);
}

/** A web page, a mail address or a phone number, a place of the app: never a script. */
export function safeLink(href: unknown): boolean {
  return (
    typeof href === "string" &&
    href.length <= 2000 &&
    /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(href)
  );
}

/** The words of one node and what is in it, on one line. */
export function words(node: DocNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return " ";
  if (node.type === "ref") {
    const label = String(node.attrs?.["label"] ?? "");
    return node.attrs?.["kind"] === "person" ? `@${label}` : label;
  }
  if (node.type === "file") return String(node.attrs?.["name"] ?? "");
  const inside = (node.content ?? []).map(words);
  return inside.join(node.content?.every((n) => INLINE.has(n.type)) ? "" : " ");
}

/** Whether a node holds the words themselves, and no other block. */
export const isTextBlock = (node: DocNode): boolean =>
  !INLINE.has(node.type) &&
  (node.content === undefined || node.content.every((n) => INLINE.has(n.type))) &&
  !["horizontalRule", "file", "doc"].includes(node.type);

/** The plain text of a page, a line per block: what the search reads. */
export function plainText(doc: DocNode): string {
  const lines: string[] = [];
  const visit = (node: DocNode): void => {
    if (isTextBlock(node) || node.type === "file") {
      const line = words(node).trim();
      if (line !== "") lines.push(line);
    } else for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return lines.join("\n");
}

/** The people or pages a text names, once each. */
export function refs(doc: DocNode, kind: "person" | "page"): string[] {
  const found = new Set<string>();
  walk(doc, (node) => {
    if (node.type === "ref" && node.attrs?.["kind"] === kind) found.add(String(node.attrs["id"]));
  });
  return [...found];
}

/** One way to write a node, whatever the order of its fields and of its marks. */
const written = (value: unknown): string =>
  JSON.stringify(value, (key, v: unknown) => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v))
      return key === "marks" ? v.toSorted((a, b) => (written(a) < written(b) ? -1 : 1)) : v;
    const told = Object.entries(v).filter(
      ([, one]) => one !== null && (typeof one !== "object" || Object.keys(one).length > 0),
    );
    return Object.fromEntries(told.toSorted(([a], [b]) => (a < b ? -1 : 1)));
  });

/** Whether two texts say the same: an attribute that is not there and one that is null do. */
export const sameText = (a: DocNode, b: DocNode): boolean => written(a) === written(b);
