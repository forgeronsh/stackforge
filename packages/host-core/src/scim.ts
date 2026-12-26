/**
 * SCIM 2.0 (RFC 7643, RFC 7644): the company's directory adds, changes and turns off the members
 * of an Organization, and keeps its teams. What Microsoft Entra, Okta and others really send is
 * read, also where it strays from the standard. The same rules are in Rust
 * (sf-members::scim); `fixtures/scim/conversation.json` holds both to them.
 *
 * It answers one request on a store that the caller keeps in one transaction: a refusal is a
 * thrown `ScimRefusal`, inside, so that nothing of a refused request stays.
 */
import { isTeamId } from "./access/subject.ts";

export const SCIM_PATH = "/scim/v2";
/** What a request may carry: a group of thousands is sent whole. */
export const SCIM_BODY_MAX = 4 * 1024 * 1024;

const CORE = "urn:ietf:params:scim:schemas:core:2.0:";
const USER = `${CORE}User`;
const GROUP = `${CORE}Group`;
const MESSAGE = "urn:ietf:params:scim:api:messages:2.0:";
const PAGE = 200;

interface Email {
  value: string;
  type?: string;
  primary?: boolean;
}

/** What the directory says of a person, as we keep it: what we do not use is not kept. */
export interface DirectoryPerson {
  userName: string;
  externalId?: string;
  displayName?: string;
  name: { formatted?: string; givenName?: string; familyName?: string };
  emails: Email[];
}

/** A member, for the directory. */
export interface ScimPerson {
  id: string;
  email: string;
  name: string | null;
  active: boolean;
  admin: boolean;
  /** `null` while the directory never wrote about them. */
  kept: DirectoryPerson | null;
}

/** A team, for the directory: never one of ours. */
export interface ScimTeam {
  id: string;
  name: string;
  externalId: string | null;
  members: string[];
}

/** What is written of a person: the directory's words, and what we make of them. */
export interface PersonWrite {
  email: string;
  name: string | null;
  active: boolean;
  kept: DirectoryPerson;
}

/** The members of one Organization. */
export interface ScimStore {
  people(): ScimPerson[];
  /** `id`: null for someone new. Turning a person off ends their sessions. */
  savePerson(id: string | null, person: PersonWrite): string;
  /** The directory lets go of a person: they are turned off, and what they did stays. */
  releasePerson(id: string): void;
  teams(): ScimTeam[];
  /** The teams of ours, which no directory touches. */
  builtInTeams(): { id: string; name: string }[];
  saveTeam(team: ScimTeam): void;
  /** The team goes, with what it was given in the apps. */
  removeTeam(id: string): void;
}

export interface ScimRequest {
  method: string;
  /** What follows `/scim/v2`. */
  path: string;
  query: URLSearchParams;
  body: unknown;
  /** The address of `/scim/v2`, for the links. */
  base: string;
}

export interface ScimReply {
  status: number;
  body: Json | null;
}

type Json = Record<string, unknown>;

/** What a directory asked that is not done, in words for its log. */
export class ScimRefusal extends Error {
  constructor(
    readonly status: number,
    readonly type: string | null,
    message: string,
  ) {
    super(message);
  }

  reply(): ScimReply {
    return {
      status: this.status,
      body: {
        schemas: [`${MESSAGE}Error`],
        status: String(this.status),
        ...(this.type === null ? {} : { scimType: this.type }),
        detail: this.message,
      },
    };
  }
}

const bad = (type: string, message: string) => new ScimRefusal(400, type, message);
const gone = () => new ScimRefusal(404, null, "There is nothing here.");

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A text; an empty one, or `null`, is none. */
function text(value: unknown, what: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 512)
    throw bad("invalidValue", `${what} is a text of 512 characters at most.`);
  return value.trim() || undefined;
}

/** Entra sends `"False"`, a text. */
function yes(value: unknown, what: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && same(value, "true")) return true;
  if (typeof value === "string" && same(value, "false")) return false;
  throw bad("invalidValue", `${what} is true or false.`);
}

/** `emails[type eq "work"].value`, in its parts, in lower case but for `is`. */
interface Path {
  attribute: string;
  where: { attribute: string; is: string } | null;
  sub: string | null;
}

