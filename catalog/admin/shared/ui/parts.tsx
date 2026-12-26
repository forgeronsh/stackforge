// The few layouts the pages share, on the components of the kit: a person, an app and its mark,
// a role changed in place, titled blocks of rows, and the panel of the record that is open.
import {
  Add01Icon,
  AiChat02Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  Database01Icon,
  GlobeIcon,
  Mail01Icon,
  UserCircleIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { useLauncher } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useEffect, useState, type ReactNode } from "react";

import {
  grantFrom,
  marketSlug,
  personName,
  roleName,
  rolesOf,
  valueOf,
  type AppView,
  type Grant,
} from "./org.ts";
import { permissionWords } from "./permission-words.ts";
import { STAMPS } from "./stamps.ts";

/* ---------------------------------------------------------------- people and apps */

/** An app's mark: the one it brings when it is installed, else its Stamp, else its letter. */
export function Mark({
  app,
  size = 20,
}: {
  app: { id?: string; app_id: string; name: string };
  size?: number;
}) {
  const own = useLauncher()?.apps.find((a) => a.id === app.id)?.icon;
  const icon = own ?? STAMPS[marketSlug(app.app_id)] ?? null;
  return <AppMark app={{ name: app.name, icon }} size={size} className="ad-mark" />;
}

/** A person with their address, unless the address is all we know of them. */
export function Person({ person }: { person: { name: string | null; email: string } }) {
  const name = personName(person);
  return (
    <span className="ad-name">
      <Avatar name={name} size={24} />
      <span className="ad-two">
        <b>{name}</b>
        {person.email === name || !person.email ? null : <small>{person.email}</small>}
      </span>
    </span>
  );
}

const LEVELS = {
  official: { label: "Official", tone: "info" },
  partner: { label: "Partner", tone: "violet" },
  developer: { label: "Developer", tone: "neutral" },
} as const;
/** Who vouches for a version. */
export const LevelBadge = ({ level }: { level: keyof typeof LEVELS }) => (
  <Badge variant="plain" dot tone={LEVELS[level].tone}>
    {LEVELS[level].label}
  </Badge>
);

const PERMISSION_ICONS: Array<[RegExp, IconDefinition]> = [
  [/^(email|sms|chat|notifications)\./, Mail01Icon],
  [/^(mcp|ai)\./, AiChat02Icon],
  [/^(directory|system\.members)/, UserCircleIcon],
  [/^(network|webhooks|connectors|system\.address)/, GlobeIcon],
];
/** What an app may do, one row per right with the reason its maker gives. */
export function Permissions({
  list,
}: {
  list: ReadonlyArray<{
    permission: string;
    level: string | null;
    why: string | null;
    change?: "new" | "widened" | "same";
  }>;
}) {
  return list.map((p) => (
    <Row
      key={p.permission}
      mark={
        <Icon
          icon={PERMISSION_ICONS.find(([is]) => is.test(p.permission))?.[1] ?? Database01Icon}
          size={12}
          variant="mono"
        />
      }
      title={permissionWords(p.permission)}
      text={p.why}
      end={
        p.change === "new" ? (
          <Badge tone="info">New</Badge>
        ) : p.change === "widened" ? (
          <Badge tone="info">Wider</Badge>
        ) : p.level === "sensitive" || p.level === "system" ? (
          <Badge variant="plain" dot tone="warning">
            Sensitive
          </Badge>
        ) : null
      }
    />
  ));
}

/* ---------------------------------------------------------------- controls */

/** Clicks inside stay inside: a control in a row that opens something. */
export const Still = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span
    className={className}
    onClick={(e) => e.stopPropagation()}
    onKeyDown={(e) => e.stopPropagation()}
  >
    {children}
  </span>
);

/** The value just chosen, shown at once: it follows the server's again as soon as that changes. */
export function useNow<T>(value: T): [T, (chosen: T, done: Promise<boolean>) => void] {
  const [now, setNow] = useState(value);
  const [from, setFrom] = useState(value);
  if (from !== value) {
    setFrom(value);
    setNow(value);
  }
  return [
    now,
    (chosen, done) => {
      setNow(chosen);
      void done.then((ok) => {
        if (!ok) setNow(value);
      });
    },
  ];
}

