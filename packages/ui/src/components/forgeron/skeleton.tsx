import { useEffect, useRef, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";
import { joinShimmer } from "./skeleton-shimmer";

export interface SkeletonProps extends ComponentProps<"span"> {
  /** Any CSS width; a block fills its line by default. */
  width?: string | number;
  /** Any CSS height; 10px, one line of text, by default. */
  height?: string | number;
  className?: string;
}

/**
 * Trame's skeleton (`.sk`): the shape of what is coming, crossed by the dither shimmer. Decorative:
 * say the wait with `SkeletonGroup`, which also makes its skeletons ride one wave.
 */
export function Skeleton({ width, height, className, style, ref, ...rest }: SkeletonProps) {
  const own = useRef<HTMLSpanElement | null>(null);
  useEffect(() => (own.current ? joinShimmer(own.current) : undefined), []);
  const sized: CSSProperties = { ...style };
  if (width !== undefined) sized.width = width;
  if (height !== undefined) sized.height = height;
  return (
    <span
      aria-hidden="true"
      data-slot="skeleton"
      {...rest}
      ref={(node) => {
        own.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      className={cx("fg-skeleton", className)}
      style={sized}
    />
  );
}

export interface SkeletonTextProps extends Omit<ComponentProps<"span">, "className" | "children"> {
  lines?: number;
  className?: string;
}

/** A paragraph that is coming; the first line is shorter, as a title is. */
export function SkeletonText({ lines = 2, className, ...rest }: SkeletonTextProps) {
  return (
    <span
      data-slot="skeleton-text"
      {...rest}
      className={cx("fg-skeleton-text", className)}
      aria-hidden="true"
    >
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={i === 0 && lines > 1 ? "60%" : undefined} />
      ))}
    </span>
  );
}

export interface SkeletonGroupProps extends Omit<ComponentProps<"div">, "className" | "children"> {
  /** Said to assistive technology; not shown. */
  label?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * Wraps the skeletons of one block: the wait is announced once, with a word, and every skeleton
 * inside shows the same wave.
 */
export function SkeletonGroup({
  label = "Loading",
  className,
  children,
  ...rest
}: SkeletonGroupProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      data-slot="skeleton-group"
      {...rest}
      className={cx("fg-skeleton-group", className)}
    >
      <span className="fg-visually-hidden">{label}</span>
      {children}
    </div>
  );
}
