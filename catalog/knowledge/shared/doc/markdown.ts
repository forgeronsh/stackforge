// Markdown to the text of a page and back: what Claude writes and reads, what an export holds.
import { marked, type Token, type Tokens } from "marked";

import { safeLink, words, type DocNode, type Mark } from "./doc.ts";

const text = (value: string, marks: readonly Mark[]): DocNode[] =>
  value === ""
    ? []
    : [{ type: "text", text: value, ...(marks.length ? { marks: [...marks] } : {}) }];

const unescape = (value: string): string =>
  value.replaceAll(
    /&(amp|lt|gt|quot|#39);/g,
    (_all, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name] ?? "",
  );

/** Neighbours with the same marks are one text: an escaped sign comes alone from the reader. */
function inline(tokens: readonly Token[] | undefined, marks: readonly Mark[] = []): DocNode[] {
  const out: DocNode[] = [];
  for (const node of pieces(tokens, marks)) {
    const last = out.at(-1);
    if (
      last?.type === "text" &&
      node.type === "text" &&
      JSON.stringify(last.marks) === JSON.stringify(node.marks)
    )
      out[out.length - 1] = { ...last, text: `${last.text ?? ""}${node.text ?? ""}` };
    else out.push(node);
  }
  return out;
}

function pieces(tokens: readonly Token[] | undefined, marks: readonly Mark[]): DocNode[] {
  return (tokens ?? []).flatMap((token): DocNode[] => {
    const inside = (mark: Mark) => inline((token as Tokens.Strong).tokens, [...marks, mark]);
    switch (token.type) {
      case "strong":
        return inside({ type: "bold" });
      case "em":
        return inside({ type: "italic" });
      case "del":
        return inside({ type: "strike" });
      case "codespan":
        return text(unescape((token as Tokens.Codespan).text), [{ type: "code" }]);
      case "br":
        return [{ type: "hardBreak" }];
      case "link":
        return link(token as Tokens.Link, marks);
      case "image":
        return text((token as Tokens.Image).text, marks);
      case "html":
        return [];
      default: {
        const { tokens: deeper, text: value } = token as Tokens.Text;
        return deeper ? inline(deeper, marks) : text(unescape(value ?? ""), marks);
      }
    }
  });
}

/** `[Ada](person:p_ada)` and `[Returns](page:pg_1)` name a person and a page. */
function link(token: Tokens.Link, marks: readonly Mark[]): DocNode[] {
  const ref = /^(person|page):([\w-]+)$/.exec(token.href);
  if (ref) {
    const label = token.text.replace(/^@/, "");
    return [{ type: "ref", attrs: { kind: ref[1], id: ref[2], label } }];
  }
  if (!safeLink(token.href)) return inline(token.tokens, marks);
  return inline(token.tokens, [...marks, { type: "link", attrs: { href: token.href } }]);
}

const paragraph = (content: DocNode[]): DocNode =>
  content.length ? { type: "paragraph", content } : { type: "paragraph" };

function list(token: Tokens.List): DocNode {
  const tasks = token.items.length > 0 && token.items.every((item) => item.task);
  const content = token.items.map((item): DocNode => {
    const inside = blocks(item.tokens.filter((t) => t.type !== "checkbox"));
    const body = inside[0]?.type === "paragraph" ? inside : [paragraph([]), ...inside];
    return tasks
      ? { type: "taskItem", attrs: { checked: item.checked === true }, content: body }
      : { type: "listItem", content: body };
  });
  if (tasks) return { type: "taskList", content };
  if (!token.ordered) return { type: "bulletList", content };
  return { type: "orderedList", attrs: { start: Number(token.start) || 1 }, content };
}

function table(token: Tokens.Table): DocNode {
  const row = (cells: Tokens.TableCell[], type: string): DocNode => ({
    type: "tableRow",
    content: cells.map((cell) => ({ type, content: [paragraph(inline(cell.tokens))] })),
  });
  return {
    type: "table",
    content: [
      row(token.header, "tableHeader"),
      ...token.rows.map((cells) => row(cells, "tableCell")),
    ],
  };
}

function blocks(tokens: readonly Token[]): DocNode[] {
  return tokens.flatMap((token): DocNode[] => {
    switch (token.type) {
      case "space":
      case "html":
      case "def":
        return [];
      case "heading": {
        const { depth, tokens: title } = token as Tokens.Heading;
        // The page has its own title: the ones in the text are of two sizes.
        return [{ type: "heading", attrs: { level: depth <= 2 ? 2 : 3 }, content: inline(title) }];
      }
      case "hr":
        return [{ type: "horizontalRule" }];
      case "code": {
        const { lang, text: code } = token as Tokens.Code;
        return [{ type: "codeBlock", attrs: { language: lang || null }, content: text(code, []) }];
      }
      case "blockquote": {
        const inside = blocks((token as Tokens.Blockquote).tokens);
        return [{ type: "blockquote", content: inside.length ? inside : [paragraph([])] }];
      }
      case "list":
        return [list(token as Tokens.List)];
      case "table":
        return [table(token as Tokens.Table)];
      default:
        return [paragraph(inline((token as Tokens.Paragraph).tokens ?? [token]))];
    }
  });
}

export function fromMarkdown(source: string): DocNode {
  const content = blocks(marked.lexer(source, { gfm: true }));
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

const WRAP: Record<string, string> = { bold: "**", italic: "*", strike: "~~", code: "`" };

function inlineText(nodes: readonly DocNode[] | undefined): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type === "ref") {
        const { kind, id, label } = node.attrs ?? {};
        return `[${String(label ?? "")}](${String(kind)}:${String(id)})`;
      }
      const marks = node.marks ?? [];
      const code = marks.some((m) => m.type === "code");
      const raw = node.text ?? "";
      // Spaces stay outside of the marks: `** a**` is not bold.
      const [, before = "", core = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw) ?? [];
      let out = code ? core : core.replaceAll(/([\\`*_[\]~<])/g, "\\$1");
      if (out === "") return raw;
      for (const { type } of marks) if (WRAP[type]) out = `${WRAP[type]}${out}${WRAP[type]}`;
      const href = marks.find((m) => m.type === "link")?.attrs?.["href"];
      return `${before}${href === undefined ? out : `[${out}](${String(href)})`}${after}`;
    })
    .join("");
}

const indent = (value: string, by: string): string => value.replaceAll(/\n(?=[^\n])/g, `\n${by}`);

const cell = (node: DocNode): string =>
  (node.content ?? [])
    .map((block) => (block.content ? inlineText(block.content) : words(block)))
    .join(" ")
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ");

function block(node: DocNode): string {
  const inside = () => (node.content ?? []).map(block).join("\n\n");
  const items = (mark: (item: DocNode, i: number) => string) =>
    (node.content ?? [])
      .map((item, i) => {
        const lead = mark(item, i);
        const [first = "", ...rest] = (item.content ?? []).map(block);
        return indent(
          [lead + first, ...rest].join("\n"),
          "  ".padEnd(lead.startsWith("-") ? 2 : 3),
        );
      })
      .join("\n");
  switch (node.type) {
    case "heading":
      return `${"#".repeat(Number(node.attrs?.["level"] ?? 2))} ${inlineText(node.content)}`;
    case "bulletList":
      return items(() => "- ");
    case "orderedList":
      return items((_item, i) => `${Number(node.attrs?.["start"] ?? 1) + i}. `);
    case "taskList":
      return items((item) => `- [${item.attrs?.["checked"] === true ? "x" : " "}] `);
    case "blockquote":
    case "callout":
      return `> ${inside().replaceAll("\n", "\n> ")}`;
    case "codeBlock":
      return `\`\`\`${String(node.attrs?.["language"] ?? "")}\n${words(node)}\n\`\`\``;
    case "horizontalRule":
      return "---";
    case "table": {
      const [head, ...rows] = (node.content ?? []).map((row) => (row.content ?? []).map(cell));
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      return [line(head ?? []), line((head ?? []).map(() => "---")), ...rows.map(line)].join("\n");
    }
    case "details":
    case "detailsContent":
      return inside();
    case "detailsSummary":
      return `**${words(node)}**`;
    case "file":
      return String(node.attrs?.["name"] ?? "");
    default:
      // A line that starts like a title, a list or a quote stays a line.
      return inlineText(node.content)
        .replace(/^(\s*)([#>+-])/, "$1\\$2")
        .replace(/^(\s*\d+)([.)])/, "$1\\$2");
  }
}

export const toMarkdown = (doc: DocNode): string =>
  `${(doc.content ?? []).map(block).join("\n\n").trim()}\n`;
