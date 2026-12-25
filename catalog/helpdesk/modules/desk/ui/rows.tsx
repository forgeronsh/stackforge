import type { ReactNode } from "react";

/** One setting: its name, what it means, and its control at the end of the line. */
export function Setting(props: { label: string; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ap-set">
      <span className="hd-set-t">
        <b>{props.label}</b>
        {props.help ? <small>{props.help}</small> : null}
      </span>
      {props.children}
    </div>
  );
}