const PATH = /^([a-z$][\w$-]*)(?:\[\s*(\w+)\s+eq\s+(?:"([^"]*)"|(true|false))\s*\])?(?:\.(\w+))?$/i;

/** Reads a path; `null` for one of a schema that we do not keep. */
function readPath(given: string): Path | null {
  let path = given.trim();
  if (/^urn:/i.test(path)) {
    const ours = [USER, GROUP].find((schema) =>
      same(path.slice(0, schema.length + 1), `${schema}:`),
    );
    if (ours === undefined) return null;
    path = path.slice(ours.length + 1);
  }
  const found = PATH.exec(path);
  if (found === null) throw bad("invalidPath", `This path is not understood: ${given}`);
  const [, attribute = "", by, quoted, bare, sub] = found;
  return {
    attribute: attribute.toLowerCase(),
    where: by === undefined ? null : { attribute: by.toLowerCase(), is: quoted ?? bare ?? "" },
    sub: sub?.toLowerCase() ?? null,
  };
}

type Kind = "add" | "replace" | "remove";
type Change = (kind: Kind, path: Path, value: unknown) => void;

/** Every attribute of a whole resource, or of a value given without a path. */
function eachAttribute(value: unknown, kind: Kind, change: Change): void {
  if (!isJson(value)) throw bad("invalidValue", "An object is expected here.");
  for (const [name, given] of Object.entries(value)) {
    if (["schemas", "id", "meta"].includes(name.toLowerCase())) continue;
    const path = readPath(name);
    if (path !== null) change(kind, path, given);
  }
}

function eachOperation(body: unknown, change: Change): void {
  const operations = isJson(body) ? (body["Operations"] ?? body["operations"]) : undefined;
  if (!Array.isArray(operations)) throw bad("invalidSyntax", "Operations is a list.");
  for (const operation of operations as unknown[]) {
    if (!isJson(operation)) throw bad("invalidSyntax", "An operation is an object.");
    const { op, path, value } = operation;
    const kind = typeof op === "string" ? op.toLowerCase() : "";
    if (kind !== "add" && kind !== "replace" && kind !== "remove")
      throw bad("invalidSyntax", "op is add, replace or remove.");
    if (typeof path === "string" && path !== "") {
      const read = readPath(path);
      if (read !== null) change(kind, read, value);
    } else if (kind === "remove") throw bad("noTarget", "remove needs a path.");
    else eachAttribute(value, kind, change);
  }
}

// --- people ---

interface Person extends Omit<DirectoryPerson, "userName"> {
  userName: string | undefined;
  active: boolean;
}

const shownPerson = (person: ScimPerson): Person => ({
  ...(person.kept ?? {
    userName: person.email,
    name: {},
    emails: [{ value: person.email, type: "work", primary: true }],
    ...(person.name === null ? {} : { displayName: person.name }),
  }),
  active: person.active,
});

function readEmail(value: unknown): Email[] {
  const given = isJson(value) ? value : { value };
  const address = text(given["value"], "An address");
  if (address === undefined) return [];
  const type = text(given["type"], "The type of an address")?.toLowerCase();
  const primary = given["primary"];
  return [
    {
      value: address,
      ...(type === undefined ? {} : { type }),
      ...(primary !== undefined && primary !== null && yes(primary, "primary")
        ? { primary: true }
        : {}),
    },
  ];
}

const NAMES = { formatted: "formatted", givenname: "givenName", familyname: "familyName" } as const;

/** Applies changes to a person; what we do not keep is passed over. */
const changePerson =
  (person: Person): Change =>
  (kind, { attribute, where, sub }, given) => {
    const value = kind === "remove" ? undefined : given;
    const put = (name: "externalId" | "displayName") => {
      const next = text(value, name);
      if (next === undefined) delete person[name];
      else person[name] = next;
    };
    const putName = (key: string, part: unknown) => {
      if (!Object.hasOwn(NAMES, key)) return;
      const name = NAMES[key as keyof typeof NAMES];
      const next = text(part, name);
      if (next === undefined) delete person.name[name];
      else person.name[name] = next;
    };
    switch (attribute) {
      case "username":
        person.userName = text(value, "userName");
        return;
      case "externalid":
        return put("externalId");
      case "displayname":
        return put("displayName");
      case "active":
        if (kind !== "remove") person.active = yes(given, "active");
        return;
      case "name":
        if (sub !== null) return putName(sub, value);
        if (kind !== "add") person.name = {};
        if (isJson(value))
          for (const [key, part] of Object.entries(value)) putName(key.toLowerCase(), part);
        return;
      case "emails":
        return changeEmails(person, kind, where, sub, given);
      default:
    }
  };

function changeEmails(
  person: Person,
  kind: Kind,
  where: Path["where"],
  sub: string | null,
  value: unknown,
): void {
  if (where === null) {
    if (sub !== null) throw bad("invalidPath", 'Say which address: emails[type eq "work"].value');
    if (kind === "remove") {
      person.emails = [];
      return;
    }
    const given = (Array.isArray(value) ? (value as unknown[]) : [value]).flatMap(readEmail);
    const kept = kind === "add" ? person.emails : [];
    person.emails = [...kept.filter((e) => !given.some((g) => same(g.value, e.value))), ...given];
    return;
  }
  const { attribute, is } = where;
  if (attribute !== "type" && attribute !== "primary" && attribute !== "value")
    throw bad("invalidPath", "An address is found by its type, primary or value.");
  const hit = (email: Email) => same(String(email[attribute] ?? false), is);
  if (kind === "remove") {
    // Without its value, an address is nothing.
    if (sub === null || sub === "value") person.emails = person.emails.filter((e) => !hit(e));
    return;
  }
  if (sub !== null && sub !== "value") return;
  const [email] = readEmail(value);
  const others = person.emails.filter((e) => !hit(e));
  const before = person.emails.find(hit);
  if (email === undefined) person.emails = others;
  else {
    const found: Partial<Email> =
      attribute === "type"
        ? { type: is.toLowerCase() }
        : attribute === "primary" && same(is, "true")
          ? { primary: true }
          : {};
    person.emails = [...others, { ...found, ...before, ...email }];
  }
}

/** What we make of the directory's words: the address of the person, and their name. */
function written(person: Person): PersonWrite {
  const { active, userName, ...rest } = person;
  if (userName === undefined) throw bad("invalidValue", "userName is needed.");
  const { emails, name, displayName } = rest;
  const address =
    emails.find((e) => e.primary === true) ?? emails.find((e) => e.type === "work") ?? emails[0];
  const email = (address?.value ?? userName).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email))
    throw bad("invalidValue", "A member needs an address: in emails, or as userName.");
  const both = [name.givenName, name.familyName].filter((part) => part !== undefined).join(" ");
  return {
    email,
    name: displayName ?? name.formatted ?? (both || null),
    active,
    kept: { userName, ...rest },
  };
}

