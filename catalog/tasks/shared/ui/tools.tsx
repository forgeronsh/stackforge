// What every place that shows issues can do to them: change, archive, delete, file a new one.
// The screen answers at once, the server confirms after; whatever is done says so with an Undo.
import { useToast } from "@stackforge/ui/overlays";
import { useAction } from "@stackforge/sdk/pages";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";

import type { archiveIssue } from "../../modules/issues/actions/archive-issue.action.ts";
import type { bulkUpdateIssues } from "../../modules/issues/actions/bulk-update-issues.action.ts";
import type { trashIssue } from "../../modules/issues/actions/trash-issue.action.ts";
import type { updateIssue } from "../../modules/issues/actions/update-issue.action.ts";
import { CatalogContext } from "./catalog.ts";
import { overlay, type IssueLike, type Patch } from "./model.ts";
import { NewIssue } from "./new-issue.tsx";
import {
  busy,
  ToolsContext,
  type Draft,
  type IssueChange,
  type Tools,
  type Work,
} from "./use-tools.ts";

interface Said {
  title: string;
  until: number;
  undo?: () => void;
  label: string;
}

/** How long a toast stays: another page opened meanwhile shows it for the time left. */
const STAY = 6000;
let last: Said | null = null;

/** How long a change stays drawn after the server took it: the lists have read again by then. */
const SETTLE = 4000;

export function ToolsProvider(props: { children: ReactNode }) {
  const toasts = useToast();
  const catalog = useContext(CatalogContext);
  const update = useAction<typeof updateIssue>("issues.update").run;
  const bulk = useAction<typeof bulkUpdateIssues>("issues.bulkUpdate").run;
  const archive = useAction<typeof archiveIssue>("issues.archive").run;
  const trash = useAction<typeof trashIssue>("issues.trash").run;
  const [patches, setPatches] = useState<readonly Patch[]>([]);
  const [draft, setDraft] = useState<Partial<Draft> | null>(null);
  const counter = useRef(0);
  const here = useRef<Partial<Draft>>({});

  const show = (said: Said) => {
    const id = toasts.add({
      title: said.title,
      timeout: said.until - Date.now(),
      onClose: () => {
        if (last === said) last = null;
      },
      ...(said.undo
        ? {
            actionProps: {
              children: said.label,
              onClick: () => {
                toasts.close(id);
                said.undo?.();
              },
            },
          }
        : {}),
    });
  };
  const say: Tools["say"] = (title, undo, label = "Undo") => {
    last = { title, until: Date.now() + STAY, label, ...(undo ? { undo } : {}) };
    show(last);
  };
  useEffect(() => {
    if (last && last.until - Date.now() > 500) show(last);
  }, []);

  const fail: Tools["fail"] = (error) =>
    void toasts.add({
      type: "danger",
      title: "That did not work",
      description: error instanceof Error ? error.message : String(error),
    });

  /** Draws the change now, sends it, and takes the drawing back if the server refuses. */
  const during = async (
    ids: readonly string[],
    change: Patch["change"],
    work: Work,
  ): Promise<boolean> => {
    const token = ++counter.current;
    const drop = () => setPatches((all) => all.filter((p) => p.token !== token));
    setPatches((all) => [...all, { token, ids, change }]);
    try {
      await work();
      setTimeout(drop, SETTLE);
      return true;
    } catch (error) {
      drop();
      fail(error);
      return false;
    }
  };

  const leave: Tools["leave"] = (ids, work, said, undo) =>
    void during(ids, { hidden: true }, work).then((done) => {
      if (done) say(said, () => void during(ids, { hidden: false }, undo));
    });

  const statusOf = (id: string | undefined) => catalog.statuses.find((s) => s.id === id);
  const send = (id: string, change: IssueChange) => {
    const family = statusOf(change.statusId)?.family;
    return during([id], { ...change, ...(family ? { family } : {}) }, () =>
      update({ issue: id, ...change }),
    );
  };
  /** The fields of an issue as they were, to put them back. */
  const before = (issue: IssueLike, fields: readonly string[]) =>
    Object.fromEntries(
      fields.map((f) => [f, (issue as unknown as Record<string, unknown>)[f]]),
    ) as IssueChange;

  const plural = (issues: readonly IssueLike[]) =>
    issues.length === 1 ? issues[0]!.key : `${issues.length} issues`;

  const tools: Tools = {
    shown: (issues) => overlay(issues, patches),
    set: (issue, change) => {
      const was = before(issue, Object.keys(change));
      void send(issue.id, change).then((done) => {
        const status = statusOf(change.statusId);
        if (done && status && status.id !== issue.statusId)
          say(`${issue.key} moved to ${status.name}`, () => void send(issue.id, was));
      });
    },
    setMany: (issues, change, done) => {
      const ids = issues.map((i) => i.id);
      const { family, ...rest } = change;
      const fields = [...Object.keys(rest), ...(family ? ["statusId"] : [])];
      const drawn = { ...rest, ...(family ? { family } : {}) };
      void during(ids, drawn, () => bulk({ issues: ids, ...change })).then((ok) => {
        if (ok)
          say(`${plural(issues)} ${done}`, () => {
            for (const issue of issues) void send(issue.id, before(issue, fields));
          });
      });
    },
    archive: (issues) => {
      const each = (unarchive: boolean) => () =>
        Promise.all(issues.map((i) => archive({ issue: i.id, unarchive })));
      leave(
        issues.map((i) => i.id),
        each(false),
        `${plural(issues)} archived`,
        each(true),
      );
    },
    trash: (issue) => {
      const send = (restore: boolean) => () => trash({ issue: issue.id, restore });
      leave([issue.id], send(false), `${issue.key} deleted`, send(true));
    },
    leave,
    say,
    fail,
    from: (start) => {
      here.current = start;
    },
    create: (start = {}) => setDraft({ ...here.current, ...start }),
  };

  const latest = useRef(tools);
  latest.current = tools;
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "c" || busy(event)) return;
      event.preventDefault();
      latest.current.create();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  return (
    <ToolsContext value={tools}>
      {props.children}
      {draft ? <NewIssue start={draft} onClose={() => setDraft(null)} /> : null}
    </ToolsContext>
  );
}
