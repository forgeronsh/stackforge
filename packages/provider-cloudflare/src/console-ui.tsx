/**
 * What the console's pages are drawn with: the components of the Forgeron kit as installed in
 * `packages/ui` (`@stackforge/ui`), rendered on the server to HTML, and the few pieces below that
 * compose them. Each piece exists once: a page never draws its own line, frame or heading, so two
 * separators can never follow each other.
 */
import {
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Copy01Icon,
  type IconDefinition,
} from "@forgeron/icons";
import type { Deploy } from "@stackforge/contracts/deploy";
import { Alert } from "@stackforge/ui/alert";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge, type BadgeTone } from "@stackforge/ui/badge";
import { Button, type ButtonProps } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@stackforge/ui/table";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { relative, stampOf } from "./console-facts.ts";
import type { ConsoleOrganization, Message } from "./console-model.ts";
import { Stamp, type StampName } from "./stamps.tsx";

/** A React tree as an HTML string, with its doctype. */
export const doc = (tree: ReactNode): string => `<!doctype html>${renderToStaticMarkup(tree)}`;

export const Mono = ({ children }: { children: ReactNode }) => (
  <span className="fg-mono">{children}</span>
);

/** An icon of the kit at the size of a line of text. */
export const Ic = ({ icon }: { icon: IconDefinition }) => (
  <Icon icon={icon} size={12} variant="mono" />
);

/** The column of a page: `narrow` for reading and settings, else wide enough for tables. */
export const Page = ({ children, narrow }: { children: ReactNode; narrow?: boolean }) => (
  <div className={narrow === true ? "fc-page fc-narrow" : "fc-page"}>{children}</div>
);

/** A titled group: its title, one line at most, one action at most, then its content. */
export function Sect({
  title,
  line,
  action,
  children,
}: {
  title: string;
  line?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="fc-sect">
      <header>
        <h2>{title}</h2>
        {action === undefined ? null : <span className="fc-end">{action}</span>}
        {line === undefined ? null : <p>{line}</p>}
      </header>
      {children}
    </section>
  );
}

/** A link to another page of the console. */
export const More = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="fc-more" href={href}>
    {children}
    <Ic icon={ArrowRight01Icon} />
  </a>
);

/** A link that leaves the console. */
export const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="fc-more" href={href}>
    {children}
    <Ic icon={ArrowUpRight01Icon} />
  </a>
);

/** A small key that leads somewhere. */
export const LinkKey = ({
  href,
  variant,
  children,
}: {
  href: string;
  variant?: ButtonProps["variant"];
  children: ReactNode;
}) => (
  <Button href={href} size="sm" {...(variant === undefined ? {} : { variant })}>
    {children}
  </Button>
);

export const Hidden = ({ fields }: { fields: Record<string, string> }) => (
  <>
    {Object.entries(fields).map(([name, value]) => (
      <input key={name} type="hidden" name={name} value={value} />
    ))}
  </>
);

/** A small form of one key, posting to `action`. */
export function Post({
  action,
  fields = {},
  variant = "secondary",
  size = "sm",
  children,
}: {
  action: string;
  fields?: Record<string, string>;
  variant?: NonNullable<ButtonProps["variant"]>;
  size?: NonNullable<ButtonProps["size"]>;
  children: ReactNode;
}) {
  return (
    <form method="post" action={action}>
      <Hidden fields={fields} />
      <Button type="submit" size={size} variant={variant}>
        {children}
      </Button>
    </form>
  );
}

/** One line per item, told apart by the ground under the pointer. */
export const List = ({ children }: { children: ReactNode }) => (
  <div className="fc-list">{children}</div>
);

/** An item: its mark, its name, a line under it, a detail and what one does with it. */
export function Line({
  href,
  mark,
  title,
  sub,
  meta,
  end,
  done,
}: {
  /** Where the whole line leads. */
  href?: string;
  mark?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  meta?: ReactNode;
  end?: ReactNode;
  /** Nothing left to do about it: said quietly. */
  done?: boolean;
}) {
  const className = done === true ? "fc-line fc-done" : "fc-line";
  const body = (
    <>
      {mark === undefined ? null : <span className="fc-mark">{mark}</span>}
      <span className="fc-line-t">
        <b>{title}</b>
        {sub === undefined ? null : <span>{sub}</span>}
      </span>
      {meta === undefined ? null : <span className="fc-line-m">{meta}</span>}
      {end === undefined ? null : <span className="fc-line-e">{end}</span>}
    </>
  );
  return href === undefined ? (
    <div className={className}>{body}</div>
  ) : (
    <a className={className} href={href}>
      {body}
    </a>
  );
}

/** One setting: its name, what it does, one control. */
export const Setting = ({
  label,
  help,
  children,
}: {
  label: string;
  help?: ReactNode;
  children: ReactNode;
}) => (
  <div className="fc-set">
    <div>
      <b>{label}</b>
      {help === undefined ? null : <p>{help}</p>}
    </div>
    <span className="fc-set-c">{children}</span>
  </div>
);

export type Fact = [name: string, value: ReactNode];

