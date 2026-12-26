// Small marks used by several screens.
import { AlertCircleIcon, CheckmarkBadge01Icon } from "@forgeron/icons";
import { Link } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { EmptyView, type EmptyViewProps } from "@stackforge/ui/blocks/app-view";
import { Icon } from "@stackforge/ui/icon";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import type { ComponentProps } from "react";

import { ago, shortDay } from "./dates.ts";
import { Face } from "./names.tsx";
import { pathOf, titleOf, useWiki, type PageLine } from "./wiki.tsx";

export const Ico = ({ i }: { i: ComponentProps<typeof Icon>["icon"] }) => (
  <Icon icon={i} size={12} variant="mono" />
);

type Standing = Pick<PageLine, "status" | "verifiedUntil" | "spaceId">;
export const isLate = (page: Standing): boolean =>
  page.status === "published" &&
  page.verifiedUntil !== null &&
  new Date(page.verifiedUntil) <= new Date();
export const isVerified = (page: Standing): boolean =>
  page.status === "published" && page.verifiedUntil !== null && !isLate(page);

/** How a page stands: a draft, waiting, vouched for or to check again. Nothing to say: nothing. */
export function State({ page, words }: { page: Standing; words?: boolean }) {
  // A page only its author opens is not waiting to be published.
  if (page.spaceId === null) return null;
  if (page.status === "draft")
    return (
      <Badge variant="plain" dot>
        Draft
      </Badge>
    );
  if (page.status === "review")
    return (
      <Badge variant="plain" tone="info" dot>
        Waiting for a yes
      </Badge>
    );
  if (isLate(page))
    return (
      <Badge variant="plain" tone="warning" icon={AlertCircleIcon}>
        To check
      </Badge>
    );
  if (isVerified(page))
    return (
      <Badge variant="plain" tone="success" icon={CheckmarkBadge01Icon}>
        {words ? `Verified until ${shortDay(page.verifiedUntil!)}` : "Verified"}
      </Badge>
    );
  return null;
}

/** A page in a list: its title, where it is or how it stands, who answers for it, when it changed. */
export function PageRow({ page, where }: { page: PageLine; where?: boolean }) {
  const wiki = useWiki();
  const space = wiki.space(page.spaceId)?.space.name;
  return (
    <Link className="fg-ap-row k-row" to={pathOf(page.id)}>
      <span className="fg-ap-t">{titleOf(page)}</span>
      <span className="fg-ap-meta">
        {page.status !== "published" || isLate(page) ? <State page={page} /> : null}
        {where ? (
          <span className="k-wide">{space ?? (page.spaceId === null ? "Private" : "Shared")}</span>
        ) : null}
        <Face id={page.ownerId} />
        <span className="k-when">{ago(page.editedAt)}</span>
      </span>
    </Link>
  );
}

export const Loading = () => (
  <div className="fg-ws-wait">
    <PixelLoader label="Loading" />
  </div>
);

/** An empty view in the middle of its region. */
export const Nothing = (props: EmptyViewProps) => (
  <div className="fg-ap-fill">
    <EmptyView {...props} />
  </div>
);
