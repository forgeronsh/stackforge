// The name of a list and its steps.
import { Delete02Icon, PlusIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import {
  Sortable,
  SortableDropIndicator,
  SortableHandle,
  SortableItem,
} from "@stackforge/ui/sortable";
import { useState } from "react";

import type { CompanyList } from "./api.ts";
import { ic } from "./parts.tsx";
import { useCrm } from "./store.tsx";

interface Draft {
  /** Its own id, or one for the time of the dialog. */
  id: string;
  name: string;
  fresh?: boolean;
}
const MOST = 20;

export function EditList({ list, onClose }: { list: CompanyList; onClose: () => void }) {
  const { act, say } = useCrm();
  const [name, setName] = useState(list.name);
  const [steps, setSteps] = useState<Draft[]>(list.steps);
  const ready = name.trim() !== "" && steps.every((step) => step.name.trim() !== "");
  const save = async () => {
    if (!ready) return;
    const done = await act("lists.save", {
      listId: list.id,
      name: name.trim(),
      steps: steps.map((s) => ({ name: s.name.trim(), ...(s.fresh ? {} : { id: s.id }) })),
    });
    if (!done) return;
    onClose();
    say("List saved");
  };
  return (
    <Dialog
      title="Edit the list"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="c-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          autoFocus
          aria-label="Name of the list"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Sortable<Draft>
          items={steps}
          handle
          label="Steps"
          getLabel={(step) => step.name}
          onReorder={setSteps}
          className="c-stages"
        >
          {(step: Draft) => (
            <SortableItem id={step.id} key={step.id} className="c-liststep">
              <SortableDropIndicator />
              <SortableHandle />
              <Input
                aria-label="Name of the step"
                placeholder="Name of the step"
                maxLength={60}
                value={step.name}
                onChange={(event) =>
                  setSteps(
                    steps.map((s) => (s.id === step.id ? { ...s, name: event.target.value } : s)),
                  )
                }
              />
              <IconButton
                icon={Delete02Icon}
                label={`Delete ${step.name || "the step"}`}
                size="sm"
                disabled={steps.length < 2}
                onClick={() => setSteps(steps.filter((s) => s.id !== step.id))}
              />
            </SortableItem>
          )}
        </Sortable>
        {steps.length < MOST ? (
          <Button
            size="sm"
            variant="ghost"
            className="c-add"
            onClick={() => setSteps([...steps, { id: `new${Date.now()}`, name: "", fresh: true }])}
          >
            {ic(PlusIcon)}Add a step
          </Button>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
