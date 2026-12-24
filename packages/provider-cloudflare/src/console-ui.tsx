/**
 * What the console's pages are drawn with: the components of the Forgeron kit as installed in
 * `packages/ui` (`@stackforge/ui`), rendered on the server to HTML. A few small pieces below
 * compose them the way the kit's gallery does (a stat, a table in a frame, a form of one key); the
 * kit has no component of its own for those.
 */
import { Alert } from "@stackforge/ui/alert";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge, type BadgeTone } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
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

import { Stamp, type StampName } from "./stamps.tsx";

/**
 * What the console lays out that the kit has no class for: the grids of figures and facts and the
 * list under an empty state. Layout only, in the kit's tokens.
 */
export const CONSOLE_LAYOUT = `.fg-members a:not([data-slot]),.fg-ws-switch,.fg-ws-acct,.fg-ws-crumbs a{text-decoration:none;color:inherit}.fg-members a:not([data-slot]):hover,.fg-ws-crumbs a:hover{text-decoration:underline}.fg-b-row>select{width:auto;flex:none}.fg-b-row>.fg-grow{flex:1;min-width:0}.fc-stats{display:flex;flex-wrap:wrap;gap:var(--space-4) 56px}.fc-stats .fg-stat{padding:0;border:0;background:none;box-shadow:none}a.fg-stat{display:block;text-decoration:none;color:inherit}a.fg-stat:hover .fg-stat-hint{text-decoration:underline}.fc-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:var(--space-4) var(--space-6);padding:var(--space-4)}.fc-fact{display:flex;flex-direction:column;gap:2px;min-width:0}.fc-fact>span:first-child{color:var(--ink-muted);font-size:12px}.fc-empty{display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-3);max-width:52ch;padding:var(--space-4) 0}.fc-empty>*{margin:0}.fc-soon{align-self:stretch;margin:0;padding:0;list-style:none}.fc-soon li{padding:var(--space-2) 0;border-bottom:1px solid var(--line)}.fc-soon li:last-child{border-bottom:0}.fc-stamp{flex:none;filter:drop-shadow(0 1px 2px rgb(0 0 0 / .2))}.fc-split{display:flex;align-items:baseline;justify-content:space-between;gap:var(--space-3)}.fc-head{display:flex;align-items:center;gap:var(--space-3)}.fc-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;color:var(--ink-muted)}.fc-log{margin:0;padding:var(--space-3) var(--space-4);border-top:1px solid var(--line);background:var(--bg-sunk);font:12.5px/20px var(--font-mono);white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto}.fc-log .err{color:var(--danger)}.fc-log .at{color:var(--ink-dim);margin-right:var(--space-3)}.fc-find{padding:var(--space-3) var(--space-4);border-top:1px solid var(--line);font-size:13px}.fc-step>summary,.fc-step-row{display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-4)}.fc-step>summary{cursor:pointer;list-style:none}.fc-step>summary::-webkit-details-marker{display:none}.fc-step-n{flex:1;font-weight:500}.fc-step-t{color:var(--ink-dim);font-family:var(--font-mono);font-size:12.5px}.fc-steps{display:flex;flex-direction:column}.fc-steps>*+*{border-top:1px solid var(--line)}.fc-todo{display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) var(--space-4)}.fc-todo>div{flex:1;min-width:0}.fc-todo-n{width:20px;color:var(--ink-dim)}.fc-fieldset{border:0;padding:0;margin:0 0 var(--space-4)}.fc-fieldset .fg-check{padding:6px 0;align-items:flex-start}.fc-finish{display:grid;gap:var(--space-3);padding:var(--space-4)}.fc-finish form{margin:0}.fc-finish-list{display:grid;margin:0;padding:0;list-style:none}.fc-finish-list li{display:flex;align-items:center;gap:var(--space-2);min-height:40px;border-top:1px solid var(--line)}.fc-finish-t{flex:1}.fc-finish-done{color:var(--ink-dim)}.fc-finish-done .fg-icon{color:var(--success)}.fc-build>*+*{margin-top:var(--space-3)}.fc-flag{display:inline-block;border:1px solid var(--line-2);image-rendering:pixelated;vertical-align:middle}a.fg-tab{text-decoration:none}a.fg-tab[aria-current=page]{color:var(--ink);border-bottom-color:var(--ink)}.fc-page{display:grid;gap:var(--space-4);min-width:0}.fc-stack{display:grid;gap:var(--space-4);min-width:0}.fc-stack-s{display:grid;gap:var(--space-3);min-width:0}.fc-inline{display:inline-flex;align-items:center;gap:var(--space-2)}.fc-end{justify-content:flex-end}.fc-map{border:1px dashed var(--line-2);border-radius:var(--r3);background:var(--bg-sunk)}.fc-map-h{display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);padding:var(--space-3) var(--space-4);border-bottom:1px dashed var(--line-2)}.fc-other{display:inline-flex;align-items:center;gap:6px;font-size:12px}.fc-map-g{display:grid;grid-template-columns:minmax(0,1fr) 20px minmax(0,1.15fr) 20px minmax(0,1fr);gap:var(--space-2);padding:var(--space-4);align-items:start}.fc-col{display:grid;gap:var(--space-2);min-width:0}.fc-col-t{font:500 11px/16px var(--font-mono);text-transform:uppercase;letter-spacing:.04em}.fc-arrow{display:grid;place-items:center;align-self:center;color:var(--ink-dim)}.fc-node{display:grid;gap:6px;padding:var(--space-3);min-width:0;color:inherit;text-decoration:none}.fc-node-h{display:flex;align-items:center;gap:var(--space-2);min-width:0}.fc-node-h b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.fc-node-sub{font-size:12px;line-height:16px}.fc-node-rows{display:grid;gap:4px}.fc-row{display:flex;justify-content:space-between;gap:var(--space-3);font-size:12.5px;line-height:18px}.fc-row>span:last-child{text-align:right;min-width:0;overflow-wrap:anywhere}.fc-node-soon{border-style:dashed;box-shadow:none;background:transparent}.fc-click:hover{border-color:var(--ink-muted)}.fc-click:focus-visible{outline:2px solid var(--ink);outline-offset:2px}.fc-on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink)}.fc-unused{padding:var(--space-2) var(--space-1);font-size:12px;line-height:18px}.fc-unused b{font-weight:500}.fc-facts6{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:var(--space-4);padding:var(--space-4)}.fc-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:var(--space-4);align-items:start}.fc-two-b{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr)}.fc-res{display:grid}.fc-res-row{display:grid;grid-template-columns:16px minmax(0,1fr) auto auto;align-items:center;gap:var(--space-3);padding:var(--space-2) 0;border-top:1px solid var(--line)}.fc-res-row:first-child{border-top:0}.fc-pick .fc-row{font-size:13px;padding:4px 0;border-top:1px solid var(--line)}.fc-pick .fc-row:first-child{border-top:0}.fc-soon-card{border-style:dashed;box-shadow:none}.fc-ver{font-size:15px;font-weight:400}.fc-ver-row{display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);padding:var(--space-2) 0;border-top:1px solid var(--line)}.fc-ver-row:first-child{border-top:0}.fc-sub{margin:0;color:var(--ink-muted)}@media (max-width:1100px){.fc-map-g{grid-template-columns:minmax(0,1fr)}.fc-arrow{transform:rotate(90deg)}.fc-two,.fc-two-b{grid-template-columns:minmax(0,1fr)}}.fg-ws-scroll .fg-members{padding-bottom:var(--space-12)}.fg-ws-scroll .fg-members-in{gap:var(--space-6)}.fc-ident{display:flex;align-items:center;gap:var(--space-4)}.fc-ident h2{margin:0}.fc-list{display:grid;margin:0;padding:0;list-style:none}.fc-list>li{display:flex;align-items:center;gap:var(--space-3);min-height:48px;border-bottom:1px solid var(--line)}.fc-list>li:last-child{border-bottom:0}.fc-list form{margin:0}.fc-list-main{display:flex;flex:1;flex-direction:column;min-width:0;overflow-wrap:anywhere}.fc-list-main a{color:inherit;font-weight:500;text-decoration:none}.fc-list-main a:hover{text-decoration:underline}.fc-list-main>span{color:var(--ink-muted);font-size:13px}.fc-sec-head{display:flex;align-items:center;justify-content:space-between;gap:var(--space-3)}.fc-sec-head h3{margin:0}.fg-frame:has(>.fc-facts){border:0;background:none;box-shadow:none}.fg-frame>.fc-facts{padding:0}.fc-switch-pop[popover]{position:fixed;inset:46px auto auto 8px;margin:0;width:260px;max-height:calc(100dvh - 60px);overflow:auto}.fc-switch-pop:not(:popover-open){display:none}.fc-switch-pop a{display:flex;align-items:center;gap:var(--space-2);min-height:34px;padding:0 var(--space-2);border-radius:var(--r2);color:inherit;text-decoration:none}.fc-switch-pop a:hover,.fc-switch-pop a[aria-current]{background:var(--fill-2)}`;

