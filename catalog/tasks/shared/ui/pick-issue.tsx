// A window to choose another issue, by the words of its title or its number: to link two issues,
// or to say that one is the same as the other.
import { Dialog } from "@stackforge/ui/dialog";
import { StatusGlyph } from "@stackforge/ui/glyphs";
import { useContext, useState } from "react";

import type { getIssue } from "../../modules/issues/queries/get-issue.query.ts";
import type { listIssues } from "../../modules/issues/queries/list-issues.query.ts";
import { CatalogContext } from "./catalog.ts";
import { glyphOf, type IssueLike } from "./model.ts";
import { useRead } from "./read.ts";

const KEY = /^[a-z][a-z0-9]*-\d+$/i;

interface Choice {
  title: string;
  /** The issue that is asking: never offered. */
  self: string;
  onPick: (issue: IssueLike) => void;
  onClose: () => void;
}

function Found(props: { issues: readonly IssueLike[]; none: string } & Choice) {
  const catalog = useContext(CatalogContext);
  const issues = props.issues.filter((i) => i.id !== props.self);
  if (issues.length === 0) return <p className="fg-faint">{props.none}</p>;
  return issues.map((issue) => (
    <button
      key={issue.id}
      type="button"
      className="fg-ap-row tk-found"
      onClick={() => {
        props.onClose();
        props.onPick(issue);
      }}
    >
      <StatusGlyph
        status={glyphOf(issue.family, catalog.statuses.find((s) => s.id === issue.statusId)?.name)}
        size={12}
      />
      <span className="fg-ap-id">{issue.key}</span>
      <span className="fg-ap-t">{issue.title}</span>
    </button>
  ));
}

function ByKey(props: { issueKey: string } & Choice) {
  const found = useRead<typeof getIssue>("issues.get", { issue: props.issueKey });
  if (found.loading) return null;
  return (
    <Found
      {...props}
      issues={found.data ? [found.data.issue] : []}
      none={`There is no issue ${props.issueKey}.`}
    />
  );
}

function ByWords(props: { words: string } & Choice) {
  const found = useRead<typeof listIssues>("issues.list", {
    ...(props.words ? { search: props.words } : {}),
    families: ["backlog", "unstarted", "started", "completed"],
    orderBy: "updated",
    limit: 9,
  });
  if (!found.data) return null;
  return <Found {...props} issues={found.data} none="No issue has these words." />;
}

export function PickIssue(props: Choice) {
  const [text, setText] = useState("");
  const words = text.trim();
  const key = KEY.test(words) ? words.toUpperCase() : null;
  return (
    <Dialog title={props.title} className="tk-new" onClose={props.onClose}>
      <input
        data-autofocus
        className="tk-new-t"
        aria-label="Search issues"
        placeholder="A few words, or a number like OPS-12"
        maxLength={100}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          event.currentTarget.parentElement?.querySelector<HTMLElement>(".tk-found")?.click();
        }}
      />
      <div className="tk-founds">
        {key ? <ByKey key={key} issueKey={key} {...props} /> : <ByWords words={words} {...props} />}
      </div>
    </Dialog>
  );
}
