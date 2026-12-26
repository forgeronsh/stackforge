// A page on screen: its title and its text, always ready to be written, the comments beside the
// words, and one panel at a time for the rest.
import { Cancel01Icon, Comment01Icon, LockIcon, StarFillIcon, StarIcon } from "@forgeron/icons";
import { Link, useAction, useLocation, usePresence, useQuery } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { AvatarGroup, IconButton } from "@stackforge/ui/identity";
import { OutlineRail, useReadingHeading } from "@stackforge/ui/outline-rail";
import { useMemo, useRef, useState } from "react";

import { Ico } from "../bits.tsx";
import { clock, dayName } from "../dates.ts";
import { DocView } from "../editor/doc-view.tsx";
import { PageEditor } from "../editor/editor.tsx";
import { useNames } from "../names.tsx";
import { Shell } from "../shell.tsx";
import { pathOf, titleOf, useWiki } from "../wiki.tsx";
import type { getVersion, restoreVersion } from "../../../modules/pages/index.ts";
import type { listReadings } from "../../../modules/readings/index.ts";
import { Collection } from "./collection.tsx";
import { CommentsPanel, Margin } from "./comments.tsx";
import { DetailsPanel } from "./details.tsx";
import { HistoryPanel, type Version } from "./history.tsx";
import { PageMenu, useFavorite, type PanelName } from "./page-menu.tsx";
import { usePageText } from "./page-text.ts";
import { AskToRead, ReadBar } from "./reading.tsx";
import { Share, type PageData } from "./share.tsx";
import { Meta, Publish } from "./standing.tsx";
import { TEMPLATES } from "./templates.ts";
import { PageTitle } from "./title.tsx";

const PANELS: Record<PanelName, string> = {
  comments: "Comments",
  history: "History",
  details: "Details",
};
/** Under this width the comments open in the panel: there is no margin. */
const MARGIN = 1240;

/** What a version changed, in place of the text. */
function Changes({ version }: { version: string }) {
  const found = useQuery<typeof getVersion>("pages.version", { version });
  return found.data ? (
    <div className="k-diff">
      <DocView content={found.data.content} label="What this version changed" />
    </div>
  ) : null;
}

