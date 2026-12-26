// What waits for the person: the count of the menu and the lines of the first screen.
import type { ResultOf } from "@stackforge/sdk/pages";
import { useEffect } from "react";

import type { listInbox } from "../../modules/inbox/index.ts";
import { useKept } from "./kept.ts";

export type WaitingLine = ResultOf<typeof listInbox>[number];

/** Read again when the person comes back to the window. */
export function useWaiting() {
  const inbox = useKept<typeof listInbox>("inbox.list", {}, { live: "pages" });
  const { refresh } = inbox;
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return inbox;
}
