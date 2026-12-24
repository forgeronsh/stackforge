import { Avatar as Base } from "@base-ui/react/avatar";
import type { ComponentProps, HTMLAttributes } from "react";
import { cx } from "./cx";

export interface AvatarProps extends Omit<
  HTMLAttributes<HTMLSpanElement>,
  "className" | "children"
> {
  /** The person's name or email; the initials come from it. */
  name: string;
  size?: number;
  className?: string;
  /** The person's picture, when they have one: it replaces the initials. */
  src?: string;
  /** The colour of the initials (Trame's hues); by default one picked from the name. */
  hue?: AvatarHue;
  /**
   * `ink`: an ink key, for the workspace and the signed-in person. `empty`: a dashed square with no
   * initials, for nobody (unassigned).
   */
  variant?: "default" | "ink" | "empty";
}

/** Trame's hues: the initials take the colour, the key stays white. */
export type AvatarHue = "gray" | "red" | "amber" | "green" | "blue" | "vio";

const HUES: ReadonlyArray<AvatarHue> = ["vio", "green", "amber", "blue", "red"];

/** The same name always gets the same hue. */
export function avatarHue(name: string): AvatarHue {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

const initials = (name: string) => {
  const words = name
    .split("@")[0]!
    .split(/[\s._-]+/)
    .filter(Boolean);
  const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
};

type Part<T> = Omit<T, "className"> & { className?: string };

export type AvatarRootProps = Part<ComponentProps<typeof Base.Root>> & {
  name?: undefined;
  /** 20px (default, the height of a badge), 16px (sm) and 36px (lg). */
  size?: "default" | "sm" | "lg";
};

/**
 * With `name`: the person's picture, else their initials, on a small key (Trame's avatar); decorative, the name is
 * always written next to it. Without: the root of shadcn's parts (`AvatarImage`, `AvatarFallback`).
 */
export function Avatar(props: AvatarProps | AvatarRootProps) {
  return props.name !== undefined ? (
    <AvatarInitials {...(props as AvatarProps)} />
  ) : (
    <AvatarRoot {...(props as AvatarRootProps)} />
  );
}

/** Trame's three steps: the 16px mini badge, the 20px default, the 36px large one. */
function step(size: number): "sm" | "md" | "lg" {
  return size <= 18 ? "sm" : size >= 32 ? "lg" : "md";
}

function AvatarInitials({
  name,
  size = 20,
  hue,
  variant = "default",
  className,
  src,
  style,
  ...rest
}: AvatarProps) {
  return (
    <span
      aria-hidden="true"
      data-slot="avatar"
      data-size={step(size)}
      {...rest}
      className={cx(
        "fg-avatar",
        variant === "default" && `fg-hue-${hue ?? avatarHue(name)}`,
        variant !== "default" && `fg-avatar-${variant}`,
        src && "fg-avatar-pic",
        className,
      )}
      style={{ minWidth: size, height: size, ...(src ? { width: size } : {}), ...style }}
    >
      {variant === "empty" ? null : src ? (
        <img src={src} alt="" width={size} height={size} />
      ) : (
        initials(name)
      )}
    </span>
  );
}

function AvatarRoot({ size = "default", className, ...rest }: AvatarRootProps) {
  return (
    <Base.Root
      data-size={size}
      className={cx("fg-avatar", "fg-avatar-part", className)}
      data-slot="avatar"
      {...rest}
    />
  );
}

export function AvatarImage({ className, ...rest }: Part<ComponentProps<typeof Base.Image>>) {
  return (
    <Base.Image className={cx("fg-avatar-image", className)} data-slot="avatar-image" {...rest} />
  );
}

export function AvatarFallback({ className, ...rest }: Part<ComponentProps<typeof Base.Fallback>>) {
  return (
    <Base.Fallback
      className={cx("fg-avatar-fallback", className)}
      data-slot="avatar-fallback"
      {...rest}
    />
  );
}
