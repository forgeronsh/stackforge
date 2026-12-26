// A desk without an inbox cannot receive anything: the first screen adds one, in two fields.
import { Button } from "@stackforge/ui/button";
import { Field, Input } from "@stackforge/ui/form";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { Nothing } from "../../../shared/ui/parts.tsx";
import type { saveInbox } from "../../desk/index.ts";

export function FirstInbox() {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveInbox>("desk.saveInbox");
  const [name, setName] = useState("Support");
  const [address, setAddress] = useState("");
  if (!desk.admin)
    return (
      <Nothing
        scene="tray"
        title="No inbox yet"
        text="An admin of Helpdesk adds the first one in the settings."
      />
    );
  const add = async () => {
    const inbox = await desk.attempt(() => run({ name, address }), `${name} added`);
    if (inbox) navigate(`/settings/inboxes?edit=${inbox.id}`);
  };
  const ready = name.trim() !== "" && address.includes("@") && !pending;
  return (
    <Nothing
      scene="tray"
      title="Where do your customers write?"
      text="Give the address they know. The next step brings its mails here."
    >
      <form
        className="hd-form hd-first"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void add();
        }}
      >
        <Field label="Name of the inbox">
          {(c) => <Input {...c} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Email address">
          {(c) => (
            <Input
              {...c}
              type="email"
              placeholder="support@your-company.com"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="primary" disabled={!ready}>
          Add the inbox
        </Button>
      </form>
    </Nothing>
  );
}
