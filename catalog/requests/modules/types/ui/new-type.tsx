// A new type starts from one that exists: its questions and its steps are copied, then changed.
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { useApp } from "../../../shared/ui/app.tsx";
import { typeIcon } from "../../../shared/ui/icons.ts";
import type { addType } from "../actions/add-type.action.ts";

export function NewType({ close }: { close: () => void }) {
  const { types } = useApp();
  const add = useAction<typeof addType>("types.add");
  const [name, setName] = useState("");
  const [from, setFrom] = useState("purchase");
  const create = async () => {
    if (!name.trim() || add.pending) return;
    const made = await add.run({ name: name.trim(), from }).catch(() => null);
    if (!made) return;
    close();
    navigate(`/types/${made.id}`);
  };
  return (
    <Dialog
      title="New request type"
      description="It stays closed until you open it to everyone."
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim() || add.pending}
            onClick={() => void create()}
          >
            Create
          </Button>
        </>
      }
    >
      <form
        className="rq-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="Name" error={add.error?.message}>
          {(control) => (
            <Input
              {...control}
              autoFocus
              maxLength={60}
              placeholder="Company car"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          )}
        </Field>
        <Field label="Start from" hint="Its questions and its steps, that you change after.">
          {() => (
            <SelectMenu
              label="Start from"
              value={from}
              onChange={(id) => setFrom(id ?? from)}
              options={types.map((t) => ({ value: t.id, label: t.name, icon: typeIcon(t.icon) }))}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