function savePerson(store: ScimStore, id: string | null, person: Person): string {
  const next = written(person);
  const people = store.people();
  const has = (p: ScimPerson) =>
    p.email === next.email || same(p.kept?.userName ?? p.email, next.kept.userName);
  // Someone who is here without the directory is taken over by it, rather than there twice.
  const found = id ?? people.find((p) => p.kept === null && has(p))?.id ?? null;
  if (people.some((p) => p.id !== found && has(p)))
    throw new ScimRefusal(409, "uniqueness", "Another member has this address or userName.");
  if (!next.active && found !== null) keepAnAdmin(people, found);
  return store.savePerson(found, next);
}

/** A directory that turns off the last admin would leave nobody to run the Organization. */
function keepAnAdmin(people: ScimPerson[], id: string): void {
  const admins = people.filter((p) => p.admin && p.active);
  if (admins.length === 1 && admins[0]?.id === id)
    throw bad("mutability", "This is the last active Admin: make someone else an Admin first.");
}

const personResource = (person: ScimPerson, base: string): Json => {
  const { userName, externalId, displayName, name, emails, active } = shownPerson(person);
  return {
    schemas: [USER],
    id: person.id,
    ...(externalId === undefined ? {} : { externalId }),
    userName,
    ...(displayName === undefined ? {} : { displayName }),
    ...(Object.keys(name).length === 0 ? {} : { name }),
    emails,
    active,
    meta: { resourceType: "User", location: `${base}/Users/${person.id}` },
  };
};

// --- teams ---

interface Team {
  name: string | undefined;
  externalId: string | null;
  members: string[];
}

const changeTeam =
  (team: Team): Change =>
  (kind, { attribute, where, sub }, given) => {
    const value = kind === "remove" ? undefined : given;
    if (attribute === "displayname") team.name = text(value, "displayName");
    if (attribute === "externalid") team.externalId = text(value, "externalId") ?? null;
    if (attribute !== "members") return;
    if (sub !== null || (where !== null && (where.attribute !== "value" || kind !== "remove")))
      throw bad("invalidPath", 'Members are added whole, and removed by members[value eq "..."].');
    const list =
      given === undefined || given === null ? [] : Array.isArray(given) ? given : [given];
    const ids = (list as unknown[]).map((member) => {
      const id = isJson(member) ? member["value"] : member;
      if (typeof id !== "string") throw bad("invalidValue", "A member is given by its id.");
      return id;
    });
    if (kind === "add") team.members = [...new Set([...team.members, ...ids])];
    else if (kind === "replace") team.members = [...new Set(ids)];
    else if (where !== null) team.members = team.members.filter((id) => id !== where.is);
    // Entra lists who leaves; without a list, everyone does.
    else team.members = ids.length === 0 ? [] : team.members.filter((id) => !ids.includes(id));
  };