export function PageView({ data }: { data: PageData }) {
  const { page, can } = data;
  const wiki = useWiki();
  const names = useNames();
  const { search } = useLocation();
  const [panel, setPanel] = useState<PanelName | null>(search.has("comment") ? "comments" : null);
  const [version, setVersion] = useState<Version | null>(null);
  const [asking, setAsking] = useState(false);
  const editable = can.write && !page.locked;
  const scroll = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const restore = useAction<typeof restoreVersion>("pages.restoreVersion");
  const star = useFavorite(page.id);
  const readings = useQuery<typeof listReadings>(
    "readings.list",
    { page: page.id },
    { live: { channel: "page", key: page.id } },
  );
  const here = usePresence("page", page.id).filter((m) => m.id !== names.me);

  const text = usePageText(data, version !== null);
  const { editor, threads, saver, saving } = text;
  const active = useReadingHeading(
    text.heads.map((h) => h.id),
    scroll,
  );
  const settle = () => saver.flush();
  const comment = () => {
    if (threads.start() && window.innerWidth < MARGIN) setPanel("comments");
  };
  const close = () => {
    setPanel(null);
    setVersion(null);
  };
  const show = (name: PanelName) => {
    setVersion(null);
    setPanel(panel === name ? null : name);
  };
  const goBack = () => {
    if (!version) return;
    const { id, savedAt } = version;
    close();
    void settle().then(() =>
      wiki.attempt(
        () => restore.run({ version: id }),
        `Back to ${dayName(savedAt)}, ${clock(savedAt)}`,
        ({ undo }) => restore.run({ version: undo }),
      ),
    );
  };

  const space = wiki.space(page.spaceId)?.space;
  const above = wiki.tree.above(page.id);
  const mine = (readings.data ?? []).find((r) => r.mine);
  const margin =
    !panel &&
    !version &&
    (threads.draft !== null || threads.open.some((t) => threads.placed(t.id)));
  const rights = { comment: can.comment, govern: can.govern };
  const people = useMemo(() => here.map((m) => m.name ?? names.name(m.id)), [here, names]);

  return (
    <Shell
      title={
        <>
          <span className="k-up-l">
            {space ? (
              <Link to={`/s/${encodeURIComponent(space.id)}`}>{space.name}</Link>
            ) : (
              <span>
                {page.spaceId === null && page.ownerId === names.me ? "Private" : "Shared"}
              </span>
            )}
            <i>/</i>
            {above.length > 1 ? <i className="k-dots">… /</i> : null}
            {above.slice(-1).map((p) => (
              <span key={p.id} className="k-up-1">
                <Link to={pathOf(p.id)}>{titleOf(p)}</Link>
                <i>/</i>
              </span>
            ))}
          </span>
          <b className="k-cut">{titleOf(page)}</b>
          {page.locked ? (
            <Badge variant="plain" icon={LockIcon}>
              Locked
            </Badge>
          ) : null}
        </>
      }
      actions={
        version ? (
          <>
            <span className="k-wide fg-faint">
              {dayName(version.savedAt)}, {clock(version.savedAt)}
            </span>
            <Button size="sm" variant="ghost" onClick={close}>
              Close
            </Button>
            {editable ? (
              <Button size="sm" variant="primary" onClick={goBack}>
                Restore
              </Button>
            ) : null}
          </>
        ) : (
          <>
            {people.length > 0 ? (
              <AvatarGroup
                names={people}
                size={20}
                label={`Here now: ${people.join(", ")}`}
                className="k-wide"
              />
            ) : null}
            <Share data={data} />
            <IconButton
              icon={Comment01Icon}
              label="Comments"
              size="sm"
              aria-pressed={panel === "comments"}
              onClick={() => show("comments")}
            />
            <IconButton
              icon={star.on ? StarFillIcon : StarIcon}
              label={star.on ? "Remove from favorites" : "Add to favorites"}
              size="sm"
              className="k-wide"
              onClick={star.flip}
            />
            <PageMenu data={data} onPanel={show} onAsk={() => setAsking(true)} settle={settle} />
            <Publish data={data} settle={settle} />
          </>
        )
      }
    >
      <div className="k-body" data-panel={panel ?? undefined}>
        <div className="k-scroll" ref={scroll}>
          {saving === "conflict" ? (
            <div className="k-readbar k-conflict" role="alert">
              <div>
                <span className="k-grow">
                  <b>Someone changed this page while you were writing.</b>
                  <span className="fg-faint"> The other text stays in the history.</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => text.load(data.content, data.revision)}
                >
                  Take theirs
                </Button>
                <Button size="sm" onClick={() => void saver.keepMine()}>
                  Keep mine
                </Button>
              </div>
            </div>
          ) : null}
          <div
            className="k-sheet"
            ref={sheet}
            data-margin={margin || undefined}
            data-wide={page.collection ? "" : undefined}
          >
            <article className="k-doc">
              <PageTitle
                page={page}
                editable={editable && !version}
                onEnter={() => {
                  // At once: the editor's own command waits for the next frame, and what is typed
                  // meanwhile would go to the title.
                  editor?.commands.setTextSelection(1);
                  editor?.view.focus();
                }}
              />
              <Meta data={data} saving={saving} />
              {version ? <Changes key={version.id} version={version.id} /> : null}
              <div
                hidden={version !== null}
                onClick={(event) => {
                  const said = (event.target as Element).closest<HTMLElement>("[data-comment]");
                  threads.setFocus(said?.dataset.comment ?? null);
                  if (said && window.innerWidth < MARGIN) setPanel("comments");
                }}
              >
                <PageEditor
                  page={page.id}
                  content={text.first}
                  editable={editable}
                  canComment={can.comment}
                  onReady={text.ready}
                  onComment={comment}
                  onChange={text.changed}
                />
              </div>
              {text.blank && editable && !version && !page.collection ? (
                <div className="k-start">
                  <span className="fg-faint">Start from</span>
                  {TEMPLATES.map((t) => (
                    <Button
                      key={t.id}
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        editor
                          ?.chain()
                          .setContent(t.content, { emitUpdate: true })
                          .focus("start")
                          .run()
                      }
                    >
                      <Ico i={t.icon} />
                      {t.name}
                    </Button>
                  ))}
                </div>
              ) : null}
              {page.collection && !version ? <Collection page={page} canWrite={editable} /> : null}
            </article>
            {margin ? <Margin threads={threads} can={rights} sheet={sheet} /> : null}
          </div>
          {mine ? <ReadBar reading={mine.reading} /> : null}
        </div>
        {text.heads.length > 2 && !panel ? (
          <OutlineRail className="k-rail" headings={text.heads} {...(active ? { active } : {})} />
        ) : null}
        {panel ? (
          <aside className="k-panel" aria-label={PANELS[panel]}>
            <div className="k-panel-h">
              <b>{PANELS[panel]}</b>
              <IconButton icon={Cancel01Icon} label="Close" size="sm" onClick={close} />
            </div>
            {panel === "comments" ? (
              <CommentsPanel threads={threads} can={rights} />
            ) : panel === "history" ? (
              <HistoryPanel
                page={page.id}
                version={version}
                canName={can.write}
                pick={(v) => setVersion(v?.id === version?.id ? null : v)}
              />
            ) : (
              <DetailsPanel data={data} readings={readings.data ?? []} />
            )}
          </aside>
        ) : null}
      </div>
      {asking ? <AskToRead page={page.id} onClose={() => setAsking(false)} /> : null}
    </Shell>
  );
}
