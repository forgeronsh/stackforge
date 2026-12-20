import {
  CheckmarkCircle01Icon,
  InformationCircleIcon,
  WarningIcon,
  type IconDefinition,
} from "@forgeron/icons";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

export type AlertTone = "info" | "success" | "warning" | "danger" | "neutral";

export interface AlertProps extends Omit<ComponentProps<"div">, "title"> {
  /** The hue: `info` blue (default), `success` green, `warning` amber, `danger` red, `neutral` grey. */
  tone?: AlertTone;
  /** The bold first words; or give `AlertTitle` and `AlertDescription` as children. */
  title?: ReactNode;
  /** Replaces the tone's icon; `null` leaves it out. */
  icon?: IconDefinition | null;
}

const HUE = {
  info: "fg-c-blue",
  success: "fg-c-green",
  warning: "fg-c-amber",
  danger: "fg-c-red",
  neutral: "fg-c-gray",
} as const;

const ICON = {
  info: InformationCircleIcon,
  success: CheckmarkCircle01Icon,
  warning: WarningIcon,
  danger: WarningIcon,
  neutral: InformationCircleIcon,
} as const;

/** Danger and warning are announced at once (`role="alert"`), the others politely. */
export function Alert({ tone = "info", title, icon, className, children, ...rest }: AlertProps) {
  const mark = icon === undefined ? ICON[tone] : icon;
  return (
    <div
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
      data-slot="alert"
      data-tone={tone}
      {...rest}
      className={cx("fg-alert", HUE[tone], className)}
    >
      {mark ? <Icon icon={mark} size={12} variant="mono" /> : null}
      <p className="fg-alert-body">
        {title ? <AlertTitle>{title}</AlertTitle> : null}
        {title && children ? " " : null}
        {children}
      </p>
    </div>
  );
}

/** The bold first words of an alert. */
export function AlertTitle({ className, ...rest }: ComponentProps<"b">) {
  return <b data-slot="alert-title" className={cx("fg-alert-title", className)} {...rest} />;
}

/** The rest of the sentence, after the title. */
export function AlertDescription({ className, ...rest }: ComponentProps<"span">) {
  return <span data-slot="alert-description" className={className} {...rest} />;
}
