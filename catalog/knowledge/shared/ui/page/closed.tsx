// A page the person cannot open, and the way to ask for it.
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import type { askAccess } from "../../../modules/inbox/index.ts";
import { Nothing } from "../bits.tsx";
import { Shell } from "../shell.tsx";
import { useWiki } from "../wiki.tsx";

/** The same words whether the page is closed to the person or does not exist. */
export function Closed({ id }: { id: string }) {
  const wiki = useWiki();
  const ask = useAction<typeof askAccess>("inbox.askAccess");
  const [asked, setAsked] = useState(false);
  const run = async () => {
    const done = await wiki.attempt(async () => {
      await ask.run({ page: id });
      return true;
    });
    if (done) setAsked(true);
  };
  return (
    <Shell title={<b>Page</b>}>
      <Nothing
        scene="lost"
        title="You cannot open this page"
        text={
          asked
            ? "Asked. If the page exists, its owner hears of it in their Inbox."
            : "It is closed to you, or it is gone."
        }
        action={
          asked ? null : (
            <Button variant="primary" disabled={ask.pending} onClick={() => void run()}>
              Ask for access
            </Button>
          )
        }
      />
    </Shell>
  );
}
