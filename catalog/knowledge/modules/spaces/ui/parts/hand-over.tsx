// Giving a space to someone else, or deleting it.
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { useState } from "react";

import { Face, useNames } from "../../../../shared/ui/names.tsx";
import { WhoPicker } from "../../../../shared/ui/who.tsx";
import { useWiki } from "../../../../shared/ui/wiki.tsx";
import type { deleteSpace } from "../../actions/delete-space.action.ts";
import { useSet, type Space } from "./use-set.ts";

export function HandOver({ space }: { space: Space }) {
  const wiki = useWiki();
  const names = useNames();
  const set = useSet(space);
  const remove = useAction<typeof deleteSpace>("spaces.delete");
  const [asking, setAsking] = useState<"owner" | "delete" | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const close = () => {
    setAsking(null);
    setNext(null);
  };
  const erase = async () => {
    const gone = await wiki.attempt(async () => {
      await remove.run({ space: space.id });
      return true;
    }, `${space.name} deleted`);
    close();
    if (gone) navigate("/");
  };
  return (
    <section>
      <div className="fg-ap-set">
        <div>
          <b>Owner</b>
          <small>{names.name(space.ownerId)} sets the space up and says yes to its pages.</small>
        </div>
        <Button size="sm" onClick={() => setAsking("owner")}>
          Hand it over
        </Button>
      </div>
      <div className="fg-ap-set">
        <div>
          <b>Delete the space</b>
          <small>Only once it holds no page, not even in the trash.</small>
        </div>
        <Button size="sm" onClick={() => setAsking("delete")}>
          Delete
        </Button>
      </div>
      {asking === "owner" ? (
        <Dialog
          title="Hand the space over"
          description="You keep writing in it. They decide who opens it."
          onClose={close}
          footer={
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={next === null}
                onClick={() => {
                  set({ ownerId: next! }, `${names.name(next)} owns ${space.name}`);
                  close();
                }}
              >
                Hand it over
              </Button>
            </>
          }
        >
          {next === null ? (
            <WhoPicker autoFocus label="A person" without={[space.ownerId]} onPick={setNext} />
          ) : (
            <div className="k-acc">
              <Face id={next} />
              <span className="k-cut k-grow">{names.name(next)}</span>
              <Button size="sm" variant="ghost" onClick={() => setNext(null)}>
                Change
              </Button>
            </div>
          )}
        </Dialog>
      ) : null}
      {asking === "delete" ? (
        <Dialog
          title={`Delete ${space.name}?`}
          description="Its name and who opens it are lost."
          onClose={close}
          footer={
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button variant="danger" disabled={remove.pending} onClick={() => void erase()}>
                Delete
              </Button>
            </>
          }
        />
      ) : null}
    </section>
  );
}
