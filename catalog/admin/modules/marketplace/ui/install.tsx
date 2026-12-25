// Installing an app, in one window: what it will be able to do, and who opens it.
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { RadioGroup } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { useState } from "react";

import { ADMIN_TEAM, asks, nameOf, type MarketApp } from "../../../shared/ui/org.ts";
import { Permissions } from "../../../shared/ui/parts.tsx";
import { useChange, useHere } from "../../../shared/ui/shell.tsx";
import type { installApp } from "../actions/install-app.action.ts";

type To = "everyone" | "teams" | "admins";

export function Install({ app, onClose }: { app: MarketApp; onClose: () => void }) {
  const { org } = useHere();
  const change = useChange();
  const install = useAction<typeof installApp>("marketplace.install");
  const [to, setTo] = useState<To>("everyone");
  const [teams, setTeams] = useState<string[]>([]);
  const ask = asks(org.market).find((a) => a.app.app_id === app.app_id);
  const done = async () => {
    const open = to === "teams" ? { to, teams } : { to };
    if (await change(() => install.run({ app: app.app_id, open }), `${app.name} is installed`)) {
      navigate("/apps");
    }
  };
  return (
    <Dialog
      title={`Install ${app.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={install.pending || (to === "teams" && teams.length === 0)}
            onClick={() => void done()}
          >
            {install.pending ? "Installing" : "Install"}
          </Button>
        </>
      }
    >
      <div className="ad-form">
        {app.permissions.length ? (
          <div className="ad-perms">
            <b>It will be able to</b>
            <Permissions list={app.permissions} />
          </div>
        ) : null}
        <RadioGroup
          label="Who opens it"
          value={to}
          onChange={(v) => setTo(v as To)}
          options={[
            { value: "everyone", label: "Everyone" },
            { value: "teams", label: "Some teams" },
            { value: "admins", label: "Only admins for now" },
          ]}
        />
        {to === "teams" ? (
          <Combobox
            label="Teams"
            multiple
            placeholder="Choose teams"
            options={org.teams
              .filter((t) => t.id !== ADMIN_TEAM)
              .map((t) => ({ value: t.id, label: t.name }))}
            value={teams}
            onChange={setTeams}
          />
        ) : null}
        <p className="ad-q">
          {to === "admins"
            ? "You can open it to others later, from its page."
            : "They get the role the app gives by default. You can change it from its page."}
        </p>
        {ask ? (
          <p className="ad-q">Asked by {ask.people.map((p) => nameOf(org, p)).join(", ")}.</p>
        ) : null}
      </div>
    </Dialog>
  );
}
