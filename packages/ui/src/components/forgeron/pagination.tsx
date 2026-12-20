import { ArrowLeft01Icon, ArrowRight01Icon } from "@forgeron/icons";
import {
  cloneElement,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

/** The nav that holds the list. */
export function Pagination({ className, ...rest }: ComponentProps<"nav">) {
  return (
    <nav
      role="navigation"
      aria-label="pagination"
      data-slot="pagination"
      {...rest}
      className={cx("fg-pagination", className)}
    />
  );
}

/** The list of items. */
export function PaginationContent({ className, ...rest }: ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      {...rest}
      className={cx("fg-pagination-content", className)}
    />
  );
}

export function PaginationItem(props: ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />;
}

export type PaginationLinkProps = ComponentProps<"a"> & {
  /** The current page: an ink key, `aria-current="page"`. */
  isActive?: boolean;
  /** Kept for shadcn's API; every page is Trame's 26px key whatever the size. */
  size?: "icon" | "default" | "md" | "sm" | "lg";
  asChild?: boolean;
};

/** One page. */
export function PaginationLink({
  isActive,
  size: _size,
  asChild,
  className,
  children,
  ...rest
}: PaginationLinkProps) {
  const classes = cx("fg-page", isActive && "fg-page-on", className);
  const props = { "aria-current": isActive ? ("page" as const) : undefined, ...rest };
  if (asChild && isValidElement(children)) {
    const child = children as ReactElement<{ className?: string }>;
    return cloneElement(child, {
      "data-slot": "pagination-link",
      ...props,
      ...child.props,
      className: cx(classes, child.props.className),
    } as Record<string, unknown>);
  }
  return (
    <a data-slot="pagination-link" {...props} className={classes}>
      {children}
    </a>
  );
}

type Step = Omit<PaginationLinkProps, "size"> & { text?: ReactNode };

/** The link to the previous page. */
export function PaginationPrevious({ className, text, ...rest }: Step) {
  return (
    <PaginationLink
      aria-label="Go to previous page"
      size="default"
      data-slot="pagination-previous"
      {...rest}
      className={cx("fg-pagination-step", className)}
    >
      <Icon icon={ArrowLeft01Icon} size={12} variant="mono" />
      {text ? <span className="fg-pagination-text">{text}</span> : null}
    </PaginationLink>
  );
}

/** The link to the next page. */
export function PaginationNext({ className, text, ...rest }: Step) {
  return (
    <PaginationLink
      aria-label="Go to next page"
      size="default"
      data-slot="pagination-next"
      {...rest}
      className={cx("fg-pagination-step", className)}
    >
      {text ? <span className="fg-pagination-text">{text}</span> : null}
      <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
    </PaginationLink>
  );
}

/** Three dots for the pages left out. */
export function PaginationEllipsis({ className, ...rest }: ComponentProps<"span">) {
  return (
    <span
      aria-hidden="true"
      data-slot="pagination-ellipsis"
      {...rest}
      className={cx("fg-pagination-ellipsis", className)}
    >
      …<span className="fg-sr-only">More pages</span>
    </span>
  );
}