/** Name and value pairs of a side panel or a box. */
export const Facts = ({ items }: { items: Fact[] }) => (
  <dl className="fc-facts">
    {items.map(([k, v], i) => (
      <div key={`${k}${i}`}>
        <dt>{k}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);

/** A value to take away, with its key: the key shows once the page's script can copy. */
export const Copy = ({ value, text = value }: { value: string; text?: string }) => (
  <span className="fc-copy">
    <span className="fg-mono">{text}</span>
    <IconButton
      type="button"
      size="sm"
      icon={Copy01Icon}
      label={`Copy ${text}`}
      data-copy={value}
      hidden
    />
  </span>
);

/** A page or a group with nothing in it: a Stamp, what it is for, one thing to do at most. */
export const Empty = ({
  stamp = "nothing-here",
  title,
  text,
  action,
}: {
  stamp?: StampName;
  title: string;
  text: ReactNode;
  action?: ReactNode;
}) => (
  <div className="fc-empty">
    <Stamp name={stamp} size={72} />
    <h2>{title}</h2>
    <p>{text}</p>
    {action}
  </div>
);

/** What a form answered, on top of its page. */
export const Said = ({ message }: { message: Message | undefined }) =>
  message?.error !== undefined ? (
    <Alert tone="danger">{message.error}</Alert>
  ) : message?.done !== undefined ? (
    <Alert tone="success">{message.done}</Alert>
  ) : null;

/** The views of a page, beside its title in the bar: links, so each has its address. */
export const Pills = ({
  label,
  items,
}: {
  label: string;
  items: { href: string; label: string; on: boolean }[];
}) => (
  <nav className="fg-pills" aria-label={label}>
    {items.map((i) => (
      <a
        key={i.href}
        href={i.href}
        className={i.on ? "fg-pill fg-on" : "fg-pill"}
        {...(i.on ? { "aria-current": "page" as const } : {})}
      >
        {i.label}
      </a>
    ))}
  </nav>
);

/** A moment: how long ago, or its date (written in UTC, in the person's own time by the script). */
export function When({ at, now }: { at: number | string; now?: number }) {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return null;
  const date = stampOf(time.getTime());
  return now === undefined ? (
    <time dateTime={time.toISOString()} data-local="">
      {date}
    </time>
  ) : (
    <time dateTime={time.toISOString()} title={`${date} UTC`}>
      {relative(time.getTime(), now)}
    </time>
  );
}

/** A state in a word and a dot, never boxed. */
export const State = ({ tone, children }: { tone: BadgeTone; children: ReactNode }) => (
  <Badge tone={tone} variant="plain" dot>
    {children}
  </Badge>
);

const DEPLOY_STATES: Record<Deploy["state"], [BadgeTone | null, string]> = {
  live: ["success", "Live"],
  failed: ["danger", "Failed"],
  cancelled: [null, "Cancelled"],
  superseded: [null, "Replaced"],
  uploading: ["info", "Uploading"],
  queued: ["info", "Queued"],
  building: ["info", "Building"],
  installing: ["info", "Installing"],
  "waiting-seal": ["warning", "Waiting for its seal"],
  "waiting-confirmation": ["warning", "Waiting for a confirmation"],
  "waiting-approval": ["warning", "Waiting for approval"],
};

/** Where an app is: paused, live in a version, or not live yet. */
export const Running = ({
  app,
}: {
  app: { live: boolean; version: string | null; paused?: object };
}) =>
  app.paused !== undefined ? (
    <State tone="warning">Paused</State>
  ) : app.live ? (
    <span className="fg-mono fg-muted">{app.version}</span>
  ) : (
    <span className="fg-faint">Not live</span>
  );

/** Where a build is. */
export function BuildState({ state }: { state: Deploy["state"] }) {
  const [tone, label] = DEPLOY_STATES[state];
  return tone === null ? (
    <span className="fg-faint">{label}</span>
  ) : (
    <State tone={tone}>{label}</State>
  );
}

export interface Column {
  label: string;
  /** A figure: on the right, its digits aligned. */
  end?: boolean;
  /** Left out on a phone. */
  wide?: boolean;
}

/** A table whose first cell names the row, and opens it when it has an `href`. */
export function Rows({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: Column[];
  rows: { key: string; href?: string; mark?: ReactNode; name: ReactNode; cells: ReactNode[] }[];
}) {
  const look = (c: Column | undefined) => ({
    className: [c?.end === true ? "fc-r" : "", c?.wide === true ? "fc-wide-only" : ""]
      .join(" ")
      .trim(),
  });
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          {columns.map((c, i) => (
            <TableHead key={i} {...look(c)}>
              {c.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>
              <span className="fc-cell">
                {r.mark}
                {r.href === undefined ? (
                  r.name
                ) : (
                  <a className="fc-open" href={r.href}>
                    {r.name}
                  </a>
                )}
              </span>
            </TableCell>
            {r.cells.map((cell, i) => (
              <TableCell key={i} {...look(columns[i + 1])}>
                {cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** An Organization's avatar: its own icon where it set one, its letters otherwise. */
export const OrgAvatar = ({
  org,
  size = 20,
}: {
  org: Pick<ConsoleOrganization, "handle" | "name" | "icon">;
  size?: number;
}) => (
  <Avatar
    name={org.name}
    size={size}
    variant="ink"
    {...(org.icon === true ? { src: `/orgs/${org.handle}/icon` } : {})}
  />
);
