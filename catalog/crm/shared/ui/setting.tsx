// One setting: its name, what it changes, and its control.
import type { InputOf } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import type { saveSettings } from "../../modules/pipeline/index.ts";
import { useCrm } from "./store.tsx";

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
