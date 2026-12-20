import type { IconDefinition } from "@forgeron/icons";
import { Icon as PixelIcon } from "@forgeron/icons/react";
import type { ComponentProps } from "react";
import { cx } from "./cx";

export interface IconProps extends Omit<
  ComponentProps<"span">,
  "className" | "children" | "title"
> {
  /** An icon of `@forgeron/icons`, e.g. `CloudIcon`. A stub (not drawn yet) renders nothing. */
  icon: IconDefinition;
  /** In px; a multiple of 12 keeps every pixel whole. */
  size?: number;
  /** `duo` (default): secondary pixels at 45% of the text colour; `mono`: one tone. */
  variant?: "mono" | "duo";
  /** Gives the icon a name for assistive technology; without it the icon is decorative. */
  title?: string;
  className?: string;
}

/**
 * A pixel icon in the text color, its secondary pixels lighter (Trame: no accent colour), in a
 * square box that never shrinks.
 */
export function Icon({
  icon,
  size = 24,
  variant = "duo",
  title,
  className,
  style,
  ...rest
}: IconProps) {
  return (
    <span
      data-slot="icon"
      {...rest}
      className={cx("fg-icon", className)}
      style={{ ...style, width: size, height: size }}
    >
      <PixelIcon
        icon={icon}
        size={size}
        variant={variant}
        secondaryColor="currentColor"
        secondaryOpacity={0.45}
        {...(title ? { title } : {})}
      />
    </span>
  );
}
