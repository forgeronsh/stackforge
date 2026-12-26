// A new space: a name, a drawing, and what everyone does there.
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import type { createSpace } from "../../modules/spaces/index.ts";
import type { Role } from "../access.ts";
import { STAMPS, Stamp } from "./stamp.tsx";
import { useWiki } from "./wiki.tsx";

export function StampPicker(props: { value: string; onChange: (id: string) => void }) {
  return (
    <div className="k-stamps" role="radiogroup" aria-label="Drawing">
      {STAMPS.map((id) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={props.value === id}
          aria-label={id}
          onClick={() => props.onChange(id)}
        >
          <Stamp id={id} size={24} />
        </button>
      ))}
    </div>
  );
}

export function NewSpace({ onClose }: { onClose: () => void }) {
  const wiki = useWiki();
  const create = useAction<typeof createSpace>("spaces.create");
  const [name, setName] = useState("");
  const [stamp, setStamp] = useState("knowledge");
  const [everyone, setEveryone] = useState<string>("read");
  const make = async () => {
    if (!name.trim() || create.pending) return;
    const role = everyone === "none" ? null : (everyone as Role);
    const space = await wiki.attempt(() => create.run({ name, stamp, everyone: role }));
    if (!space) return;
    onClose();
    navigate(`/s/${encodeURIComponent(space.id)}`);
  };
  return (
    <Dialog
      title="New space"
      description="A space holds the pages of one team or one subject."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim() || create.pending}
            onClick={() => void make()}
          >
            Create
          </Button>
        </>
      }
    >
      <form
        className="k-form"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <label className="k-field">
          <span>Name</span>
          <Input
            data-autofocus
            value={name}
            maxLength={80}
            placeholder="Operations"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="k-field">
          <span>Drawing</span>
          <StampPicker value={stamp} onChange={setStamp} />
        </div>
        <SelectMenu
          showLabel
          label="Everyone in the Organization"
          value={everyone}
          onChange={(value) => value && setEveryone(value)}
          options={[
            { value: "read", label: "Can read" },
            { value: "comment", label: "Can comment" },
            { value: "edit", label: "Can edit" },
            { value: "none", label: "Cannot open it" },
          ]}
        />
      </form>
    </Dialog>
  );
}
