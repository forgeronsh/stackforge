// A line of the settings, and a group of them.
import { type ReactNode } from "react";

export function Setting(props: { title: string; text?: string; children: ReactNode }) {
  return (
    <div className="fg-ap-set">
      <div>
        <b>{props.title}</b>
        {props.text ? <small>{props.text}</small> : null}
      </div>
      {props.children}
    </div>
  );
}

export function Section(props: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="fg-ap-sec-h">
        <h2 className="pp-h">{props.title}</h2>
        {props.end ? <span className="fg-ap-end">{props.end}</span> : null}
      </div>
      {props.children}
    </section>
  );
}
