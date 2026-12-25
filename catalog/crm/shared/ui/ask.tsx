// A name asked in a small panel, on a button.
import { PlusIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { Popover } from "@stackforge/ui/popover";
import { useState, type ReactNode } from "react";

import { ic } from "./parts.tsx";

export function Ask(props: {
  label: string;
  most?: number;
  onAdd: (name: string) => void;
  /** More to choose, under the name. */
  children?: ReactNode;
  ready?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const ready = name.trim() !== "" && props.ready !== false;
  return (
    <Popover
      label={props.label}
      align="start"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant="ghost" className="c-add">
          {ic(PlusIcon)}
          {props.label}
        </Button>
      }
    >
      <form
        className="c-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          props.onAdd(name.trim());
          setName("");
          setOpen(false);
        }}
      >
        <span className="fg-bar">
          <Input
            autoFocus
            aria-label="Name"
            placeholder="Name"
            maxLength={props.most ?? 60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button size="sm" type="submit" disabled={!ready}>
            Add
          </Button>
        </span>
        {props.children}
      </form>
    </Popover>
  );
}
