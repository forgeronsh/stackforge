// Someone who already works here and has no account of the Organization: added by hand.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { useState } from "react";

import { nobody, PersonForm } from "../../../shared/ui/person-form.tsx";
import { useApp, useRun } from "../../../shared/ui/store.tsx";
import type { addPerson } from "../actions/add-person.action.ts";

export function AddDialog(props: { onClose: () => void; onAdded: (id: string) => void }) {
  const app = useApp();
  const { run, pending } = useRun<typeof addPerson>("directory.addPerson");
  const [value, setValue] = useState(nobody);
  const { on: startOn, ...rest } = value;
  return (
    <Dialog
      title="Add someone who works here"
      description="For someone who arrives, prepare an arrival: it comes with its checklist."
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!value.name.trim() || !startOn || pending}
            onClick={() =>
              run({ ...rest, startOn: startOn! }, (person) => {
                app.say("Added", person.name);
                props.onAdded(person.id);
              })
            }
          >
            Add
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <PersonForm value={value} onChange={setValue} day="Here since" />
      </div>
    </Dialog>
  );
}
