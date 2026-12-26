// The search of every app: a glass beside the app's name (or Cmd or Ctrl K) opens one window that
// looks in all the apps the person may open, the one they are in first. It draws results and
// knows no data: the app hands it the search of `@stackforge/sdk/pages` (`searchApps`).
import { Search01Icon, type IconDefinition } from "@forgeron/icons";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { AppMark } from "../forgeron/blocks/workspace.tsx";
import { Button } from "../forgeron/button.tsx";
import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../forgeron/command.tsx";
import { StatusGlyph, type StatusKind } from "../forgeron/glyphs.tsx";
import { Icon } from "../forgeron/icon.tsx";
import { IconButton } from "../forgeron/identity.tsx";
import { Kbd } from "../forgeron/marks.tsx";
import { marked } from "./words.ts";
import "./search.css";

export interface SearchableApp {
  id: string;
  name: string;
  url: string;
  icon?: string | null;
}

export interface SearchHit {
  title: string;
  /** Its page in its app, and that page's whole address. */
  path: string;
  url: string;
  excerpt?: string | undefined;
  detail?: string | undefined;
  status?: StatusKind | undefined;
  approximate?: boolean | undefined;
}

export interface SearchAnswer {
  app: string;
  hits: SearchHit[];
  more: boolean;
  failed: boolean;
}

/** Something the app can do from the window: "New issue", "Go to Inbox". */
export interface SearchCommand {
  id: string;
  label: string;
  icon?: IconDefinition;
  /** The keys that do it without the window: `["C"]`. */
  shortcut?: readonly string[];
  run: () => void;
}

export interface AppSearchProps {
  /** The apps the person may open (the launcher's). */
  apps: ReadonlyArray<SearchableApp>;
  /** The app the page belongs to; its results come first. */
  current?: string;
  /** Looks for `text` in every app, and hands over each app's results as they come. */
  search: (
    text: string,
    options: {
      limit: number;
      signal: AbortSignal;
      onApps: (apps: string[]) => void;
      onAnswer: (answer: SearchAnswer) => void;
    },
  ) => Promise<void>;
  /** Opens a page of the current app without reloading. */
  navigate?: (path: string) => void;
  commands?: ReadonlyArray<SearchCommand>;
}

/** Results asked of each app, and those shown while every app is. */
const ASKED = 20;
const SHOWN = 3;
/** The app's commands shown before anything is typed; the others are found by their name. */
const OFFERED = 4;
/** How long after the last key the search leaves. */
const PAUSE_MS = 120;

interface Found {
  /** What the answers are for. */
  text: string;
  answers: Record<string, SearchAnswer>;
  /** The apps asked; null until the platform says. */
  asked: string[] | null;
  state: "looking" | "done" | "failed";
}
const NOTHING: Found = { text: "", answers: {}, asked: null, state: "done" };

