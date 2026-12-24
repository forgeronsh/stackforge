import { useRender } from "@base-ui/react/use-render";
import { Cancel01Icon, type IconDefinition } from "@forgeron/icons";
import { isValidElement, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";
import { Led } from "./led";

/** Trame's hues: a tag is tinted in its own colour, with a border, an edge and light in that hue. */
export type BadgeTone = "neutral" | "strong" | "success" | "warning" | "danger" | "info" | "violet";

export interface BadgeProps extends Omit<ComponentProps<"span">, "children"> {
  /**
   * The hue. `neutral` grey, `strong` the ink key (new, leading), `success` green, `warning` amber,
   * `danger` red, `info` blue, `violet` violet.
   */
  tone?: BadgeTone;
  /**
   * `tag` (default): Trame's tinted tag, to classify. `outline`: a thin line on the
   * surface, the label of a ticket; its hue goes to the dot only. `plain`: no line at all, for a list
   * where the words of each row come first. The three are 20px tall.
   */
  variant?: "tag" | "outline" | "plain";
  /** A square dot before the text, in the tone's colour. */
  dot?: boolean;
  /** A pixel icon before the text. */
  icon?: IconDefinition;
  /** Shows a remove button at the end; called when it is pressed. */
  onRemove?: () => void;
  /** The remove button's name, said to assistive technology. */
  removeLabel?: string;
  /** An identifier (v1.4.0, crm.contacts.list), set in mono. */
  mono?: boolean;
  /** The one child element (a link) becomes the badge. */
  asChild?: boolean;
  className?: string;
  children?: ReactNode;
}

/** The class that sets a tone's hue (--c, --cw), for any piece drawn as a tag. */
export const BADGE_HUE = {
  neutral: "fg-c-gray",
  strong: undefined,
  success: "fg-c-green",
  warning: "fg-c-amber",
  danger: "fg-c-red",
  info: "fg-c-blue",
  violet: "fg-c-vio",
} as const;

/** Trame's tag (`.tag`) and bordered badge (`.badge`): a short label on a key, in its own hue. */
export function Badge({
  tone = "neutral",
  variant = "tag",
  dot,
  icon,
  onRemove,
  removeLabel = "Remove",
  mono,
  asChild,
  className,
  children,
  ...rest
}: BadgeProps) {
  const child = asChild && isValidElement(children);
  const outline = variant !== "tag";
  return useRender({
    defaultTagName: "span",
    render: child ? children : undefined,
    props: {
      "data-slot": "badge",
      ...rest,
      className: cx(
        outline ? "fg-badge-outline" : "fg-badge",
        variant === "plain" && "fg-badge-plain",
        !outline && tone === "strong" && "fg-badge-ink",
        BADGE_HUE[tone],
        mono && "fg-badge-mono",
        className,
      ),
      ...(child
        ? {}
        : {
            children: (
              <>
                {dot ? <Led tone="current" /> : null}
                {icon ? <Icon icon={icon} size={12} variant="mono" /> : null}
                {children}
                {onRemove ? (
                  <button type="button" aria-label={removeLabel} onClick={onRemove}>
                    <Icon icon={Cancel01Icon} size={12} variant="mono" />
                  </button>
                ) : null}
              </>
            ),
          }),
    },
  });
}

/**
 * Production, another permanent channel (`channel`, its name given as children), or a branch's
 * temporary channel (`preview`), D-125.
 */
const ENV_LABEL = { production: "Production", channel: "Channel", preview: "Branch" } as const;

export interface EnvTagProps extends Omit<ComponentProps<"span">, "children" | "className"> {
  env: keyof typeof ENV_LABEL;
  className?: string;
  children?: ReactNode;
}

/** The channel of a version: shape carries the information, not the tint. */
export function EnvTag({ env, className, children, ...rest }: EnvTagProps) {
  return (
    <span data-slot="env-tag" {...rest} className={cx("fg-env", `fg-env-${env}`, className)}>
      <Led tone="current" className="fg-env-mark" />
      {children ?? ENV_LABEL[env]}
    </span>
  );
}
