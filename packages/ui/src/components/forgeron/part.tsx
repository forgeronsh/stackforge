import {
  Children,
  cloneElement,
  createElement,
  isValidElement,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from "react";
import { cx } from "./cx";

/** A part's props: the element's own, with a plain string `className`. */
export type Part<T> = Omit<T, "className"> & { className?: string };

/**
 * shadcn's `asChild` on a Base UI part: the one child element becomes the part's `render`, so it
 * gets the part's props and behaviour. Without `asChild`, the children stay children.
 */
export function asChildProps(
  asChild: boolean | undefined,
  children: ReactNode,
): { render: ReactElement } | { children: ReactNode } {
  return asChild && isValidElement(children) ? { render: children } : { children };
}

/**
 * Renders `tag` with `className` and `rest`; with `asChild` and one child element, that element
 * gets them instead (its own `className` is kept) and the tag is not rendered.
 */
export function renderPart(
  tag: ElementType,
  className: string | undefined,
  asChild: boolean | undefined,
  { children, ...rest }: { children?: ReactNode } & Record<string, unknown>,
): ReactNode {
  if (asChild && isValidElement<{ className?: string }>(children)) {
    return cloneElement(children, {
      ...rest,
      className: cx(className, children.props.className) || undefined,
    } as never);
  }
  return createElement(tag, { ...rest, className }, children);
}

/** Whether one of the children is an element of one of `parts`: the parts form of a root. */
export function hasPart(children: ReactNode, parts: ReadonlyArray<unknown>): boolean {
  return Children.toArray(children).some(
    (child) => isValidElement(child) && parts.includes(child.type),
  );
}