/** `IT Support` is `it-support`; the id never changes, whatever the name becomes. */
function teamId(name: string, taken: string[]): string {
  const plain = name
    .normalize("NFD")
    .toLowerCase()
    .replaceAll(/[\u0300-\u036f]/g, "")
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^[^a-z]+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  const start = plain.length > 1 ? plain : "team";
  for (let n = 1; ; n++) {
    const id = n === 1 ? start : `${start}-${n}`;
    if (isTeamId(id) && !taken.includes(id)) return id;
  }
}

function saveTeam(store: ScimStore, before: ScimTeam | null, team: Team): string {
  const { name } = team;
  if (name === undefined) throw bad("invalidValue", "displayName is needed.");
  const ours = store.builtInTeams();
  if (ours.some((t) => same(t.name, name)))
    throw new ScimRefusal(
      409,
      "uniqueness",
      `${name} is a team of Stackforge, that no directory changes: give the group another name.`,
    );
  const teams = store.teams();
  if (teams.some((t) => t.id !== before?.id && same(t.name, name)))
    throw new ScimRefusal(409, "uniqueness", "Another team has this name.");
  const members = new Set(store.people().map((p) => p.id));
  const stranger = team.members.find((id) => !members.has(id));
  if (stranger !== undefined) throw bad("invalidValue", `There is no member ${stranger}.`);
  const id =
    before?.id ??
    teamId(
      name,
      [...ours, ...teams].map((t) => t.id),
    );
  store.saveTeam({ id, name, externalId: team.externalId, members: team.members });
  return id;
}

const teamResource = (team: ScimTeam, base: string): Json => ({
  schemas: [GROUP],
  id: team.id,
  ...(team.externalId === null ? {} : { externalId: team.externalId }),
  displayName: team.name,
  members: team.members.map((value) => ({ value, $ref: `${base}/Users/${value}` })),
  meta: { resourceType: "Group", location: `${base}/Groups/${team.id}` },
});

// --- reading ---

const TERM =
  /^\s*([^\s[]+(?:\[[^\]]*\](?:\.\w+)?)?)\s+eq\s+("(?:[^"\\]|\\.)*"|true|false)\s*(?:$|and\s+)/i;

/** `userName eq "lea@example.org"`, and several joined by `and`: what directories ask. */
function readFilter(filter: string, isUser: boolean): ((resource: Json) => boolean)[] {
  const refused = () => bad("invalidFilter", `This filter is not understood: ${filter}`);
  const tests: ((resource: Json) => boolean)[] = [];
  let rest = filter;
  while (rest.trim() !== "" || tests.length === 0) {
    const found = TERM.exec(rest);
    if (found === null) throw refused();
    const [all, attribute = "", literal = ""] = found;
    rest = rest.slice(all.length);
    if (rest.trim() === "" && /and\s+$/i.test(all)) throw refused();
    const wanted = literal.startsWith('"') ? unquoted(literal) : literal.toLowerCase();
    const path = wanted === null ? null : readPath(attribute);
    if (wanted === null || path === null) throw refused();
    const values = valuesAt(path, isUser);
    if (values === null) throw refused();
    // The ids are told apart by their letters' case; a name or an address is not.
    const exact = path.attribute === "id" || path.attribute === "externalid";
    tests.push((resource) =>
      values(resource).some((v) => (exact ? String(v) === wanted : same(String(v), wanted))),
    );
  }
  return tests;
}

function unquoted(literal: string): string | null {
  try {
    return JSON.parse(literal) as string;
  } catch {
    return null;
  }
}

