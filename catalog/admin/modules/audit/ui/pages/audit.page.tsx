// The audit log in sentences, a day at a time: what changed first, what was refused, or every
// line. A click opens the line with what support asks for.
import { Package01Icon, UserCircleIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, query, useLocation, useParams, useQuery } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { useState, type ReactNode } from "react";

import { actorName, sentence, type AuditEvent } from "../../../../shared/ui/audit-words.ts";
import {
  appBy,
  dayOf,
  marketSlug,
  namesOf,
  personName,
  timeOf,
  type Org,
} from "../../../../shared/ui/org.ts";
import { Fact, Mark, Panel, Part, Person } from "../../../../shared/ui/parts.tsx";
import {
  Empty,
  FilterButton,
  FilterLine,
  type FieldDef,
  type Filters,
} from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, failure, useHere } from "../../../../shared/ui/shell.tsx";
import type { searchAudit } from "../../queries/search-audit.query.ts";

type View = "changes" | "refused" | "all";
const VIEWS: Array<{ value: View; label: string }> = [
  { value: "changes", label: "Changes" },
  { value: "refused", label: "Refused" },
  { value: "all", label: "Everything" },
];
const PAGE = 50;

/** The address of a line: its app and its number there. */
const idOf = (e: AuditEvent) => `${marketSlug(e.app_id)}-${e.seq}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The server filters by one person and one app: choosing another replaces the first. */
const lastOf = (filters: Filters): Filters =>
  Object.fromEntries(Object.entries(filters).map(([id, values]) => [id, values.slice(-1)]));

function Audit() {
  const { org } = useHere();
  const { search } = useLocation();
  const asked = VIEWS.find((v) => v.value === search.get("view"))?.value;
  const [view, setView] = useState<View>(asked ?? "changes");
  const [filters, setFilters] = useState<Filters>({});
  const person = filters.person?.[0];
  const app = filters.app?.[0];
  const input = {
    limit: PAGE,
    ...(person ? { person } : {}),
    ...(app ? { app } : {}),
    ...(view === "changes" ? { changes: true } : {}),
    ...(view === "refused" ? { decision: "deny" as const } : {}),
  };
  const fields: FieldDef[] = [
    {
      id: "person",
      label: "Person",
      icon: UserCircleIcon,
      options: org.people.map((p) => ({
        value: p.id,
        label: personName(p),
        glyph: <Avatar name={personName(p)} size={16} />,
      })),
    },
    {
      id: "app",
      label: "App",
      icon: Package01Icon,
      options: org.apps.map((a) => ({
        value: a.id,
        label: a.name,
        glyph: <Mark app={a} size={16} />,
      })),
    },
  ];
  const clear = () => {
    setFilters({});
    setView("all");
  };
  return (
    <Log
      key={JSON.stringify(input)}
      input={input}
      org={org}
      onClear={clear}
      views={{ value: view, onChange: setView, options: VIEWS }}
      tools={
        <FilterButton
          fields={fields}
          filters={filters}
          setFilters={(next) => setFilters(lastOf(next))}
        />
      }
      line={
        <FilterLine
          fields={fields}
          filters={filters}
          setFilters={(next) => setFilters(lastOf(next))}
        />
      }
    />
  );
}

interface LogProps {
  input: { limit: number };
  org: Org;
  onClear: () => void;
  views: { value: View; onChange: (view: View) => void; options: typeof VIEWS };
  tools: ReactNode;
  line: ReactNode;
}

/** The lines of one choice of filters: it starts again when they change. */
function Log({ input, org, onClear, views, tools, line }: LogProps) {
  const { id } = useParams<{ id?: string }>();
  const first = useQuery<typeof searchAudit>("audit.search", input);
  const [older, setOlder] = useState<{ events: AuditEvent[]; next: string | null } | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = namesOf(org);
  const rows: AuditEvent[] = [...(first.data?.events ?? []), ...(older?.events ?? [])];
  const next = older ? older.next : (first.data?.next ?? null);
  const more = async () => {
    if (!next) return;
    setReading(true);
    setError(null);
    try {
      const page = await query<typeof searchAudit>("audit.search", { ...input, before: next });
      setOlder({ events: [...(older?.events ?? []), ...page.events], next: page.next });
    } catch (e) {
      setError(failure(e));
    }
    setReading(false);
  };
  const open = rows.find((e) => idOf(e) === id);
  const days = [...new Set(rows.map((e) => dayOf(e.at)))];
  const close = () => navigate("/audit");
  return (
    <Page
      title="Audit log"
      layout="list"
      views={views}
      tools={tools}
      panel={
        open ? (
          <EventPanel
            event={open}
            ids={rows.map(idOf)}
            to={(to) => navigate(`/audit/${to}`)}
            onClose={close}
          />
        ) : null
      }
    >
      {line}
      {days.map((day) => (
        <section className="ap-group" key={day} aria-label={day}>
          <div className="ap-gh">{day}</div>
          {rows
            .filter((e) => dayOf(e.at) === day)
            .map((e) => {
              const who = actorName(e, names);
              const app = appBy(org, e.app_id);
              return (
                <button
                  type="button"
                  key={e.hash}
                  className="ap-row ad-ev"
                  data-open={e === open ? "" : undefined}
                  onClick={() => (e === open ? close() : navigate(`/audit/${idOf(e)}`))}
                >
                  <Avatar name={who} size={20} />
                  <span className="ap-t">
                    <b>{who}</b> {sentence(e, names)}
                  </span>
                  <span className="ap-meta">
                    {e.decision === "deny" ? (
                      <Badge variant="plain" dot tone="danger">
                        Refused
                      </Badge>
                    ) : null}
                    {app ? <Mark app={app} size={18} /> : null}
                    <time dateTime={e.at}>{timeOf(e.at)}</time>
                  </span>
                </button>
              );
            })}
        </section>
      ))}
      {first.error || error ? (
        <p className="ad-more">{first.error?.message ?? error}</p>
      ) : !first.data ? (
        <div className="ad-wait">
          <PixelLoader label="Loading" />
        </div>
      ) : next ? (
        <div className="ad-more">
          <Button variant="ghost" disabled={reading} onClick={() => void more()}>
            {reading ? "Reading" : "Show older lines"}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <Empty
          scene="search"
          title="Nothing here"
          text={views.value === "refused" ? "Nothing was refused." : "No line matches."}
          action={<Button onClick={onClear}>See everything</Button>}
        />
      ) : null}
    </Page>
  );
}

function EventPanel({
  event,
  ...around
}: {
  event: AuditEvent;
  ids: string[];
  to: (id: string) => void;
  onClose: () => void;
}) {
  const { org } = useHere();
  const names = namesOf(org);
  const person = org.people.find((p) => p.id === event.actor.id);
  const app = appBy(org, event.app_id);
  return (
    <Panel
      {...around}
      id={idOf(event)}
      title={<Person person={person ?? { name: actorName(event, names), email: "" }} />}
    >
      <h2 className="ap-title">{capital(sentence(event, names))}</h2>
      <Part title="What happened">
        <Fact k="When">
          {dayOf(event.at)}, {timeOf(event.at)}
        </Fact>
        <Fact k="App">
          {app ? (
            <span className="ad-name">
              <Mark app={app} size={18} />
              {app.name}
            </span>
          ) : (
            event.app_id
          )}
        </Fact>
        <Fact k="Result">
          {event.decision === "allow" ? (
            <Badge variant="plain" dot tone="success">
              Done
            </Badge>
          ) : (
            <Badge variant="plain" dot tone="danger">
              Refused
            </Badge>
          )}
        </Fact>
        {event.reason ? <Fact k="Why">{event.reason}</Fact> : null}
      </Part>
      <Part title="For support">
        <Fact k="Action">
          <span className="fg-mono">{event.op}</span>
        </Fact>
        <Fact k="Number">
          <span className="fg-mono">{event.seq}</span>
        </Fact>
      </Part>
    </Panel>
  );
}

const AuditPage = () => (
  <Administration title="Audit log">
    <Audit />
  </Administration>
);
export const auditPage = page(
  { name: "audit", path: "/audit", title: "Audit log", access: "read" },
  AuditPage,
);
export const auditEventPage = page(
  { name: "audit.event", path: "/audit/:id", title: "Audit log", access: "read" },
  AuditPage,
);
