import * as Y from "yjs";

/*
 * Between the document of an editor (ProseMirror, so Tiptap) and what Yjs keeps of it, without
 * the schema of the editor: the same shapes as `@tiptap/y-tiptap`, which the editor uses.
 */

/** A node of the editor, as `editor.getJSON()` gives it. */
export interface RichText {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichText[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

/** Where Tiptap keeps the text in a Y.Doc, when it is told nothing. */
export const FIELD = "default";
/** Two marks of one type on the same words (comments) are told apart by a hash after the name. */
const HASHED = /(.*)(--[a-zA-Z0-9+/=]{8})$/;
/** An editor nests a few levels; what comes from outside may not. */
const DEEPEST = 100;

type Child = Y.XmlElement | Y.XmlText;

function textOf(node: Y.XmlText): RichText[] {
  const delta = node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[];
  return delta
    .filter((part) => typeof part.insert === "string")
    .map(({ insert, attributes = {} }) => {
      const marks = Object.entries(attributes).map(([name, attrs]) => {
        const type = HASHED.exec(name)?.[1] ?? name;
        const given = attrs !== null && typeof attrs === "object" ? Object.entries(attrs) : [];
        return { type, ...(given.length === 0 ? {} : { attrs: Object.fromEntries(given) }) };
      });
      return { type: "text", text: insert as string, ...(marks.length === 0 ? {} : { marks }) };
    });
}

function nodesOf(parent: Y.XmlFragment, depth = 0): RichText[] {
  if (depth > DEEPEST) return [];
  return parent.toArray().flatMap((child) => {
    if (child instanceof Y.XmlText) return textOf(child);
    if (!(child instanceof Y.XmlElement)) return [];
    const attrs = child.getAttributes() as Record<string, unknown>;
    const content = nodesOf(child, depth + 1);
    return [
      {
        type: child.nodeName,
        ...(Object.keys(attrs).length === 0 ? {} : { attrs }),
        ...(content.length === 0 ? {} : { content }),
      },
    ];
  });
}

/** The document an editor would show. */
export const richTextOf = (doc: Y.Doc): RichText => ({
  type: "doc",
  content: nodesOf(doc.getXmlFragment(FIELD)),
});

/** The words of a node: a line for each block that has some. */
export function wordsOf(node: RichText): string {
  const lines: string[] = [];
  let line = "";
  const end = () => {
    if (line.trim() !== "") lines.push(line.trim());
    line = "";
  };
  const read = ({ text, type, content = [] }: RichText) => {
    if (text !== undefined) line += text;
    else if (type === "hardBreak") line += "\n";
    else {
      // A node among words (a mention) does not cut the line.
      const block = !content.some((child) => child.text !== undefined);
      if (block && content.length > 0) end();
      for (const child of content) read(child);
      if (content.length > 0) end();
    }
  };
  read(node);
  end();
  return lines.join("\n");
}

const hashOf = (value: unknown): string => {
  let hash = 5381;
  for (const char of JSON.stringify(value)) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return hash.toString(36).padStart(8, "0").slice(-8);
};

function typeOf(node: RichText | RichText[], depth: number): Child {
  if (depth > DEEPEST) throw new TypeError("This text has too many levels.");
  if (Array.isArray(node)) {
    const text = new Y.XmlText();
    text.applyDelta(
      node.map(({ text: insert, marks = [] }) => ({
        insert,
        attributes: Object.fromEntries(
          marks.map((mark) => [
            marks.some((other) => other !== mark && other.type === mark.type)
              ? `${mark.type}--${hashOf(mark)}`
              : mark.type,
            mark.attrs ?? {},
          ]),
        ),
      })),
    );
    return text;
  }
  const element = new Y.XmlElement(node.type);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    if (value !== null && value !== undefined) element.setAttribute(name, value as string);
  element.insert(0, typesOf(node.content ?? [], depth + 1));
  return element;
}

/** Words that follow each other are one text for Yjs, whatever their marks. */
function typesOf(nodes: readonly RichText[], depth: number): Child[] {
  const groups: (RichText | RichText[])[] = [];
  for (const node of nodes) {
    if (node.type !== "text") groups.push(node);
    else if ((node.text ?? "") !== "") {
      const last = groups.at(-1);
      if (Array.isArray(last)) last.push(node);
      else groups.push([node]);
    }
  }
  return groups.map((group) => typeOf(group, depth));
}

/** One way to write a node, whatever the order of its fields: two that say the same are equal. */
const written = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, inner]) => inner !== null && !(Array.isArray(inner) && inner.length === 0))
            .filter(
              ([, inner]) => typeof inner !== "object" || Object.keys(inner as object).length > 0,
            )
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );

/** Makes `doc` say `content`, leaving alone the first and the last blocks that already do. */
export function writeRichText(doc: Y.Doc, content: RichText): void {
  const root = doc.getXmlFragment(FIELD);
  const wanted = content.type === "doc" ? (content.content ?? []) : [content];
  // Block by block, as Yjs has them: a text at the root is one child, whatever its marks.
  const there = root.toArray().map((child) => {
    const alone = child instanceof Y.XmlText ? textOf(child) : elementOf(child as Y.XmlElement);
    return written(alone);
  });
  const next = wanted.map(written);
  let start = 0;
  while (start < there.length && start < next.length && there[start] === next[start]) start += 1;
  let end = 0;
  while (
    end < there.length - start &&
    end < next.length - start &&
    there[there.length - 1 - end] === next[next.length - 1 - end]
  )
    end += 1;
  doc.transact(() => {
    root.delete(start, there.length - start - end);
    root.insert(start, typesOf(wanted.slice(start, next.length - end), 0));
  });
}

function elementOf(element: Y.XmlElement): RichText {
  const attrs = element.getAttributes() as Record<string, unknown>;
  return { type: element.nodeName, attrs, content: nodesOf(element, 1) };
}
