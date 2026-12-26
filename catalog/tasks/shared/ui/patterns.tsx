// What Tasks adds to the page patterns of the kit (blocks/app-view): a button of the bar, a line
// of advice, and a list beside its reader.
import { AlertCircleIcon, ArrowLeft01Icon, type IconDefinition } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import type { ReactNode } from "react";

/** A button of the title bar: its icon alone on a phone. */
export function BarButton(props: {
  icon: IconDefinition;
  label: string;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant={props.primary ? "primary" : "ghost"}
      aria-label={props.label}
      onClick={props.onClick}
    >
      <Icon icon={props.icon} size={12} variant="mono" />
      <span className="fg-ap-word">{props.label}</span>
    </Button>
  );
}

/** One line of advice with the one thing it leads to. */
export function Lead(props: { action?: ReactNode; children: ReactNode }) {
  return (
    <div className="tk-lead">
      <Icon icon={AlertCircleIcon} size={12} variant="mono" />
      <span>{props.children}</span>
      {props.action}
    </div>
  );
}

/** A list that keeps its place beside what it opens; on a phone, one then the other. */
export function Reader(props: {
  list: ReactNode;
  title: string;
  actions?: ReactNode;
  /** On a phone: the reader is in front of the list. */
  reading: boolean;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fg-ap-read" data-reading={props.reading ? "" : undefined}>
      <div className="fg-ap-read-l">{props.list}</div>
      <div className="fg-ap-read-r">
        <div className="fg-ap-bar fg-bar">
          <IconButton
            className="fg-ap-only-phone"
            icon={ArrowLeft01Icon}
            label="Back to the list"
            size="sm"
            onClick={props.onBack}
          />
          <span className="fg-ap-bar-id">{props.title}</span>
          <span className="fg-ap-end">{props.actions}</span>
        </div>
        {props.children}
      </div>
    </div>
  );
}