/** The answers to `text`, app by app; the last ones stay until the new ones come. */
function useFound(text: string, search: AppSearchProps["search"]): Found {
  const [found, setFound] = useState<Found>(NOTHING);
  useEffect(() => {
    if (text === "") {
      setFound(NOTHING);
      return;
    }
    const stop = new AbortController();
    const change = (next: (was: Found) => Found) => {
      if (!stop.signal.aborted) setFound(next);
    };
    change((was) => ({ ...was, state: "looking" }));
    const timer = setTimeout(() => {
      const fresh = (was: Found): Found =>
        was.text === text ? was : { text, answers: {}, asked: null, state: "looking" };
      search(text, {
        limit: ASKED,
        signal: stop.signal,
        onApps: (asked) =>
          change((was) => (asked.length === 0 ? { ...fresh(was), asked } : { ...was, asked })),
        onAnswer: (answer) =>
          change((was) => {
            const now = fresh(was);
            return {
              ...now,
              asked: was.asked,
              answers: { ...now.answers, [answer.app]: answer },
            };
          }),
      }).then(
        () => change((was) => ({ ...fresh(was), asked: was.asked, state: "done" })),
        () => change(() => ({ ...NOTHING, text, state: "failed" })),
      );
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [text, search]);
  return found;
}

function Marked(props: { text: string; typed: string; approximate: boolean }) {
  return marked(props.text, props.typed, props.approximate).map((piece, i) =>
    piece.hit ? <mark key={i}>{piece.text}</mark> : piece.text,
  );
}

/** The glass, and the window it opens. */
export function AppSearch(props: AppSearchProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      if (event.altKey || event.shiftKey) return;
      event.preventDefault();
      setOpen((was) => !was);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <>
      <IconButton
        icon={Search01Icon}
        label="Search"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => {
          // On a phone the glass is in the shell's drawer, which only Escape or a link closes:
          // a result must not open behind it.
          if (document.querySelector('[data-drawer="open"]')) {
            document.body.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            );
          }
          setOpen(true);
        }}
      />
      <SearchWindow {...props} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The window alone, for a page that opens it from something else than the glass. */
export function SearchWindow(
  props: AppSearchProps & { open: boolean; onOpenChange: (open: boolean) => void },
) {
  const { apps, current, open, onOpenChange, commands = [] } = props;
  const [typed, setTyped] = useState("");
  const [scope, setScope] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setTyped("");
    setScope(null);
  }, [open]);

  const text = typed.trim().slice(0, 200);
  const found = useFound(open ? text : "", props.search);
  // The app the person is in, then the others as the launcher lists them: an answer that comes
  // late never moves the ones already there.
  const ordered = useMemo(
    () => [...apps].sort((a, b) => Number(b.id === current) - Number(a.id === current)),
    [apps, current],
  );
  const others = ordered.filter((app) => app.id !== current);
  const answers = ordered.flatMap((app) => {
    const answer = found.answers[app.id];
    return answer === undefined ? [] : [{ ...answer, app }];
  });
  // What takes a mistake to find shows only while nothing is written exactly.
  const exact = answers.some((a) => a.hits.some((hit) => !hit.approximate));
  const groups = answers
    .map((a) => ({ ...a, hits: exact ? a.hits.filter((hit) => !hit.approximate) : a.hits }))
    .filter((a) => a.hits.length > 0);
  const shown = scope === null ? groups : groups.filter((g) => g.app.id === scope);
  const silent = answers.filter((a) => a.failed && (scope === null || a.app.id === scope));
  const scopes = ordered.filter((app) => found.asked?.includes(app.id));
  const scoped = apps.find((app) => app.id === scope);
  const low = text.toLowerCase();
  const doing =
    text === ""
      ? commands.slice(0, OFFERED)
      : commands.filter((c) => scope === null && c.label.toLowerCase().includes(low));
  const settled = text !== "" && found.text === text && found.state !== "looking";
  const none = settled && shown.length === 0 && doing.length === 0;

  const close = () => onOpenChange(false);
  const go = (app: SearchableApp, hit: SearchHit) => {
    close();
    if (app.id === current && props.navigate) props.navigate(hit.path);
    else window.location.assign(hit.url);
  };
  const row = (app: SearchableApp, hit: SearchHit) => (
    <CommandItem
      key={hit.url}
      value={hit.url}
      className="sf-find-row"
      onSelect={() => go(app, hit)}
    >
      <span className="sf-find-mark">
        {hit.status ? (
          <StatusGlyph status={hit.status} size={12} />
        ) : (
          <AppMark app={app} size={20} />
        )}
      </span>
      <span className="sf-find-text">
        <b>
          <Marked text={hit.title} typed={found.text} approximate={hit.approximate ?? false} />
        </b>
        {hit.excerpt ? (
          <span>
            <Marked text={hit.excerpt} typed={found.text} approximate={hit.approximate ?? false} />
          </span>
        ) : null}
      </span>
      {hit.detail ? <span className="sf-find-end">{hit.detail}</span> : null}
    </CommandItem>
  );
  const actions = doing.length ? (
    <CommandGroup heading={`In ${apps.find((app) => app.id === current)?.name ?? "this app"}`}>
      {doing.map((command) => (
        <CommandItem
          key={command.id}
          value={command.id}
          className="sf-find-row"
          onSelect={() => {
            close();
            command.run();
          }}
        >
          <span className="sf-find-mark">
            {command.icon ? <Icon icon={command.icon} size={14} variant="mono" /> : null}
          </span>
          <span className="sf-find-text">
            <b>{command.label}</b>
          </span>
          {command.shortcut ? (
            <span className="sf-find-keys">
              {command.shortcut.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  ) : null;

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Find something in your apps"
      shouldFilter={false}
      className="sf-find"
      commandProps={{
        "aria-busy": found.state === "looking",
        onKeyDown: (event) => {
          // Tab in the field goes from one app to the next.
          const field = event.target instanceof HTMLInputElement;
          if (event.key !== "Tab" || event.shiftKey || !field || scopes.length === 0) return;
          const ring = [null, ...scopes.map((app) => app.id)];
          setScope(ring[(ring.indexOf(scope) + 1) % ring.length] ?? null);
          event.preventDefault();
        },
      }}
    >
      <CommandInput
        value={typed}
        onValueChange={setTyped}
        maxLength={200}
        placeholder={scoped ? `Search in ${scoped.name}` : "Search in your apps"}
        end={
          <>
            {typed ? (
              <button type="button" className="sf-find-key" onClick={() => setTyped("")}>
                Clear
              </button>
            ) : (
              <span className="sf-find-esc">
                <Kbd>esc</Kbd>
              </span>
            )}
            <button type="button" className="sf-find-key sf-find-close" onClick={close}>
              Close
            </button>
          </>
        }
      />
      {text !== "" && scopes.length > 1 ? (
        <div className="sf-find-apps" role="group" aria-label="Where to search">
          <Scope on={scope === null} onClick={() => setScope(null)}>
            All
          </Scope>
          {scopes.map((app) => {
            const group = groups.find((g) => g.app.id === app.id);
            return (
              <Scope key={app.id} on={scope === app.id} onClick={() => setScope(app.id)}>
                <AppMark app={app} size={18} />
                {app.name}
                {group ? (
                  <i>
                    {group.hits.length}
                    {group.more ? "+" : ""}
                  </i>
                ) : null}
              </Scope>
            );
          })}
        </div>
      ) : null}
      <CommandList className="sf-find-list">
        {text === "" ? (
          <>
            {actions}
            {others.length > 0 ? (
              <CommandGroup heading="Your apps">
                {others.map((app) => (
                  <CommandItem
                    key={app.id}
                    value={app.id}
                    className="sf-find-row"
                    onSelect={() => {
                      close();
                      window.location.assign(app.url);
                    }}
                  >
                    <span className="sf-find-mark">
                      <AppMark app={app} size={20} />
                    </span>
                    <span className="sf-find-text">
                      <b>{app.name}</b>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </>
        ) : (
          <>
            {!exact && shown.length > 0 && settled ? (
              <p className="sf-find-note">
                Nothing is written exactly “{found.text}”. These come close.
              </p>
            ) : null}
            {shown.map(({ app, hits }) => (
              <CommandGroup
                key={app.id}
                heading={
                  <span className="sf-find-head">
                    {app.name}
                    {scope === null && hits.length > SHOWN ? (
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setScope(app.id)}
                      >
                        See all
                      </button>
                    ) : null}
                  </span>
                }
              >
                {(scope === null ? hits.slice(0, SHOWN) : hits).map((hit) => row(app, hit))}
              </CommandGroup>
            ))}
            {actions}
            {none && found.state === "failed" ? (
              <div className="sf-find-none">
                <b>The search did not answer</b>
                <p>Try again in a moment.</p>
              </div>
            ) : none && silent.length === 0 ? (
              <div className="sf-find-none">
                <b>Nothing for “{text}”</b>
                <p>
                  {scoped
                    ? `Nothing in ${scoped.name}. It may be in another app.`
                    : "Try another word, or fewer words."}
                </p>
                {scoped ? <Button onClick={() => setScope(null)}>Search everywhere</Button> : null}
              </div>
            ) : null}
            {settled && silent.length > 0 ? (
              <p className="sf-find-note">
                {silent.map((a) => a.app.name).join(", ")} did not answer. Try again in a moment.
              </p>
            ) : null}
          </>
        )}
      </CommandList>
      <footer className="sf-find-foot">
        <span>
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> Move
        </span>
        <span>
          <Kbd>↵</Kbd> Open
        </span>
        {scopes.length > 1 && text !== "" ? (
          <span>
            <Kbd>tab</Kbd> Next app
          </span>
        ) : null}
        <span className="sf-find-foot-end">You only see what you can open</span>
      </footer>
    </CommandDialog>
  );
}

function Scope(props: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
