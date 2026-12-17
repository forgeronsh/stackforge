// The frame of every page of the hub: a centred column with a heading. The shared bar above it
// (the launcher, the person's menu) is drawn by the SDK in #sf-shell.
import "@forgeron/ui/styles.css";
import type { ReactNode } from "react";

import "./hub.css";

export function Frame(props: { title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  return (
    <main className="hb-page">
      <header className="hb-head">
        <h1>{props.title}</h1>
        {props.lead ? <p>{props.lead}</p> : null}
      </header>
      {props.children}
    </main>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Loading(props: { error?: Error | null | undefined }) {
  if (props.error) return <p className="hb-error">{props.error.message}</p>;
  return <p>Loading…</p>;
}
