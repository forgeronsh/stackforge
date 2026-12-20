import type { ComponentProps, ReactNode } from "react";
import type { IconDefinition } from "@forgeron/icons";
import { cx } from "./cx";
import { Icon } from "./icon";
import { renderPart } from "./part";

type PartProps<T extends "div" | "p"> = ComponentProps<T> & { asChild?: boolean };

interface EmptyStateBase {
  /**
   * `plain` (default): a dashed frame. `hatch`: the hatched field of the lab language, the words
   * set on the background colour, the way an empty list fills its pane.
   */
  variant?: "plain" | "hatch";
}

/** The props form: `title` (with `icon`, `description`, `action`) builds the content. */
export interface EmptyStateProps
  extends EmptyStateBase, Omit<ComponentProps<"div">, "title" | "children"> {
  title: ReactNode;
  /** A pixel icon above the title, in `ink-dim`. */
  icon?: IconDefinition;
  description?: ReactNode;
  /** The one thing to do about it. */
  action?: ReactNode;
}

/** The parts form: no `title`, the children are `EmptyStateIcon`, `EmptyStateTitle`… */
export interface EmptyStatePartsProps extends EmptyStateBase, ComponentProps<"div"> {
  title?: undefined;
  icon?: undefined;
  description?: undefined;
  action?: undefined;
}

/** What a list shows when there is nothing in it yet, and what to do about it. */
export function EmptyState(props: EmptyStateProps | EmptyStatePartsProps) {
  const { variant = "plain", className } = props;
  const classes = cx("fg-empty", variant === "hatch" && "fg-empty-hatch", className);
  if (props.title === undefined) {
    const {
      variant: _v,
      className: _c,
      title: _t,
      icon: _i,
      description: _d,
      action: _a,
      ...rest
    } = props;
    return <div data-slot="empty-state" {...rest} className={classes} />;
  }
  const { variant: _v, className: _c, title, icon, description, action, ...rest } = props;
  return (
    <div data-slot="empty-state" {...rest} className={classes}>
      {icon ? <Icon icon={icon} size={36} className="fg-empty-icon" /> : null}
      <p className="fg-empty-title">{title}</p>
      {description ? <p className="fg-empty-text">{description}</p> : null}
      {action ? <div className="fg-empty-action">{action}</div> : null}
    </div>
  );
}

export interface EmptyStateIconProps extends ComponentProps<"div"> {
  /** A pixel icon of `@forgeron/icons`; or put your own drawing in the children. */
  icon?: IconDefinition;
  asChild?: boolean;
}

export function EmptyStateIcon({
  icon,
  className,
  asChild,
  children,
  ...rest
}: EmptyStateIconProps) {
  return renderPart("div", cx("fg-empty-icon", className), asChild, {
    "data-slot": "empty-state-icon",
    ...rest,
    children: icon ? <Icon icon={icon} size={36} /> : children,
  });
}

export function EmptyStateTitle({ className, asChild, ...rest }: PartProps<"p">) {
  return renderPart("p", cx("fg-empty-title", className), asChild, {
    "data-slot": "empty-state-title",
    ...rest,
  });
}

export function EmptyStateDescription({ className, asChild, ...rest }: PartProps<"p">) {
  return renderPart("p", cx("fg-empty-text", className), asChild, {
    "data-slot": "empty-state-description",
    ...rest,
  });
}

export function EmptyStateActions({ className, asChild, ...rest }: PartProps<"div">) {
  return renderPart("div", cx("fg-empty-action", className), asChild, {
    "data-slot": "empty-state-actions",
    ...rest,
  });
}
