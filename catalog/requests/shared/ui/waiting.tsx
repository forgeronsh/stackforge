// What the kit's app view leaves to each app: a page that waits for its data, a line of settings.
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import type { ReactNode } from "react";

/** While a page has nothing to show yet, or when it could not read it. */
export function Waiting({ error }: { error: Error | undefined }) {
  if (error) return <EmptyView scene="lost" title="This did not load" text={error.message} />;
  return (
    <div className="fg-ap-empty">
      <PixelLoader label="Loading" />
    </div>
  );
}

/** A setting: what it is, what it does, and its control. */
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