/** Where a filter looks in a resource; `null` for what we cannot tell. */
function valuesAt(
  { attribute, where, sub }: Path,
  isUser: boolean,
): ((resource: Json) => unknown[]) | null {
  const plain: Record<string, string> = isUser
    ? {
        id: "id",
        externalid: "externalId",
        username: "userName",
        displayname: "displayName",
        active: "active",
      }
    : { id: "id", externalid: "externalId", displayname: "displayName" };
  if (Object.hasOwn(plain, attribute)) {
    if (where !== null || sub !== null) return null;
    return (resource) => [resource[plain[attribute] ?? ""]].filter((v) => v !== undefined);
  }
  if (attribute !== (isUser ? "emails" : "members") || (sub ?? "value") !== "value") return null;
  if (where !== null && !["type", "primary"].includes(where.attribute)) return null;
  return (resource) =>
    (resource[attribute] as Json[])
      .filter((v) => where === null || same(String(v[where.attribute] ?? false), where.is))
      .map((v) => v["value"]);
}

/** `attributes` and `excludedAttributes`: a directory leaves out the members of a big group. */
function trimmed(resource: Json, query: URLSearchParams): Json {
  const names = (key: string) =>
    (query.get(key) ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase().split(".")[0] ?? "")
      .filter((name) => name !== "");
  const [only, without] = [names("attributes"), names("excludedAttributes")];
  return Object.fromEntries(
    Object.entries(resource).filter(([key]) => {
      const name = key.toLowerCase();
      if (name === "schemas" || name === "id") return true;
      return only.length > 0 ? only.includes(name) : !without.includes(name);
    }),
  );
}

function page(resources: Json[], query: URLSearchParams): Json {
  const number = (key: string, otherwise: number) => {
    const given = query.get(key);
    return given !== null && /^-?\d{1,9}$/.test(given) ? Number(given) : otherwise;
  };
  const start = Math.max(1, number("startIndex", 1));
  const count = Math.min(PAGE, Math.max(0, number("count", PAGE)));
  const shown = resources.slice(start - 1, start - 1 + count);
  return {
    schemas: [`${MESSAGE}ListResponse`],
    totalResults: resources.length,
    startIndex: start,
    itemsPerPage: shown.length,
    Resources: shown.map((resource) => trimmed(resource, query)),
  };
}

// --- what we speak ---

const attribute = (name: string, more: Json = {}): Json => ({
  name,
  type: "string",
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: "readWrite",
  returned: "default",
  uniqueness: "none",
  ...more,
});

const EXTERNAL = attribute("externalId", { caseExact: true });
const SCHEMAS: Json[] = [
  {
    id: USER,
    name: "User",
    description: "A member",
    attributes: [
      attribute("userName", { required: true, uniqueness: "server" }),
      EXTERNAL,
      attribute("displayName"),
      attribute("name", {
        type: "complex",
        subAttributes: ["formatted", "givenName", "familyName"].map((name) => attribute(name)),
      }),
      attribute("emails", {
        type: "complex",
        multiValued: true,
        subAttributes: [
          attribute("value"),
          attribute("type"),
          attribute("primary", { type: "boolean" }),
        ],
      }),
      attribute("active", { type: "boolean" }),
    ],
  },
  {
    id: GROUP,
    name: "Group",
    description: "A team",
    attributes: [
      attribute("displayName", { required: true, uniqueness: "server" }),
      EXTERNAL,
      attribute("members", {
        type: "complex",
        multiValued: true,
        subAttributes: [attribute("value", { caseExact: true, mutability: "immutable" })],
      }),
    ],
  },
];