/** A React tree as an HTML string, with its doctype. */
export const doc = (tree: ReactNode): string => `<!doctype html>${renderToStaticMarkup(tree)}`;

export type Tone = "green" | "amber" | "gray" | "red" | "blue";
const TONES: Record<Tone, BadgeTone> = {
  green: "success",
  amber: "warning",
  gray: "neutral",
  red: "danger",
  blue: "info",
};

/** The kit's tag: a word in its own hue, with a dot when it says a state. */
export function Tag({
  tone = "gray",
  dot,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  children: ReactNode;
}) {
  return (
    <Badge tone={TONES[tone]} {...(dot ? { dot: true } : {})}>
      {children}
    </Badge>
  );
}

/** A small form of one key, posting to `action`. */
export function Post({
  action,
  label,
  fields = {},
  variant = "ghost",
}: {
  action: string;
  label: string;
  fields?: Record<string, string>;
  variant?: "secondary" | "ghost" | "primary";
}) {
  return (
    <form method="post" action={action}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Button type="submit" size="sm" variant={variant}>
        {label}
      </Button>
    </form>
  );
}

/** A link drawn as one of the kit's keys. */
export function LinkKey({
  href,
  variant = "secondary",
  children,
}: {
  href: string;
  variant?: "primary" | "secondary" | "ghost";
  children: ReactNode;
}) {
  return (
    <Button href={href} size="sm" variant={variant}>
      {children}
    </Button>
  );
}

