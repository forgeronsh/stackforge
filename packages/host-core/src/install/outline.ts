/**
 * What the console's Hosting page shows of an app beyond what the installer already keeps of its
 * manifest (permissions, resources, crons, realtime, bridges): its pages, its actions with the
 * interfaces they are offered on, its views, the events its handlers wait for. Read from the
 * sealed manifest once, when a version is received, and kept in the install state: the manifest
 * itself is not stored on the Organization's server.
 */

/** The ways an action may be called. */
type ActionInterface = "web" | "api" | "mcp" | "cli";

/** A bounded reading of a manifest, for the console. */
export interface ManifestOutline {
  interfaces: Record<ActionInterface, boolean>;
  pages: { name: string; title: string; path: string; access: string }[];
  actions: {
    name: string;
    effect: "read" | "write";
    confirm: boolean;
    access: string;
    interfaces: string[];
  }[];
  views: { name: string; kind: string; title: string }[];
  /** What reacts to an event: which one, and of which app when it is another's. */
  handlers: { name: string; event: string; mode: string; from?: string }[];
  /** The events the app publishes. */
  emits: string[];
  /** The names of what the app declares in `resources` beyond the database, kv and queue. */
  schedules: string[];
  secrets: string[];
  personSecrets: string[];
}

const LIMIT = 200;

const record = (value: unknown): Record<string, Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, Record<string, unknown>>)
    : {};

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

/** The outline of a parsed manifest; whatever it lacks reads as nothing. */
export function outlineOf(manifest: Record<string, unknown>): ManifestOutline {
  const interfaces = record({ i: manifest.interfaces }).i ?? {};
  const events = record({ e: manifest.events }).e ?? {};
  const resources = record({ r: manifest.resources }).r ?? {};
  const bridges = record({ b: manifest.bridges }).b ?? {};
  const consumes = record(bridges.consumes);
  return {
    interfaces: {
      web: interfaces.web === true,
      api: interfaces.api === true,
      mcp: interfaces.mcp === true,
      cli: interfaces.cli === true,
    },
    pages: Object.entries(record(manifest.pages))
      .slice(0, LIMIT)
      .map(([name, p]) => ({
        name,
        title: str(p.title, name),
        path: str(p.path),
        access: str(p.access),
      })),
    actions: Object.entries(record(manifest.actions))
      .slice(0, LIMIT)
      .map(([name, a]) => ({
        name,
        effect: a.effect === "write" ? ("write" as const) : ("read" as const),
        confirm: a.confirm === true,
        access: str(a.access),
        interfaces: Array.isArray(a.interfaces)
          ? a.interfaces.filter((i): i is string => typeof i === "string")
          : [],
      })),
    views: Object.entries(record(manifest.views))
      .slice(0, LIMIT)
      .map(([name, v]) => ({ name, kind: str(v.kind), title: str(v.title, name) })),
    handlers: [
      ...Object.entries(record(events.handlers)).map(([name, h]) => ({
        name,
        event: str(h.event),
        mode: str(h.mode),
      })),
      ...Object.entries(record(bridges.handlers)).map(([name, h]) => {
        const { operation, app } = consumes[str(h.on)] ?? {};
        return { name, event: str(operation, str(h.on)), mode: "queue", from: str(app) };
      }),
    ].slice(0, LIMIT),
    emits: Object.keys(record(events.emits)).slice(0, LIMIT),
    schedules: Object.keys(record(resources.schedules)).slice(0, LIMIT),
    secrets: Object.keys(record(resources.secrets)).slice(0, LIMIT),
    personSecrets: Object.keys(record(resources.personSecrets)).slice(0, LIMIT),
  };
}
