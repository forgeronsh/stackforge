// Where a page stands: who keeps it, whether it is right, and what makes others read it.
import { CheckmarkBadge01Icon } from "@forgeron/icons";
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";

import type { publishPage, unpublishPage, verifyPage } from "../../../modules/pages/index.ts";
import { Ico, isLate, State } from "../bits.tsx";
import { ago, shortDay } from "../dates.ts";
import { Face, useNames } from "../names.tsx";
import { useWiki } from "../wiki.tsx";
import type { Saving } from "./saving.ts";
import type { PageData } from "./share.tsx";

export function Meta({ data, saving }: { data: PageData; saving: Saving }) {
  const { page } = data;
  const wiki = useWiki();
  const names = useNames();
  const verify = useAction<typeof verifyPage>("pages.verify");
  const space = wiki.space(page.spaceId)?.space;
  const vouches =
    page.status === "published" &&
    space !== undefined &&
    [page.ownerId, space.ownerId].includes(names.me ?? "") &&
    (page.verifiedUntil === null || isLate(page));
  return (
    <div className="k-meta">
      <Face id={page.ownerId} />
      <span>{names.name(page.ownerId)}</span>
      <State page={page} words />
      {vouches ? (
        <Button
          size="sm"
          disabled={verify.pending}
          onClick={() =>
            void wiki.attempt(
              () => verify.run({ page: page.id }),
              (after) => `Verified until ${shortDay(after.verifiedUntil!)}`,
            )
          }
        >
          <Ico i={CheckmarkBadge01Icon} />
          {page.verifiedUntil ? "Still right" : "Verify"}
        </Button>
      ) : null}
      <span className="k-meta-d" aria-live="polite">
        {saving === "offline"
          ? "Not saved yet, trying again"
          : saving === "writing"
            ? "Saving"
            : `Edited ${ago(page.editedAt).replace(/^(Just|Yesterday)/, (word) => word.toLowerCase())}`}
      </span>
    </div>
  );
}

/** The blue button: what this person can do next so that others read the page. */
export function Publish({ data, settle }: { data: PageData; settle: () => Promise<void> }) {
  const { page, can } = data;
  const wiki = useWiki();
  const names = useNames();
  const publish = useAction<typeof publishPage>("pages.publish");
  const unpublish = useAction<typeof unpublishPage>("pages.unpublish");
  const space = wiki.space(page.spaceId)?.space;
  if (!space || !can.govern || page.status === "published") return null;
  const asks = space.approval && space.ownerId !== names.me;
  if (asks && page.status === "review") return null;
  const run = () =>
    void settle().then(() =>
      wiki.attempt(
        () => publish.run({ page: page.id }),
        asks ? `Sent to ${names.name(space.ownerId)}` : "Published",
        () => unpublish.run({ page: page.id }),
      ),
    );
  return (
    <Button size="sm" variant="primary" disabled={publish.pending} onClick={run}>
      {asks ? "Ask to publish" : page.status === "review" ? "Approve" : "Publish"}
    </Button>
  );
}
