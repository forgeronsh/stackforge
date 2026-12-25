// Settings, for the managers. Every change applies at once.
import { Input } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Switch } from "@stackforge/ui/controls";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState, type ReactNode } from "react";
import type { InputOf } from "@stackforge/sdk/pages";

import type { saveSettings } from "../../modules/pipeline/index.ts";
import { Page } from "./page.tsx";
import { Nothing } from "./parts.tsx";
import { FieldSettings } from "./settings-fields.tsx";
import { PipelineSettings } from "./settings-pipeline.tsx";
import { useCrm } from "./store.tsx";

const TABS = [
  { value: "pipeline", label: "Pipeline" },
  { value: "fields", label: "Fields" },
  { value: "email", label: "Email" },
  { value: "access", label: "Access" },
] as const;
type Tab = (typeof TABS)[number]["value"];

export function Setting(props: { name: string; help?: string; children: ReactNode }) {
  return (
    <div className="fg-ap-set">
      <div>
        <b>{props.name}</b>
        {props.help ? <small>{props.help}</small> : null}
      </div>
      {props.children}
    </div>
  );
}

/** Saves some of the settings, said only when it fails. */
export function useSave() {
  const { act } = useCrm();
  return (set: InputOf<typeof saveSettings>) => void act("pipeline.saveSettings", set);
}

function Email() {
  const { setup } = useCrm();
  const save = useSave();
  const { replyTo, showName } = setup.settings;
  const [address, setAddress] = useState<string | null>(null);
  const keep = () => {
    const next = (address ?? replyTo ?? "").trim();
    setAddress(null);
    if (next !== (replyTo ?? "")) save({ replyTo: next || null });
  };
  return (
    <section className="fg-ap-sec">
      <Setting
        name="Where answers go"
        help="An address your team reads. Empty: answers go to the person who wrote."
      >
        <Input
          type="email"
          className="c-address"
          aria-label="Where answers go"
          placeholder="sales@example.com"
          value={address ?? replyTo ?? ""}
          onChange={(event) => setAddress(event.target.value)}
          onBlur={keep}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </Setting>
      <Setting
        name="Show the name of who writes"
        help="Customers see it as the sender of the email."
      >
        <Switch
          label={<span className="fg-sr-only">Show the name of who writes</span>}
          checked={showName}
          onChange={(event) => save({ showName: event.target.checked })}
        />
      </Setting>
    </section>
  );
}

function Access() {
  const { setup } = useCrm();
  const save = useSave();
  const { changeDeals, manage } = setup.settings;
  return (
    <section className="fg-ap-sec">
      <Setting name="Change a deal" help="Its stage, its value, its owner">
        <SelectMenu
          label="Change a deal"
          value={changeDeals}
          onChange={(value) => save({ changeDeals: value === "owner" ? "owner" : "all" })}
          options={[
            { value: "all", label: "Every member" },
            { value: "owner", label: "Its owner and managers" },
          ]}
        />
      </Setting>
      <Setting name="Import, export and delete" help="Deals, companies and people">
        <SelectMenu
          label="Import, export and delete"
          value={manage}
          onChange={(value) => save({ manage: value === "all" ? "all" : "managers" })}
          options={[
            { value: "managers", label: "Managers" },
            { value: "all", label: "Every member" },
          ]}
        />
      </Setting>
      <p className="fg-faint">
        Who can open the CRM, and who is a manager, is set in Administration.
      </p>
    </section>
  );
}

export function SettingsPage() {
  const { can } = useCrm();
  const [tab, setTab] = useState<Tab>("pipeline");
  if (!can.settings)
    return (
      <Page title={<b>Settings</b>}>
        <Nothing
          scene="lost"
          title="Settings are for managers"
          text="Ask a manager of the CRM to change them."
        />
      </Page>
    );
  return (
    <Page
      title={<b>Settings</b>}
      view={<Pills<Tab> label="Settings" value={tab} onChange={setTab} options={TABS} />}
    >
      <div className="fg-ap-scroll">
        <div className="fg-ap-col">
          {tab === "pipeline" ? (
            <PipelineSettings />
          ) : tab === "fields" ? (
            <FieldSettings />
          ) : tab === "email" ? (
            <Email />
          ) : (
            <Access />
          )}
        </div>
      </div>
    </Page>
  );
}
