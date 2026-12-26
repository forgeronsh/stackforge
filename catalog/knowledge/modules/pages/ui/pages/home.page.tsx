// The first screen: find a page, what waits for the person, what they read last, the spaces.
import { Add01Icon, AlertCircleIcon, Doc01Icon, Search01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate, useQuery } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { useEffect, useState } from "react";

import { Ico, Loading, PageRow } from "../../../../shared/ui/bits.tsx";
import { ago, calendarDay, shortDay } from "../../../../shared/ui/dates.ts";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Face, useNames } from "../../../../shared/ui/names.tsx";
import { NewSpace } from "../../../../shared/ui/new-space.tsx";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { Stamp } from "../../../../shared/ui/stamp.tsx";
import { useWaiting, type WaitingLine } from "../../../../shared/ui/waiting.ts";
import { inWiki, pathOf, titleOf, useWiki } from "../../../../shared/ui/wiki.tsx";
import type { recentPages } from "../../queries/recent-pages.query.ts";
import type { searchPages } from "../../queries/search-pages.query.ts";

const SHOWN = 5;

function Results({ text, at }: { text: string; at: number }) {
  const wiki = useWiki();
  const found = useQuery<typeof searchPages>("pages.search", { text, limit: SHOWN });
  if (!found.data) return null;
  return (
    <div className="k-found" role="listbox" aria-label="Pages found">
      {found.data.length === 0 ? <p className="k-help">No page says that.</p> : null}
      {found.data.map(({ page: p, excerpt }, n) => (
        <Link key={p.id} className={n === at ? "fg-fmenu-i fg-on" : "fg-fmenu-i"} to={pathOf(p.id)}>
          <Ico i={Doc01Icon} />
          <span className="k-cut k-grow">
            <b>{titleOf(p)}</b> <span className="fg-faint">{excerpt}</span>
          </span>
          <span className="fg-faint k-wide">{wiki.space(p.spaceId)?.space.name}</span>
        </Link>
      ))}
    </div>
  );
}

function Find() {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div className="k-find">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const rows = event.currentTarget.parentElement!.querySelectorAll("a");
          const to = rows[Math.min(at, rows.length - 1)]?.getAttribute("href");
          if (to) navigate(to);
        }}
      >
        <Icon icon={Search01Icon} size={12} variant="mono" />
        <input
          value={text}
          placeholder="Find a page"
          aria-label="Find a page"
          onChange={(event) => {
            setText(event.target.value);
            setAt(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") return setText("");
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step === 0) return;
            event.preventDefault();
            setAt(Math.min(Math.max(at + step, 0), SHOWN - 1));
          }}
        />
      </form>
      {text.trim().length > 1 && asked.length > 1 ? (
        <Results key={asked} text={asked} at={at} />
      ) : null}
    </div>
  );
}

function Waiting({ line }: { line: WaitingLine }) {
  const names = useNames();
  const title = <b>{titleOf(line.page)}</b>;
  const who = names.first(line.actorId);
  const words = {
    read: (
      <>
        {who} asks you to read {title}
      </>
    ),
    approve: (
      <>
        {who} asks you to publish {title}
      </>
    ),
    verify: <>Is {title} still right?</>,
    mention: (
      <>
        {who} mentions you in {title}
      </>
    ),
    reply: (
      <>
        {who} answers you on {title}
      </>
    ),
    comment: (
      <>
        {who} comments {title}
      </>
    ),
    access: (
      <>
        {who} asks to open {title}
      </>
    ),
    shared: (
      <>
        {who} shares {title} with you
      </>
    ),
    approved: (
      <>
        {who} published {title}
      </>
    ),
    returned: (
      <>
        {who} sends {title} back
      </>
    ),
  }[line.kind];
  return (
    <Link className="fg-ap-row k-row" to={`/inbox?line=${encodeURIComponent(line.id)}`}>
      {line.actorId === null ? <Ico i={AlertCircleIcon} /> : <Face id={line.actorId} />}
      <span className="fg-ap-t k-plain">{words}</span>
      <span className="fg-ap-meta">
        {line.kind === "verify" ? (
          <Badge variant="plain" tone="warning">
            Since {shortDay(line.at)}
          </Badge>
        ) : line.dueOn ? (
          `By ${calendarDay(line.dueOn)}`
        ) : (
          ago(line.at)
        )}
      </span>
    </Link>
  );
}

function Home() {
  const wiki = useWiki();
  const names = useNames();
  const inbox = useWaiting();
  const recent = useKept<typeof recentPages>("pages.recent", { limit: 6 }, { live: "pages" });
  const [making, setMaking] = useState(false);
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const waiting = inbox.data ?? [];
  const count = (id: string) => wiki.pages.filter((p) => p.spaceId === id).length;
  if (!wiki.ready || !recent.data)
    return (
      <Shell title={<b>Home</b>}>
        <Loading />
      </Shell>
    );
  return (
    <Shell title={<b>Home</b>}>
      <div className="fg-ap-scroll">
        <div className="k-home">
          <h1 className="k-hello">{names.me ? `${hello}, ${names.first(names.me)}` : hello}</h1>
          <Find />
          {waiting.length > 0 ? (
            <section>
              <h2>Waiting for you</h2>
              {waiting.slice(0, 5).map((line) => (
                <Waiting key={line.id} line={line} />
              ))}
              {waiting.length > 5 ? (
                <Link className="k-more" to="/inbox">
                  {waiting.length - 5} more in the Inbox
                </Link>
              ) : null}
            </section>
          ) : null}
          {recent.data.length > 0 ? (
            <section>
              <h2>Recent</h2>
              {recent.data.map((p) => (
                <PageRow key={p.id} page={p} where />
              ))}
            </section>
          ) : null}
          <section>
            <h2>Spaces</h2>
            <div className="k-spaces">
              {wiki.spaces.map(({ space }) => (
                <Link key={space.id} className="k-space" to={`/s/${encodeURIComponent(space.id)}`}>
                  <Stamp id={space.stamp} size={48} />
                  <b className="k-cut">{space.name}</b>
                  <span>
                    {count(space.id)} {count(space.id) === 1 ? "page" : "pages"}
                  </span>
                </Link>
              ))}
            </div>
            {wiki.spaces.length === 0 ? (
              <p className="k-help k-first">
                A space holds the pages of one team or one subject. Make the first one, or write a
                page only you see.
              </p>
            ) : null}
            {wiki.spaces.length === 0 ? (
              <div className="k-first k-two">
                <Button size="sm" variant="primary" onClick={() => setMaking(true)}>
                  <Ico i={Add01Icon} />
                  New space
                </Button>
                <Button size="sm" onClick={() => wiki.write()}>
                  New page
                </Button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
      {making ? <NewSpace onClose={() => setMaking(false)} /> : null}
    </Shell>
  );
}

export const homePage = page(
  { name: "home", path: "/", title: "Knowledge", access: "read" },
  inWiki(Home),
);