/** The three resources that say what this service does; `null` for another path. */
function about(kind: string, id: string | undefined, base: string): Json | null {
  const listed = (all: Json[], key: string) =>
    id === undefined ? page(all, new URLSearchParams()) : (all.find((r) => r[key] === id) ?? null);
  if (kind === "Schemas")
    return listed(
      SCHEMAS.map((schema) => ({
        schemas: [`${CORE}Schema`],
        ...schema,
        meta: { resourceType: "Schema", location: `${base}/Schemas/${String(schema["id"])}` },
      })),
      "id",
    );
  if (kind === "ResourceTypes")
    return listed(
      ["User", "Group"].map((name) => ({
        schemas: [`${CORE}ResourceType`],
        id: name,
        name,
        endpoint: `/${name}s`,
        schema: `${CORE}${name}`,
        meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/${name}` },
      })),
      "id",
    );
  if (kind !== "ServiceProviderConfig" || id !== undefined) return null;
  return {
    schemas: [`${CORE}ServiceProviderConfig`],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: PAGE },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "Directory token",
        description: "The token that `stackforge sign-in directory` gives",
        primary: true,
      },
    ],
    meta: { resourceType: "ServiceProviderConfig", location: `${base}/ServiceProviderConfig` },
  };
}

// --- answering ---

/** Someone the directory let go of is nobody to it, until it sends them again. */
const seen = (store: ScimStore) => store.people().filter((p) => p.kept !== null || p.active);

function users(store: ScimStore, request: ScimRequest, id: string | undefined): ScimReply {
  const { method, query, body, base } = request;
  const one = (person: string): Json => {
    const found = seen(store).find((p) => p.id === person);
    if (found === undefined) throw gone();
    return personResource(found, base);
  };
  if (id === undefined) {
    if (method === "GET") {
      const tests = query.get("filter") === null ? [] : readFilter(query.get("filter") ?? "", true);
      const all = seen(store).map((p) => personResource(p, base));
      return {
        status: 200,
        body: page(
          all.filter((r) => tests.every((is) => is(r))),
          query,
        ),
      };
    }
    if (method !== "POST") throw new ScimRefusal(405, null, "GET or POST.");
    const person: Person = { userName: undefined, name: {}, emails: [], active: true };
    eachAttribute(body, "replace", changePerson(person));
    return { status: 201, body: one(savePerson(store, null, person)) };
  }
  const before = seen(store).find((p) => p.id === id);
  if (before === undefined) throw gone();
  if (method === "GET") return { status: 200, body: trimmed(one(id), query) };
  if (method === "DELETE") {
    keepAnAdmin(store.people(), id);
    store.releasePerson(id);
    return { status: 204, body: null };
  }
  if (method !== "PATCH" && method !== "PUT")
    throw new ScimRefusal(405, null, "GET, PUT, PATCH or DELETE.");
  const person: Person =
    method === "PATCH"
      ? structuredClone(shownPerson(before))
      : { userName: undefined, name: {}, emails: [], active: before.active };
  if (method === "PATCH") eachOperation(body, changePerson(person));
  else {
    // The id at the directory is what a sign-in is matched by: leaving it out does not end it.
    if (before.kept?.externalId !== undefined) person.externalId = before.kept.externalId;
    eachAttribute(body, "replace", changePerson(person));
  }
  savePerson(store, id, person);
  return { status: 200, body: one(id) };
}

function groups(store: ScimStore, request: ScimRequest, id: string | undefined): ScimReply {
  const { method, query, body, base } = request;
  const one = (team: string): Json => {
    const found = store.teams().find((t) => t.id === team);
    if (found === undefined) throw gone();
    return teamResource(found, base);
  };
  if (id === undefined) {
    if (method === "GET") {
      const tests =
        query.get("filter") === null ? [] : readFilter(query.get("filter") ?? "", false);
      const all = store.teams().map((t) => teamResource(t, base));
      return {
        status: 200,
        body: page(
          all.filter((r) => tests.every((is) => is(r))),
          query,
        ),
      };
    }
    if (method !== "POST") throw new ScimRefusal(405, null, "GET or POST.");
    const team: Team = { name: undefined, externalId: null, members: [] };
    eachAttribute(body, "replace", changeTeam(team));
    return { status: 201, body: one(saveTeam(store, null, team)) };
  }
  const before = store.teams().find((t) => t.id === id);
  if (before === undefined) throw gone();
  if (method === "GET") return { status: 200, body: trimmed(one(id), query) };
  if (method === "DELETE") {
    store.removeTeam(id);
    return { status: 204, body: null };
  }
  if (method !== "PATCH" && method !== "PUT")
    throw new ScimRefusal(405, null, "GET, PUT, PATCH or DELETE.");
  const team: Team =
    method === "PATCH"
      ? { ...before, members: [...before.members] }
      : { name: undefined, externalId: before.externalId, members: [] };
  if (method === "PATCH") eachOperation(body, changeTeam(team));
  else eachAttribute(body, "replace", changeTeam(team));
  saveTeam(store, before, team);
  // The members of a big group are not sent back at each change.
  return method === "PATCH" ? { status: 204, body: null } : { status: 200, body: one(id) };
}

/** What a request carries, read from its text. */
export function readScimBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw bad("invalidSyntax", "The request is not JSON.");
  }
}

/** Answers one request of the directory, already known by its token. Throws a `ScimRefusal`. */
export function scim(store: ScimStore, request: ScimRequest): ScimReply {
  const [kind = "", id, more] = request.path.replace(/^\/|\/$/g, "").split("/");
  if (more !== undefined) throw gone();
  if (kind === "Users") return users(store, request, id);
  if (kind === "Groups") return groups(store, request, id);
  const said = about(kind, id, request.base);
  if (said === null) throw gone();
  if (request.method !== "GET") throw new ScimRefusal(405, null, "GET.");
  return { status: 200, body: said };
}
