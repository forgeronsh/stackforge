// What a line of the Inbox is about: the page to read, or what was said on it.
import { AlertCircleIcon } from "@forgeron/icons";
import { useQuery } from "@stackforge/sdk/pages";

import { Ico } from "../../../../shared/ui/bits.tsx";
import { Said } from "../../../../shared/ui/comment-box.tsx";
import { ago } from "../../../../shared/ui/dates.ts";
import { DocView } from "../../../../shared/ui/editor/doc-view.tsx";
import { Face, useNames } from "../../../../shared/ui/names.tsx";
import { titleOf } from "../../../../shared/ui/wiki.tsx";
import type { listComments } from "../../../comments/index.ts";
import type { getPage } from "../../../pages/index.ts";
import type { Line } from "./line.ts";

function Text({ page }: { page: string }) {
  const found = useQuery<typeof getPage>(
    "pages.get",
    { page },
    { live: { channel: "page", key: page } },
  );
  if (found.error) return <p className="k-help">{found.error.message}</p>;
  return found.data ? (
    <DocView content={found.data.content} label={titleOf(found.data.page)} />
  ) : null;
}

function Message({ who, at, body }: { who: string; at: string; body: string }) {
  const names = useNames();
  return (
    <div className="fg-ap-msg">
      <Face id={who} />
      <span>
        <b>{names.name(who)}</b>
        <time>{ago(at)}</time>
      </span>
      <p>
        <Said body={body} />
      </p>
    </div>
  );
}

function Thread({ page, comment }: { page: string; comment: string }) {
  const all = useQuery<typeof listComments>(
    "comments.list",
    { page },
    { live: { channel: "page", key: page } },
  );
  const thread = all.data?.find((t) => t.id === comment);
  if (!all.data) return null;
  if (!thread) return <p className="k-help">This comment was deleted.</p>;
  return (
    <>
      {thread.quote ? <q className="k-q">{thread.quote}</q> : null}
      {[thread, ...thread.answers].map((said) => (
        <Message key={said.id} who={said.authorId} at={said.at} body={said.body} />
      ))}
    </>
  );
}

export function Reader({ line, says }: { line: Line; says: string }) {
  const names = useNames();
  return (
    <div className="fg-ap-d">
      <div className="fg-ap-d-col k-reading">
        <h2 className="fg-ap-title">{titleOf(line.page)}</h2>
        {line.commentId ? (
          <Thread page={line.page.id} comment={line.commentId} />
        ) : (
          <>
            <div className="fg-ap-msg">
              {line.actorId === null ? (
                <span className="fg-ap-note-i">
                  <Ico i={AlertCircleIcon} />
                </span>
              ) : (
                <Face id={line.actorId} />
              )}
              <span>
                {line.actorId === null ? (
                  <b>{says}</b>
                ) : (
                  <>
                    <b>{names.name(line.actorId)}</b> {says}
                  </>
                )}
                <time>{ago(line.at)}</time>
              </span>
              {line.text ? <p>{line.text}</p> : null}
            </div>
            {line.kind === "access" ? null : <Text page={line.page.id} />}
          </>
        )}
      </div>
    </div>
  );
}
