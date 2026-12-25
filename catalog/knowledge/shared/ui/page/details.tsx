// What is known about the page: who answers for it, how it stands, who read it, what names it.
import { Doc01Icon } from "@forgeron/icons";
import { Link, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import { Ico, State } from "../bits.tsx";
import { Face, useNames } from "../names.tsx";
import { WhoPicker } from "../who.tsx";
import { pathOf, titleOf, useWiki } from "../wiki.tsx";
import type { updatePage } from "../../../modules/pages/index.ts";
import { ReadingProgress, type ReadingLine } from "./reading.tsx";
import type { PageData } from "./share.tsx";

export function DetailsPanel({ data, readings }: { data: PageData; readings: ReadingLine[] }) {
  const { page, can, namedBy, reads } = data;
  const wiki = useWiki();
  const names = useNames();
  const update = useAction<typeof updatePage>("pages.update");
  const [changing, setChanging] = useState(false);
  const before = page.ownerId;
  const collection = page.parentId ? wiki.page(page.parentId)?.collection : null;
  const give = (ownerId: string) => {
    setChanging(false);
    void wiki.attempt(
      () => update.run({ page: page.id, ownerId }),
      `${names.name(ownerId)} answers for this page`,
      () => update.run({ page: page.id, ownerId: before }),
    );
  };
  return (
    <div className="k-panel-b">
      <dl className="k-props">
        <dt>Owner</dt>
        <dd>
          {changing ? (
            <WhoPicker autoFocus label="Who answers for it" without={[before]} onPick={give} />
          ) : (
            <>
              <Face id={page.ownerId} />
              <span className="k-cut">{names.name(page.ownerId)}</span>
              {can.govern && page.spaceId !== null ? (
                <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>
                  Change
                </Button>
              ) : null}
            </>
          )}
        </dd>
        <dt>State</dt>
        <dd>
          {page.spaceId === null ? (
            "Private"
          ) : page.status === "published" && page.verifiedUntil === null ? (
            "Published"
          ) : (
            <State page={page} words />
          )}
        </dd>
        {collection && page.tag ? (
          <>
            <dt>{collection.label}</dt>
            <dd>{page.tag}</dd>
          </>
        ) : null}
        <dt>Read</dt>
        <dd>
          {reads} {reads === 1 ? "time" : "times"} this month
        </dd>
      </dl>
      {can.write && readings.length > 0 ? (
        <section>
          <div className="k-lab">Asked to read it</div>
          {readings.map((line) => (
            <ReadingProgress key={line.reading.id} line={line} />
          ))}
        </section>
      ) : null}
      <section>
        <div className="k-lab">Pages that point here</div>
        {namedBy.length === 0 ? <p className="k-help">None yet.</p> : null}
        {namedBy.map((from) => (
          <Link key={from.id} className="k-line" to={pathOf(from.id)}>
            <Ico i={Doc01Icon} />
            <span className="k-cut">{titleOf(from)}</span>
          </Link>
        ))}
      </section>
    </div>
  );
}
