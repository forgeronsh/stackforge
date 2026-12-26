// What the person answers to a line of the Inbox, always in sight under it.
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";

import { CommentBox } from "../../../../shared/ui/comment-box.tsx";
import { shortDay } from "../../../../shared/ui/dates.ts";
import { useNames } from "../../../../shared/ui/names.tsx";
import { pathOf, titleOf, useWiki } from "../../../../shared/ui/wiki.tsx";
import type { addComment } from "../../../comments/index.ts";
import type { publishPage, sharePage, unpublishPage, verifyPage } from "../../../pages/index.ts";
import type { markRead } from "../../../readings/index.ts";
import type { settleNotices } from "../../actions/settle-notices.action.ts";
import type { Line } from "./line.ts";

export function Acts({ line }: { line: Line }) {
  const wiki = useWiki();
  const names = useNames();
  const read = useAction<typeof markRead>("readings.markRead");
  const publish = useAction<typeof publishPage>("pages.publish");
  const unpublish = useAction<typeof unpublishPage>("pages.unpublish");
  const verify = useAction<typeof verifyPage>("pages.verify");
  const share = useAction<typeof sharePage>("pages.share");
  const answer = useAction<typeof addComment>("comments.add");
  const settle = useAction<typeof settleNotices>("inbox.done");
  const page = line.page.id;
  const who = names.first(line.actorId);
  const put = (on: boolean) => settle.run({ notices: [line.id], on });
  const done = (
    <Button
      disabled={settle.pending}
      onClick={() =>
        void wiki.attempt(
          () => put(true),
          "Done",
          () => put(false),
        )
      }
    >
      Done
    </Button>
  );

  if (line.kind === "read")
    return (
      <div className="k-act">
        <Button
          variant="primary"
          disabled={read.pending}
          onClick={() =>
            void wiki.attempt(() => read.run({ page }), `Thank you, ${who} can see it`)
          }
        >
          I have read it
        </Button>
      </div>
    );
  if (line.kind === "approve")
    return (
      <div className="k-act">
        <Button
          variant="primary"
          disabled={publish.pending}
          onClick={() =>
            void wiki.attempt(() => publish.run({ page }), `${titleOf(line.page)} is published`)
          }
        >
          Approve
        </Button>
        <Button
          disabled={unpublish.pending}
          onClick={() => void wiki.attempt(() => unpublish.run({ page }), `Sent back to ${who}`)}
        >
          Send it back
        </Button>
      </div>
    );
  if (line.kind === "verify")
    return (
      <div className="k-act">
        <Button
          variant="primary"
          disabled={verify.pending}
          onClick={() =>
            void wiki.attempt(
              () => verify.run({ page }),
              (after) => `Verified until ${shortDay(after.verifiedUntil!)}`,
            )
          }
        >
          Still right
        </Button>
        <Button onClick={() => navigate(pathOf(page))}>Change it</Button>
      </div>
    );
  if (line.kind === "access")
    return (
      <div className="k-act">
        <Button
          variant="primary"
          disabled={share.pending}
          onClick={() =>
            void wiki.attempt(async () => {
              await share.run({ page, person: line.actorId!, role: "read" });
              await put(true);
            }, `${who} can read it`)
          }
        >
          Let them read it
        </Button>
        {done}
      </div>
    );
  return (
    <div className="k-act">
      {line.commentId ? (
        <div className="k-grow">
          <CommentBox
            label="Reply"
            onSend={async (body) =>
              (await wiki.attempt(async () => {
                await answer.run({ page, body, thread: line.commentId! });
                await put(true);
                return true;
              }, "Answer sent")) === true
            }
          />
        </div>
      ) : null}
      {done}
    </div>
  );
}
