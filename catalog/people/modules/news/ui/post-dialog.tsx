// Tell the whole company something.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { useState } from "react";

import { useApp, useRun } from "../../../shared/ui/store.tsx";
import type { publishPost } from "../actions/publish-post.action.ts";

export function PostDialog({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const { run, pending } = useRun<typeof publishPost>("news.publish");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  return (
    <Dialog
      title="Tell everyone"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!title.trim() || !text.trim() || pending}
            onClick={() =>
              run({ title, text }, () => {
                app.say("Published", title);
                onClose();
              })
            }
          >
            Publish
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <Field label="Title">
          {(control) => (
            <Input
              {...control}
              autoFocus
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          )}
        </Field>
        <Field label="Text">
          {(control) => (
            <Textarea
              {...control}
              rows={5}
              maxLength={2000}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