/** The kit's table, in a frame. Each row is a list of cells. */
export function Grid({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="fg-frame">
      <Table>
        <TableHeader>
          <TableRow>
            {head.map((h, i) => (
              <TableHead key={i}>{h}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, r) => (
            <TableRow key={r}>
              {row.map((cell, c) => (
                <TableCell key={c}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * A page or a section with nothing in it yet: a Stamp, what it is for, and an optional list of
 * what will be there. No frame around it.
 */
export function Empty({
  title,
  text,
  action,
  holds = [],
  stamp = "nothing-here",
}: {
  title: ReactNode;
  text: ReactNode;
  action?: ReactNode;
  holds?: ReactNode[];
  stamp?: StampName;
}) {
  return (
    <div className="fc-empty">
      <Stamp name={stamp} size={56} />
      <h3 className="fg-b-h3">{title}</h3>
      <p className="fg-muted">{text}</p>
      {holds.length === 0 ? null : (
        <ul className="fc-soon">
          {holds.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
      )}
      {action}
    </div>
  );
}

/** A heading of a section and its line. */
export function Heading({
  title,
  line,
  level = 3,
}: {
  title: ReactNode;
  line?: ReactNode;
  level?: 2 | 3;
}) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="fg-b-col">
      <H className={level === 2 ? "fg-b-h2" : "fg-b-h3"}>{title}</H>
      {line === undefined ? null : <p className="fg-muted">{line}</p>}
    </div>
  );
}

/** The kit's alert, in the console's four hues. */
export function Notice({
  tone,
  children,
}: {
  tone: "blue" | "amber" | "green" | "red";
  children: ReactNode;
}) {
  const kit = { blue: "info", amber: "warning", green: "success", red: "danger" } as const;
  return <Alert tone={kit[tone]}>{children}</Alert>;
}

/** A person: their avatar, their name, a line under it. */
export function Who({ name, line }: { name: string; line: string }) {
  return (
    <div className="fg-b-row">
      <Avatar name={name} size={22} />
      <div className="fg-members-who">
        <span>{name}</span>
        <span>{line}</span>
      </div>
    </div>
  );
}

/** A label, a figure, a line; a link when it leads somewhere (the kit's `fg-stat` atom). */
export function Stat({
  label,
  value,
  hint,
  href,
}: {
  label: string;
  value: string;
  hint: ReactNode;
  href?: string;
}) {
  const inner = (
    <>
      <p className="fg-stat-label">{label}</p>
      <p className="fg-stat-value">{value}</p>
      <p className="fg-stat-hint">{hint}</p>
    </>
  );
  return href === undefined ? (
    <div data-slot="stat" className="fg-stat">
      {inner}
    </div>
  ) : (
    <a data-slot="stat" className="fg-stat" href={href}>
      {inner}
    </a>
  );
}

export function Stats({ children }: { children: ReactNode }) {
  return <div className="fc-stats">{children}</div>;
}

/** Name and value pairs in a frame. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="fg-frame">
      <div className="fc-facts">
        {items.map(([k, v]) => (
          <div key={k} className="fc-fact">
            <span>{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export const Faint = ({ children }: { children: ReactNode }) => (
  <span className="fg-faint">{children}</span>
);
export const Mono = ({ children }: { children: ReactNode }) => (
  <span className="fg-mono">{children}</span>
);
