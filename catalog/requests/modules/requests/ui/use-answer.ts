// Yes from a page: the request leaves at once, "Undo" stays a few seconds, then the answer goes.
import { navigate, useAction, withBase } from "@stackforge/sdk/pages";
import { useToast } from "@stackforge/ui/overlays";
import { useCallback } from "react";

import { hold, type Answer } from "../../../shared/ui/held.ts";
import type { decideRequest } from "../actions/decide-request.action.ts";
import type { finishTask } from "../actions/finish-task.action.ts";

const TIME_TO_UNDO = 6000;

export function useAnswer() {
  const { add, close } = useToast();
  const { run: decide } = useAction<typeof decideRequest>("requests.decide");
  const { run: finish } = useAction<typeof finishTask>("requests.finish");

  const answer = useCallback(
    (title: string, answers: readonly Answer[], run: (a: Answer) => Promise<unknown>) => {
      const held = hold(answers, run);
      const id: string = add({
        title,
        type: "success",
        timeout: TIME_TO_UNDO,
        onClose: held.send,
        actionProps: {
          children: "Undo",
          onClick: () => {
            held.undo();
            close(id);
            // Back on what was undone, where the reader had gone on to the next one.
            const [first] = answers;
            if (first && location.pathname === withBase("/"))
              navigate(`/?open=${first.id}`, { replace: true });
          },
        },
      });
    },
    [add, close],
  );

  return {
    approve: useCallback(
      (title: string, ids: readonly string[], comment = "") =>
        answer(
          title,
          ids.map((id) => ({
            id,
            action: "requests.decide",
            input: { id, approved: true, comment },
          })),
          ({ id }) => decide({ id, approved: true, comment }),
        ),
      [answer, decide],
    ),
    finish: useCallback(
      (title: string, id: string) =>
        answer(title, [{ id, action: "requests.finish", input: { id } }], () => finish({ id })),
      [answer, finish],
    ),
  };
}