/** The role a team has in an app, changed in place. */
export function RolePick({
  app,
  grant,
  onChange,
  none,
  label,
}: {
  app: AppView;
  grant: Grant | null;
  onChange: (grant: Grant) => Promise<boolean>;
  /** What having no role is called here; without it, that choice is not offered. */
  none?: string;
  label: string;
}) {
  const [value, choose] = useNow(valueOf(grant) ?? "none");
  return (
    <Still className={value === "none" ? "ad-pick ad-pick-none" : "ad-pick"}>
      <SelectMenu
        label={label}
        size="sm"
        value={value}
        onChange={(next) => {
          if (next && next !== value && next !== "custom") choose(next, onChange(grantFrom(next)));
        }}
        options={[
          ...(none ? [{ value: "none", label: none }] : []),
          ...rolesOf(app).map((r) => ({ value: `role:${r.name}`, label: r.label })),
          ...(value === "custom" ? [{ value: "custom", label: roleName(app, grant) }] : []),
          { value: "all", label: "Full access" },
        ]}
      />
    </Still>
  );
}

/** The one primary action of a page that adds something. */
export const AddButton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <Button variant="primary" onClick={onClick}>
    <Icon icon={Add01Icon} size={12} variant="mono" />
    {children}
  </Button>
);

/** A question before what can't be undone. */
export function Confirm({
  title,
  text,
  action,
  onClose,
  onDone,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  onDone: () => void;
}) {
  return (
    <Dialog
      title={title}
      description={text}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onDone}>
            {action}
          </Button>
        </>
      }
    />
  );
}

/* ---------------------------------------------------------------- a page in one column */

/** A titled group of rows, told apart by space: no frame, no line. */
export function Block({
  title,
  about,
  end,
  children,
}: {
  title: string;
  about?: ReactNode;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ad-block">
      <header>
        <h2>{title}</h2>
        {end}
      </header>
      {about ? <p>{about}</p> : null}
      <div>{children}</div>
    </section>
  );
}
export function Row({
  mark,
  title,
  text,
  end,
  onClick,
}: {
  mark?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  end?: ReactNode;
  onClick?: () => void;
}) {
  const inner = (
    <>
      {mark ? <span className="ad-row-m">{mark}</span> : null}
      <span className="ad-row-t">
        <b>{title}</b>
        {text ? <small>{text}</small> : null}
      </span>
    </>
  );
  return (
    <div className="ad-row">
      {onClick ? (
        <button type="button" className="ad-row-b" onClick={onClick}>
          {inner}
        </button>
      ) : (
        <span className="ad-row-b">{inner}</span>
      )}
      {end ? <span className="ad-row-e">{end}</span> : null}
    </div>
  );
}

/* ---------------------------------------------------------------- the panel of a record */

/** The record that is open, beside its list: J and K go to the next ones, Esc closes. */
export function Panel({
  title,
  onClose,
  foot,
  ids = [],
  id = "",
  to,
  children,
}: {
  title: ReactNode;
  onClose: () => void;
  foot?: ReactNode;
  /** The records of the list in order, the one that is open, and how to open another. */
  ids?: ReadonlyArray<string>;
  id?: string;
  to?: (id: string) => void;
  children: ReactNode;
}) {
  const at = ids.indexOf(id);
  const before = ids[at - 1];
  const after = at < 0 ? undefined : ids[at + 1];
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const busy = document.querySelector('[role="dialog"], [role="listbox"], [role="menu"]');
      if (busy || e.metaKey || e.ctrlKey || /INPUT|TEXTAREA/.test((e.target as Element).tagName))
        return;
      if (e.key === "Escape") onClose();
      if (e.key === "j" && after) to?.(after);
      if (e.key === "k" && before) to?.(before);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  return (
    <aside className="ap-side" aria-label="Details">
      <div className="ap-bar">
        {title}
        <span className="ap-end">
          {to ? (
            <>
              <IconButton
                icon={ArrowUp01Icon}
                label="Previous (K)"
                size="sm"
                disabled={!before}
                onClick={() => before && to(before)}
              />
              <IconButton
                icon={ArrowDown01Icon}
                label="Next (J)"
                size="sm"
                disabled={!after}
                onClick={() => after && to(after)}
              />
            </>
          ) : null}
          <IconButton icon={Cancel01Icon} label="Close (Esc)" size="sm" onClick={onClose} />
        </span>
      </div>
      <div className="ap-d">{children}</div>
      {foot ? <footer className="ad-foot">{foot}</footer> : null}
    </aside>
  );
}
export const Part = ({
  title,
  end,
  children,
}: {
  title: string;
  end?: ReactNode;
  children: ReactNode;
}) => (
  <section className="ad-part">
    <header>
      <h3>{title}</h3>
      {end}
    </header>
    {children}
  </section>
);
export const Fact = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="ad-fact">
    <span>{k}</span>
    <span>{children}</span>
  </div>
);
