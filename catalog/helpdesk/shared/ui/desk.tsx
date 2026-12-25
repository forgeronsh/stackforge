// What every page of Helpdesk knows: the inboxes, the labels, who looks. And how it changes a
// ticket: at once, said in a toast that takes it back.
import type { BadgeTone } from "@stackforge/ui/badge";
import { useToast } from "@stackforge/ui/overlays";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import type { getDesk } from "../../modules/desk/index.ts";
import type { undoChange } from "../../modules/tickets/index.ts";
import { inboxPlaces } from "./places.ts";
import { useRead } from "./read.ts";

type Known = ResultOf<typeof getDesk>;
type Label = Known["labels"][number];

/** The colours of the labels: the mark of a picker, the tone of a badge. */
export const COLORS: Record<Label["color"], { css: string; tone: BadgeTone }> = {
  gray: { css: "var(--ink-3)", tone: "neutral" },
  blue: { css: "var(--info)", tone: "info" },
  green: { css: "var(--ok)", tone: "success" },
  amber: { css: "var(--amber)", tone: "warning" },
  orange: { css: "var(--brand)", tone: "strong" },
  red: { css: "var(--bad)", tone: "danger" },
  violet: { css: "var(--vio)", tone: "violet" },
};

export type DeskDialog = "new" | "keys" | null;

export interface Desk {
  /** False until the first answer. */
  ready: boolean;
  error: Error | undefined;
  inboxes: Array<Known["inboxes"][number] & { place: string }>;
  labels: Label[];
  times: Known["times"] | undefined;
  admin: boolean;
  me: string;
  /** Runs a change and says so, with Undo; `undone` runs once it is taken back. */
  act: (
    run: () => Promise<{ change: string }>,
    said: string,
    undone?: () => void,
  ) => Promise<boolean>;
  /** Runs something and says what went wrong; `undo` puts an Undo in the toast. */
  attempt: <T>(
    run: () => Promise<T>,
    said?: string,
    undo?: () => Promise<unknown>,
  ) => Promise<T | undefined>;
  dialog: DeskDialog;
  show: (dialog: DeskDialog) => void;
}

const DeskContext = createContext<Desk | null>(null);

export function DeskProvider({ children }: { children: ReactNode }) {
  const { data, error } = useRead<typeof getDesk>("desk.get", {});
  const { run: undo } = useAction<typeof undoChange>("tickets.undo");
  const { add, close } = useToast();
  const [dialog, show] = useState<DeskDialog>(null);

  const attempt = useCallback<Desk["attempt"]>(
    async (run, said, back) => {
      const failed = (caught: unknown) =>
        add({ title: caught instanceof Error ? caught.message : "It did not work", type: "error" });
      try {
        const result = await run();
        if (!said) return result;
        const id = add({
          title: said,
          type: "success",
          ...(back
            ? {
                actionProps: {
                  children: "Undo",
                  onClick: () => {
                    close(id);
                    back().catch(failed);
                  },
                },
              }
            : {}),
        });
        return result;
      } catch (caught) {
        failed(caught);
        return undefined;
      }
    },
    [add, close],
  );

  const act = useCallback<Desk["act"]>(
    async (run, said, undone) => {
      let change = "";
      const done = await attempt(
        async () => {
          change = (await run()).change;
          return true;
        },
        said,
        async () => {
          await undo({ change });
          undone?.();
        },
      );
      return done === true;
    },
    [attempt, undo],
  );

  const value = useMemo<Desk>(
    () => ({
      ready: data !== undefined,
      error,
      inboxes: inboxPlaces(data?.inboxes ?? []),
      labels: data?.labels ?? [],
      times: data?.times,
      admin: data?.admin ?? false,
      me: data?.me ?? "",
      act,
      attempt,
      dialog,
      show,
    }),
    [data, error, act, attempt, dialog],
  );
  return <DeskContext value={value}>{children}</DeskContext>;
}

export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("useDesk outside DeskProvider");
  return desk;
}
