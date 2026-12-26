// The talk about a request, with what happened to it in between.
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { useState } from "react";

import { Face, useApp, usePeople } from "../../../shared/ui/app.tsx";
import { sayError } from "../../../shared/ui/notices.ts";
import { when } from "../../../shared/ui/time.ts";
import type { commentRequest } from "../actions/comment-request.action.ts";
import type { Found } from "./checks.tsx";

export const COMMENT_FIELD = "rq-comment";

export function Comments({ request, notes }: Pick<Found, "request" | "notes">) {
  const { me } = useApp();
  const { name, first } = usePeople();
  const comment = useAction<typeof commentRequest>("requests.comment");
  const [text, setText] = useState("");
  const send = async () => {
    const said = text.trim();
    if (!said || comment.pending) return;
    setText("");
    try {
      await comment.run({ id: request.id, text: said });
    } catch (error) {
      setText(said);
      sayError(error);
    }
  };
  return (
    <section className="rq-talk" aria-label="Comments">
      {notes.map((n) =>
        n.kind === "event" ? (
          <p key={n.id} className="rq-event">
            {name(n.byId)} {n.text} <time dateTime={n.at}>{when(n.at)}</time>
          </p>
        ) : (
          <div key={n.id} className="rq-msg">
            <Face id={n.byId} />
            <div>
              <b>{name(n.byId)}</b> <time dateTime={n.at}>{when(n.at)}</time>
              <p>{n.text}</p>
            </div>
          </div>
        ),
      )}
      {request.status === "draft" ? null : (
        <form
          className="rq-write"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Face id={me} />
          <Input
            id={COMMENT_FIELD}
            aria-label="Comment"
            maxLength={4000}
            placeholder={
              request.byId === me ? "Add a comment" : `Ask ${first(request.byId)} or add a comment`
            }
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
          />
          {text.trim() ? <Button type="submit">Send</Button> : null}
        </form>
      )}
    </section>
  );
}
