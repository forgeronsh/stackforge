// A page whose data is not there yet: its Blueprint scene, what it says now, and what it will
// hold. No figure is made up.
import type { BlueprintScene } from "@stackforge/ui/blueprint";
import type { ReactNode } from "react";

import { Empty, Head, Section, Shell } from "./shell.tsx";

export function Pending(props: {
  title: string;
  sub: string;
  scene: BlueprintScene;
  now: string;
  description: string;
  holds: string[];
  children?: ReactNode;
}) {
  return (
    <Shell title={props.title}>
      <Head title={props.title} sub={props.sub} />
      {props.children}
      <Empty scene={props.scene} title={props.now} description={props.description} />
      {props.holds.length > 0 ? (
        <Section title="What this page will hold">
          {props.holds.map((line) => (
            <div key={line} className="adm-row fg-muted">
              {line}
            </div>
          ))}
        </Section>
      ) : null}
    </Shell>
  );
}
