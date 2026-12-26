// What a page asks of the tools: their shape, the context that holds them, the keys they share.
import type { ResultOf } from "@stackforge/sdk/pages";
import { createContext, useContext } from "react";

import type { updateIssue } from "../../modules/issues/actions/update-issue.action.ts";
import type { IssueLike } from "./model.ts";

/** What the window starts from. `statusName` finds the status of that name in the team. */
/** What the properties need of an issue: one that exists, or the one being written. */
export interface Fielded {
  teamId: string;
  statusId: string;
  family: string;
  priority: number;
  assigneeId: string | null;
  dueDate: string | null;
  labelIds: readonly string[];
  projectId: string | null;
  milestoneId: string | null;
  cycleId: string | null;
  estimate: number | null;
}

export interface Draft extends Omit<Fielded, "statusId" | "family"> {
  statusName: string;
  title: string;
  description: string;
}

export type Item = ResultOf<typeof updateIssue>;

export type IssueChange = Partial<
  Pick<
    Item,
    | "title"
    | "description"
    | "statusId"
    | "priority"
    | "assigneeId"
    | "labelIds"
    | "dueDate"
    | "projectId"
    | "milestoneId"
    | "cycleId"
    | "estimate"
  >
>;

/** A change the selection takes at once: the status by its family, as teams name theirs. */
export interface BulkChange {
  family?: "backlog" | "unstarted" | "started" | "completed" | "canceled";
  priority?: number;
  assigneeId?: string | null;
  dueDate?: string | null;
}

export type Work = () => Promise<unknown>;

export interface Tools {
  /** The issues as the person left them, before the server has answered. */
  shown<T extends { id: string }>(items: readonly T[]): T[];
  set(issue: IssueLike, change: IssueChange): void;
  setMany(issues: readonly IssueLike[], change: BulkChange, done: string): void;
  archive(issues: readonly IssueLike[]): void;
  trash(issue: IssueLike): void;
  /** Takes lines off the list they leave (triage, inbox) while `work` runs, then says so. */
  leave(ids: readonly string[], work: Work, said: string, undo: Work): void;
  say(title: string, undo?: () => void, label?: string): void;
  fail(error: unknown): void;
  /** What a new issue takes from the page on screen: its team, its project. */
  from(start: Partial<Draft>): void;
  /** Opens the window that files an issue, filled in from where the person is. */
  create(start?: Partial<Draft>): void;
}

export const ToolsContext = createContext<Tools | null>(null);

export function useTools(): Tools {
  const tools = useContext(ToolsContext);
  if (!tools) throw new Error("useTools goes under the Shell.");
  return tools;
}

/** True when a key belongs to a text, a menu or a window, not to the page. */
export function busy(event: KeyboardEvent): boolean {
  const at = event.target as HTMLElement;
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    at.isContentEditable ||
    at.closest(
      "input:not([type=checkbox]), textarea, select, [role=dialog]:not(.fg-toast), [role=listbox], [role=menu]",
    ) !== null ||
    document.querySelector('[role="dialog"][aria-modal="true"]') !== null
  );
}
