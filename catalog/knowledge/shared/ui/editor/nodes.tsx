// The blocks and marks of a page that the editor does not know by itself: a name of a person or
// of a page, a note, a file.
import {
  Alert02Icon,
  BulbIcon,
  Doc01Icon,
  Download01Icon,
  File01Icon,
  Image01Icon,
} from "@forgeron/icons";
import { action, navigate, query, uploadFile } from "@stackforge/sdk/pages";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { Node } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useEffect, useState } from "react";

import type { addFile, getFile } from "../../../modules/pages/index.ts";
import { useNames } from "../names.tsx";
import { pathOf, useWiki } from "../wiki.tsx";

const attribute = (name: string, fallback: unknown = null) => ({
  default: fallback,
  parseHTML: (element: HTMLElement) => element.getAttribute(name) ?? fallback,
});

/** The name of a person or a page: it follows them when they change it. */
export const Ref = Node.create({
  name: "ref",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({
    kind: attribute("data-ref", "page"),
    id: attribute("data-id", ""),
    label: attribute("data-label", ""),
  }),
  parseHTML: () => [{ tag: "span[data-ref]" }],
  renderHTML: ({ node }) => [
    "span",
    { "data-ref": node.attrs.kind, "data-id": node.attrs.id, "data-label": node.attrs.label },
    `${node.attrs.kind === "person" ? "@" : ""}${node.attrs.label}`,
  ],
  renderText: ({ node }) => `${node.attrs.kind === "person" ? "@" : ""}${node.attrs.label}`,
  addNodeView: () => ReactNodeViewRenderer(RefView, { as: "span" }),
});

function RefView({ node }: NodeViewProps) {
  const { kind, id, label, change } = node.attrs as Record<string, string | undefined>;
  const names = useNames();
  const wiki = useWiki();
  if (kind === "person") {
    const known = names.find(id!)?.name;
    return (
      <NodeViewWrapper as="span" className="k-person" data-change={change}>
        @{known ?? label}
      </NodeViewWrapper>
    );
  }
  const open = () => navigate(pathOf(id!));
  return (
    <NodeViewWrapper
      as="span"
      className="k-ref"
      role="link"
      tabIndex={0}
      data-change={change}
      onClick={open}
      onKeyDown={(event: { key: string }) => event.key === "Enter" && open()}
    >
      <Icon icon={Doc01Icon} size={12} variant="mono" />
      <span>{wiki.page(id!)?.title || label || "Untitled"}</span>
    </NodeViewWrapper>
  );
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ tone: attribute("data-callout", "info") }),
  parseHTML: () => [{ tag: "div[data-callout]" }],
  renderHTML: ({ node }) => ["div", { "data-callout": node.attrs.tone }, 0],
  addNodeView: () => ReactNodeViewRenderer(CalloutView),
});

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const warns = node.attrs.tone === "warn";
  return (
    <NodeViewWrapper className="k-callout" data-tone={node.attrs.tone}>
      <button
        type="button"
        contentEditable={false}
        disabled={!editor.isEditable}
        aria-label="Change the tone of the note"
        onClick={() => updateAttributes({ tone: warns ? "info" : "warn" })}
      >
        <Icon icon={warns ? Alert02Icon : BulbIcon} size={12} variant="mono" />
      </button>
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

/** A file of the page: its picture, or its name and a way to download it. */
export const FileBlock = Node.create<{ page: string | null }>({
  name: "file",
  group: "block",
  atom: true,
  draggable: true,
  addOptions: () => ({ page: null }),
  addAttributes: () => ({
    key: attribute("data-key"),
    name: attribute("data-file", ""),
    size: attribute("data-size", 0),
    type: attribute("data-type", ""),
  }),
  parseHTML: () => [{ tag: "div[data-file]" }],
  renderHTML: ({ node: { attrs } }) => [
    "div",
    {
      "data-key": attrs.key,
      "data-file": attrs.name,
      "data-size": attrs.size,
      "data-type": attrs.type,
    },
  ],
  addNodeView: () => ReactNodeViewRenderer(FileView),
});

const MAX_FILE = 20_000_000;
const sizeOf = (bytes: number): string =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The files dropped or pasted, until their block takes them. */
export const waiting = new Map<string, File>();

function FileView({ node, updateAttributes, deleteNode, extension, editor }: NodeViewProps) {
  const { key, name, size, type } = node.attrs as {
    key: string | null;
    name: string;
    size: number;
    type: string;
  };
  const wiki = useWiki();
  const picture = type.startsWith("image/");
  const [url, setUrl] = useState<string>();
  const [sent, setSent] = useState<number>();
  const page = (extension.options as { page: string | null }).page;

  const send = async (file: File) => {
    if (page === null) return;
    if (file.size > MAX_FILE) {
      if (name) updateAttributes({ name: "" });
      return wiki.say("A file of a page weighs 20 MB at most.");
    }
    setSent(0);
    if (name !== file.name) updateAttributes({ name: file.name });
    const kind = file.type || "application/octet-stream";
    const made = await wiki.attempt(async () => {
      const { key: at, upload } = await action<typeof addFile>("pages.addFile", {
        ...{ page, name: file.name, size: file.size, type: kind },
      });
      await uploadFile(upload as Parameters<typeof uploadFile>[0], file, {
        onProgress: (progress) => setSent(progress.sent / progress.total),
      });
      return at;
    });
    setSent(undefined);
    // Without its name, the block asks for a file again, on every screen.
    updateAttributes(
      made === undefined
        ? { name: "" }
        : { key: made, name: file.name, size: file.size, type: kind },
    );
  };

  useEffect(() => {
    if (!key || !picture) return;
    let gone = false;
    query<typeof getFile>("pages.file", { key }).then(
      (found) => gone || setUrl(found.url),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [key, picture]);

  useEffect(() => {
    const file = key === null ? waiting.get(name) : undefined;
    if (!file) return;
    waiting.delete(name);
    void send(file);
  }, []);

  if (key && picture)
    return (
      <NodeViewWrapper className="k-img" data-drag-handle data-change={node.attrs.change}>
        {url ? <img src={url} alt={name} /> : null}
      </NodeViewWrapper>
    );
  if (key)
    return (
      <NodeViewWrapper className="k-card" data-drag-handle data-change={node.attrs.change}>
        <Icon icon={File01Icon} size={12} variant="mono" />
        <b>{name}</b>
        <span className="k-card-s">{sizeOf(size)}</span>
        <IconButton
          icon={Download01Icon}
          label={`Download ${name}`}
          size="sm"
          onClick={() =>
            void wiki.attempt(async () => {
              const found = await query<typeof getFile>("pages.file", { key, save: true });
              window.location.assign(found.url);
            })
          }
        />
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper className="k-card k-card-pick">
      {sent === undefined ? (
        <label className="k-up">
          <Icon icon={Image01Icon} size={12} variant="mono" />
          {name ? `${name} is on its way` : "Choose a picture or a file"}
          <input
            type="file"
            disabled={!editor.isEditable}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void send(file);
            }}
            onKeyDown={(event) => event.key === "Backspace" && deleteNode()}
          />
        </label>
      ) : (
        <span className="k-card-s">Sending, {Math.round(sent * 100)}%</span>
      )}
    </NodeViewWrapper>
  );
}
