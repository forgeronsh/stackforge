//! SCIM 2.0 (RFC 7643, RFC 7644): the company's directory adds, changes and turns off the
//! members, and keeps the teams. What Microsoft Entra, Okta and others really send is read, also
//! where it strays from the standard. The same rules are in TypeScript (`scim.ts` of host-core);
//! `fixtures/scim/conversation.json` holds both to them.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value, json};
use sf_core::access::subject::is_team_id;
use unicode_normalization::UnicodeNormalization as _;

use crate::directory::{Email, Kept, Listed, ListedTeam, Name, Written};
use crate::store::{MemberError, Members};

pub const SCIM_PATH: &str = "/scim/v2";
/// What a request may carry: a group of thousands is sent whole.
pub const SCIM_BODY_MAX: usize = 4 * 1024 * 1024;

const USER: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PAGE: usize = 200;

/// One request of the directory, already known by its token.
#[derive(Debug, Clone, Copy)]
pub struct ScimRequest<'a> {
    pub method: &'a str,
    /// What follows `/scim/v2`.
    pub path: &'a str,
    pub query: &'a BTreeMap<String, String>,
    pub body: &'a [u8],
    /// The address of `/scim/v2`, for the links.
    pub base: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimReply {
    pub status: u16,
    pub body: Option<Value>,
}

/// What a directory asked that is not done, in words for its log.
enum Refusal {
    Said(u16, Option<&'static str>, String),
    Store(MemberError),
}

impl<E: Into<MemberError>> From<E> for Refusal {
    fn from(error: E) -> Self {
        Self::Store(error.into())
    }
}

type Answer<T> = Result<T, Refusal>;

fn bad<T>(kind: &'static str, message: impl Into<String>) -> Answer<T> {
    Err(Refusal::Said(400, Some(kind), message.into()))
}

fn taken<T>(message: impl Into<String>) -> Answer<T> {
    Err(Refusal::Said(409, Some("uniqueness"), message.into()))
}

fn gone() -> Refusal {
    Refusal::Said(404, None, "There is nothing here.".into())
}

fn no_method<T>(message: &str) -> Answer<T> {
    Err(Refusal::Said(405, None, message.into()))
}

/// The body of a refusal, as the standard writes it.
#[must_use]
pub fn scim_error(status: u16, kind: Option<&str>, detail: &str) -> ScimReply {
    let mut body = json!({
        "schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"],
        "status": status.to_string(),
        "detail": detail,
    });
    if let (Some(kind), Some(body)) = (kind, body.as_object_mut()) {
        body.insert("scimType".into(), json!(kind));
    }
    ScimReply {
        status,
        body: Some(body),
    }
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// A text; an empty one, or `null`, is none.
fn text(value: Option<&Value>, what: &str) -> Answer<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if text.encode_utf16().count() <= 512 => {
            Ok(Some(text.trim().to_owned()).filter(|text| !text.is_empty()))
        }
        Some(_) => bad(
            "invalidValue",
            format!("{what} is a text of 512 characters at most."),
        ),
    }
}

/// Entra sends `"False"`, a text.
fn yes(value: Option<&Value>, what: &str) -> Answer<bool> {
    match value {
        Some(Value::Bool(is)) => Ok(*is),
        Some(Value::String(text)) if same(text, "true") => Ok(true),
        Some(Value::String(text)) if same(text, "false") => Ok(false),
        _ => bad("invalidValue", format!("{what} is true or false.")),
    }
}

/// `emails[type eq "work"].value`, in its parts, in lower case but for `is`.
struct Path {
    attribute: String,
    /// The attribute looked at, and what it is.
    only: Option<(String, String)>,
    sub: Option<String>,
}

static PATH: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)^([a-z$][a-z0-9_$-]*)(?:\[\s*([a-z0-9_]+)\s+eq\s+(?:"([^"]*)"|(true|false))\s*\])?(?:\.([a-z0-9_]+))?$"#,
    )
    .ok()
});
static TERM: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)^\s*([^\s\[]+(?:\[[^\]]*\](?:\.[a-z0-9_]+)?)?)\s+eq\s+("(?:[^"\\]|\\.)*"|true|false)\s*($|and\s+)"#,
    )
    .ok()
});

/// Reads a path; `None` for one of a schema that we do not keep.
fn read_path(given: &str) -> Answer<Option<Path>> {
    let mut path = given.trim();
    if path.get(..4).is_some_and(|start| same(start, "urn:")) {
        let ours = [USER, GROUP].into_iter().find_map(|schema| {
            let start = path.get(..schema.len())?;
            path.get(schema.len()..)?
                .strip_prefix(':')
                .filter(|_| same(start, schema))
        });
        let Some(ours) = ours else {
            return Ok(None);
        };
        path = ours;
    }
    let found = PATH.as_ref().and_then(|shape| shape.captures(path));
    let Some(found) = found else {
        return bad(
            "invalidPath",
            format!("This path is not understood: {given}"),
        );
    };
    let part = |n: usize| found.get(n).map(|part| part.as_str());
    Ok(Some(Path {
        attribute: part(1).unwrap_or("").to_lowercase(),
        only: part(2).map(|by| {
            let is = part(3).or_else(|| part(4)).unwrap_or("");
            (by.to_lowercase(), is.to_owned())
        }),
        sub: part(5).map(str::to_lowercase),
    }))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Add,
    Replace,
    Remove,
}

/// What the changes of a request are made on.
trait Change {
    fn change(&mut self, kind: Kind, path: &Path, given: Option<&Value>) -> Answer<()>;

    /// Every attribute of a whole resource, or of a value given without a path.
    fn every(&mut self, value: Option<&Value>, kind: Kind) -> Answer<()> {
        let Some(Value::Object(attributes)) = value else {
            return bad("invalidValue", "An object is expected here.");
        };
        for (name, given) in attributes {
            if ["schemas", "id", "meta"].contains(&name.to_lowercase().as_str()) {
                continue;
            }
            if let Some(path) = read_path(name)? {
                self.change(kind, &path, Some(given))?;
            }
        }
        Ok(())
    }

    fn operations(&mut self, body: Option<&Value>) -> Answer<()> {
        let listed = body.and_then(|b| b.get("Operations").or_else(|| b.get("operations")));
        let Some(Value::Array(operations)) = listed else {
            return bad("invalidSyntax", "Operations is a list.");
        };
        for operation in operations {
            if !operation.is_object() {
                return bad("invalidSyntax", "An operation is an object.");
            }
            let op = operation.get("op").and_then(Value::as_str).unwrap_or("");
            let kind = match op.to_lowercase().as_str() {
                "add" => Kind::Add,
                "replace" => Kind::Replace,
                "remove" => Kind::Remove,
                _ => return bad("invalidSyntax", "op is add, replace or remove."),
            };
            let value = operation.get("value");
            match operation.get("path").and_then(Value::as_str) {
                Some(path) if !path.is_empty() => {
                    if let Some(path) = read_path(path)? {
                        self.change(kind, &path, value)?;
                    }
                }
                _ if kind == Kind::Remove => return bad("noTarget", "remove needs a path."),
                _ => self.every(value, kind)?,
            }
        }
        Ok(())
    }
}

// People.

struct Person {
    kept: Kept,
    active: bool,
}

fn shown(person: &Listed) -> Person {
    Person {
        kept: person.kept.clone().unwrap_or_else(|| Kept {
            user_name: Some(person.email.clone()),
            external_id: None,
            display_name: person.name.clone(),
            name: Name::default(),
            emails: vec![Email {
                value: person.email.clone(),
                kind: Some("work".into()),
                primary: true,
            }],
        }),
        active: person.active,
    }
}

fn read_email(given: &Value) -> Answer<Option<Email>> {
    let of = |name: &str| given.get(name).filter(|value| !value.is_null());
    let address = if given.is_object() {
        of("value")
    } else {
        Some(given)
    };
    let Some(value) = text(address, "An address")? else {
        return Ok(None);
    };
    Ok(Some(Email {
        value,
        kind: text(of("type"), "The type of an address")?.map(|kind| kind.to_lowercase()),
        primary: match of("primary") {
            None => false,
            primary => yes(primary, "primary")?,
        },
    }))
}

impl Change for Person {
    fn change(&mut self, kind: Kind, path: &Path, given: Option<&Value>) -> Answer<()> {
        let value = given.filter(|_| kind != Kind::Remove);
        let kept = &mut self.kept;
        match path.attribute.as_str() {
            "username" => kept.user_name = text(value, "userName")?,
            "externalid" => kept.external_id = text(value, "externalId")?,
            "displayname" => kept.display_name = text(value, "displayName")?,
            "active" if kind != Kind::Remove => self.active = yes(given, "active")?,
            "name" => {
                let mut put = |part: &str, value: Option<&Value>| -> Answer<()> {
                    match part {
                        "formatted" => kept.name.formatted = text(value, "formatted")?,
                        "givenname" => kept.name.given_name = text(value, "givenName")?,
                        "familyname" => kept.name.family_name = text(value, "familyName")?,
                        _ => {}
                    }
                    Ok(())
                };
                if let Some(sub) = &path.sub {
                    return put(sub, value);
                }
                if kind != Kind::Add {
                    for part in ["formatted", "givenname", "familyname"] {
                        put(part, None)?;
                    }
                }
                for (part, value) in value.and_then(Value::as_object).into_iter().flatten() {
                    put(&part.to_lowercase(), Some(value))?;
                }
            }
            "emails" => change_emails(&mut kept.emails, kind, path, given)?,
            _ => {}
        }
        Ok(())
    }
}

fn change_emails(
    emails: &mut Vec<Email>,
    kind: Kind,
    path: &Path,
    value: Option<&Value>,
) -> Answer<()> {
    let sub = path.sub.as_deref();
    let Some((attribute, is)) = &path.only else {
        if sub.is_some() {
            return bad(
                "invalidPath",
                "Say which address: emails[type eq \"work\"].value",
            );
        }
        if kind != Kind::Add {
            emails.clear();
        }
        if kind == Kind::Remove {
            return Ok(());
        }
        let listed = match value {
            Some(Value::Array(all)) => all.iter().collect(),
            one => one.into_iter().collect::<Vec<_>>(),
        };
        let mut given = Vec::new();
        for email in listed {
            given.extend(read_email(email)?);
        }
        emails.retain(|e| !given.iter().any(|g| same(&g.value, &e.value)));
        emails.extend(given);
        return Ok(());
    };
    if !["type", "primary", "value"].contains(&attribute.as_str()) {
        return bad(
            "invalidPath",
            "An address is found by its type, primary or value.",
        );
    }
    let hit = |email: &Email| email_is(email, attribute, is);
    if kind == Kind::Remove {
        // Without its value, an address is nothing.
        if sub.is_none_or(|sub| sub == "value") {
            emails.retain(|email| !hit(email));
        }
        return Ok(());
    }
    if sub.is_some_and(|sub| sub != "value") {
        return Ok(());
    }
    let next = value.map_or(Ok(None), read_email)?;
    let before = emails.iter().find(|email| hit(email)).cloned();
    emails.retain(|email| !hit(email));
    if let Some(next) = next {
        let found = before.unwrap_or_else(|| Email {
            value: String::new(),
            kind: (attribute == "type").then(|| is.to_lowercase()),
            primary: attribute == "primary" && same(is, "true"),
        });
        emails.push(Email {
            value: next.value,
            kind: next.kind.or(found.kind),
            primary: next.primary || found.primary,
        });
    }
    Ok(())
}

fn email_is(email: &Email, attribute: &str, is: &str) -> bool {
    match attribute {
        "type" => same(email.kind.as_deref().unwrap_or("false"), is),
        "primary" => same(if email.primary { "true" } else { "false" }, is),
        _ => same(&email.value, is),
    }
}

/// What we make of the directory's words: the address of the person, and their name.
fn written(person: Person) -> Answer<Written> {
    let Person { kept, active } = person;
    let Some(user_name) = &kept.user_name else {
        return bad("invalidValue", "userName is needed.");
    };
    let emails = &kept.emails;
    let address = emails
        .iter()
        .find(|e| e.primary)
        .or_else(|| emails.iter().find(|e| e.kind.as_deref() == Some("work")))
        .or_else(|| emails.first())
        .map_or(user_name, |email| &email.value);
    let email = address.trim().to_lowercase();
    let whole = email.split_once('@').is_some_and(|(name, domain)| {
        !name.is_empty() && !domain.is_empty() && !domain.contains('@')
    });
    if !whole || email.contains(char::is_whitespace) {
        return bad(
            "invalidValue",
            "A member needs an address: in emails, or as userName.",
        );
    }
    let name = &kept.name;
    let both = [&name.given_name, &name.family_name]
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(" ");
    let called = kept
        .display_name
        .clone()
        .or_else(|| name.formatted.clone())
        .or_else(|| Some(both).filter(|both| !both.is_empty()));
    Ok(Written {
        email,
        name: called,
        active,
        kept,
    })
}

fn person_resource(person: &Listed, base: &str) -> Value {
    let Person { kept, active } = shown(person);
    let mut resource = json!(kept);
    if let Some(resource) = resource.as_object_mut() {
        if kept.name == Name::default() {
            resource.remove("name");
        }
        resource.insert("schemas".into(), json!([USER]));
        resource.insert("id".into(), json!(person.id));
        resource.insert("active".into(), json!(active));
        resource.insert(
            "meta".into(),
            json!({ "resourceType": "User", "location": format!("{base}/Users/{}", person.id) }),
        );
    }
    resource
}

/// A directory that turns off the last admin would leave nobody to run the Organization.
fn keep_an_admin(people: &[Listed], id: &str) -> Answer<()> {
    let mut admins = people.iter().filter(|p| p.admin && p.active);
    match (admins.next(), admins.next()) {
        (Some(last), None) if last.id == id => bad(
            "mutability",
            "This is the last active Admin: make someone else an Admin first.",
        ),
        _ => Ok(()),
    }
}

// Teams.

struct Team {
    name: Option<String>,
    external: Option<String>,
    members: Vec<String>,
}

impl Change for Team {
    fn change(&mut self, kind: Kind, path: &Path, given: Option<&Value>) -> Answer<()> {
        let value = given.filter(|_| kind != Kind::Remove);
        match path.attribute.as_str() {
            "displayname" => self.name = text(value, "displayName")?,
            "externalid" => self.external = text(value, "externalId")?,
            "members" => return self.change_members(kind, path, given),
            _ => {}
        }
        Ok(())
    }
}

impl Team {
    fn change_members(&mut self, kind: Kind, path: &Path, given: Option<&Value>) -> Answer<()> {
        let one = path.only.as_ref();
        if path.sub.is_some() || one.is_some_and(|(by, _)| by != "value" || kind != Kind::Remove) {
            return bad(
                "invalidPath",
                "Members are added whole, and removed by members[value eq \"...\"].",
            );
        }
        let listed = match given {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(all)) => all.iter().collect(),
            Some(one) => vec![one],
        };
        let mut ids = Vec::new();
        for member in listed {
            let id = member.get("value").unwrap_or(member).as_str();
            let Some(id) = id else {
                return bad("invalidValue", "A member is given by its id.");
            };
            ids.push(id.to_owned());
        }
        match (kind, one) {
            (Kind::Add, _) => self.members.extend(ids),
            (Kind::Replace, _) => self.members = ids,
            (Kind::Remove, Some((_, is))) => self.members.retain(|id| id != is),
            // Entra lists who leaves; without a list, everyone does.
            (Kind::Remove, None) if ids.is_empty() => self.members.clear(),
            (Kind::Remove, None) => self.members.retain(|id| !ids.contains(id)),
        }
        self.members.sort();
        self.members.dedup();
        Ok(())
    }
}

/// `IT Support` is `it-support`; the id never changes, whatever the name becomes.
fn team_id(name: &str, taken: &[&str]) -> String {
    let mut plain = String::new();
    for c in name.nfd().flat_map(char::to_lowercase) {
        match c {
            '\u{300}'..='\u{36f}' => {}
            'a'..='z' => plain.push(c),
            // An id starts with a letter.
            _ if plain.is_empty() => {}
            '0'..='9' => plain.push(c),
            _ if !plain.ends_with('-') => plain.push('-'),
            _ => {}
        }
    }
    plain.truncate(24);
    let plain = plain.trim_end_matches('-');
    let start = if plain.len() > 1 { plain } else { "team" };
    std::iter::once(start.to_owned())
        .chain((2_u32..).map(|n| format!("{start}-{n}")))
        .find(|id| is_team_id(id) && !taken.contains(&id.as_str()))
        .unwrap_or_default()
}

fn team_resource(team: &ListedTeam, base: &str) -> Value {
    let members: Vec<Value> = team
        .members
        .iter()
        .map(|id| json!({ "value": id, "$ref": format!("{base}/Users/{id}") }))
        .collect();
    let mut resource = json!({
        "schemas": [GROUP],
        "id": team.id,
        "displayName": team.name,
        "members": members,
        "meta": { "resourceType": "Group", "location": format!("{base}/Groups/{}", team.id) },
    });
    if let (Some(external), Some(resource)) = (&team.external, resource.as_object_mut()) {
        resource.insert("externalId".into(), json!(external));
    }
    resource
}

// Reading.

/// One `attribute eq value` of a filter.
struct Test {
    path: Path,
    wanted: String,
}

/// `userName eq "lea@example.org"`, and several joined by `and`: what directories ask.
fn read_filter(filter: &str, is_user: bool) -> Answer<Vec<Test>> {
    let refused = || {
        bad(
            "invalidFilter",
            format!("This filter is not understood: {filter}"),
        )
    };
    let mut tests = Vec::new();
    let mut rest = filter;
    while !rest.trim().is_empty() || tests.is_empty() {
        let Some(found) = TERM.as_ref().and_then(|shape| shape.captures(rest)) else {
            return refused();
        };
        let part = |n: usize| found.get(n).map_or("", |part| part.as_str());
        rest = rest.get(part(0).len()..).unwrap_or("");
        if rest.trim().is_empty() && !part(3).is_empty() {
            return refused();
        }
        let wanted = if part(2).starts_with('"') {
            serde_json::from_str::<String>(part(2)).ok()
        } else {
            Some(part(2).to_lowercase())
        };
        let (Some(wanted), Some(path)) = (wanted, read_path(part(1))?) else {
            return refused();
        };
        if !can_look(&path, is_user) {
            return refused();
        }
        tests.push(Test { path, wanted });
    }
    Ok(tests)
}

/// Whether a filter may look there.
fn can_look(path: &Path, is_user: bool) -> bool {
    let sub = path.sub.as_deref();
    match (path.attribute.as_str(), is_user) {
        ("id" | "externalid" | "displayname", _) | ("username" | "active", true) => {
            path.only.is_none() && sub.is_none()
        }
        ("emails", true) | ("members", false) => {
            sub.is_none_or(|sub| sub == "value")
                && path
                    .only
                    .as_ref()
                    .is_none_or(|(by, _)| by == "type" || by == "primary")
        }
        _ => false,
    }
}

impl Test {
    fn passes(&self, resource: &Value) -> bool {
        let is = |value: &Value| match value {
            // The ids are told apart by their letters' case; a name or an address is not.
            Value::String(text) if ["id", "externalid"].contains(&self.path.attribute.as_str()) => {
                *text == self.wanted
            }
            Value::String(text) => same(text, &self.wanted),
            other => same(&other.to_string(), &self.wanted),
        };
        let name = match self.path.attribute.as_str() {
            "externalid" => "externalId",
            "username" => "userName",
            "displayname" => "displayName",
            name => name,
        };
        match resource.get(name) {
            None => false,
            Some(Value::Array(all)) => {
                all.iter().any(|one| {
                    let chosen = self.path.only.as_ref().is_none_or(|(by, wanted)| {
                        match one.get(by.as_str()) {
                            Some(Value::String(text)) => same(text, wanted),
                            Some(Value::Bool(true)) => same("true", wanted),
                            _ => same("false", wanted),
                        }
                    });
                    chosen && one.get("value").is_some_and(is)
                })
            }
            Some(value) => is(value),
        }
    }
}

/// `attributes` and `excludedAttributes`: a directory leaves out the members of a big group.
fn trimmed(resource: Value, query: &BTreeMap<String, String>) -> Value {
    let names = |key: &str| -> Vec<String> {
        let list = query.get(key).map_or("", String::as_str);
        list.split(',')
            .map(|name| name.trim().split('.').next().unwrap_or("").to_lowercase())
            .filter(|name| !name.is_empty())
            .collect()
    };
    let (only, without) = (names("attributes"), names("excludedAttributes"));
    let Value::Object(all) = resource else {
        return resource;
    };
    let kept: Map<String, Value> = all
        .into_iter()
        .filter(|(key, _)| {
            let name = key.to_lowercase();
            name == "schemas"
                || name == "id"
                || if only.is_empty() {
                    !without.contains(&name)
                } else {
                    only.contains(&name)
                }
        })
        .collect();
    Value::Object(kept)
}

fn page(resources: Vec<Value>, query: &BTreeMap<String, String>) -> Value {
    let number = |key: &str| query.get(key).and_then(|given| given.parse::<i64>().ok());
    let start = usize::try_from(number("startIndex").unwrap_or(1).max(1)).unwrap_or(usize::MAX);
    let count = number("count").map_or(PAGE, |n| usize::try_from(n.max(0)).unwrap_or(PAGE));
    let total = resources.len();
    let shown: Vec<Value> = resources
        .into_iter()
        .skip(start.saturating_sub(1))
        .take(count.min(PAGE))
        .map(|resource| trimmed(resource, query))
        .collect();
    json!({
        "schemas": ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
        "totalResults": total,
        "startIndex": start,
        "itemsPerPage": shown.len(),
        "Resources": shown,
    })
}

fn list(all: Vec<Value>, query: &BTreeMap<String, String>, is_user: bool) -> Answer<ScimReply> {
    let tests = query
        .get("filter")
        .map_or(Ok(Vec::new()), |filter| read_filter(filter, is_user))?;
    let found = all
        .into_iter()
        .filter(|resource| tests.iter().all(|test| test.passes(resource)))
        .collect();
    said(200, page(found, query))
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "every answer of this file is one that may be refused"
)]
fn said(status: u16, body: Value) -> Answer<ScimReply> {
    Ok(ScimReply {
        status,
        body: Some(body),
    })
}

const DONE: ScimReply = ScimReply {
    status: 204,
    body: None,
};

// What we speak.

fn attribute(name: &str, more: Value) -> Value {
    let mut all = json!({
        "name": name, "type": "string", "multiValued": false, "required": false,
        "caseExact": false, "mutability": "readWrite", "returned": "default",
        "uniqueness": "none",
    });
    if let (Some(all), Value::Object(more)) = (all.as_object_mut(), more) {
        all.extend(more);
    }
    all
}

fn schemas(base: &str) -> Vec<Value> {
    let plain = |name: &str| attribute(name, Value::Null);
    let external = attribute("externalId", json!({ "caseExact": true }));
    let unique = json!({ "required": true, "uniqueness": "server" });
    let schema = |id: &str, name: &str, description: &str, attributes: Value| {
        json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
            "id": id, "name": name, "description": description, "attributes": attributes,
            "meta": { "resourceType": "Schema", "location": format!("{base}/Schemas/{id}") },
        })
    };
    vec![
        schema(
            USER,
            "User",
            "A member",
            json!([
                attribute("userName", unique.clone()),
                external,
                plain("displayName"),
                attribute(
                    "name",
                    json!({
                        "type": "complex",
                        "subAttributes": [plain("formatted"), plain("givenName"), plain("familyName")],
                    })
                ),
                attribute(
                    "emails",
                    json!({
                        "type": "complex", "multiValued": true,
                        "subAttributes": [
                            plain("value"), plain("type"),
                            attribute("primary", json!({ "type": "boolean" })),
                        ],
                    })
                ),
                attribute("active", json!({ "type": "boolean" })),
            ]),
        ),
        schema(
            GROUP,
            "Group",
            "A team",
            json!([
                attribute("displayName", unique),
                external,
                attribute(
                    "members",
                    json!({
                        "type": "complex", "multiValued": true,
                        "subAttributes": [
                            attribute("value", json!({ "caseExact": true, "mutability": "immutable" })),
                        ],
                    })
                ),
            ]),
        ),
    ]
}

/// The three resources that say what this service does; `None` for another path.
fn about(kind: &str, id: Option<&str>, base: &str) -> Option<Value> {
    let listed = |all: Vec<Value>| match id {
        None => Some(page(all, &BTreeMap::new())),
        Some(id) => all
            .into_iter()
            .find(|one| one.get("id") == Some(&json!(id))),
    };
    match kind {
        "Schemas" => listed(schemas(base)),
        "ResourceTypes" => listed(
            [("User", USER), ("Group", GROUP)]
                .into_iter()
                .map(|(name, schema)| {
                    json!({
                        "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
                        "id": name, "name": name, "endpoint": format!("/{name}s"), "schema": schema,
                        "meta": {
                            "resourceType": "ResourceType",
                            "location": format!("{base}/ResourceTypes/{name}"),
                        },
                    })
                })
                .collect(),
        ),
        "ServiceProviderConfig" if id.is_none() => Some(json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
            "patch": { "supported": true },
            "bulk": { "supported": false, "maxOperations": 0, "maxPayloadSize": 0 },
            "filter": { "supported": true, "maxResults": PAGE },
            "changePassword": { "supported": false },
            "sort": { "supported": false },
            "etag": { "supported": false },
            "authenticationSchemes": [{
                "type": "oauthbearertoken",
                "name": "Directory token",
                "description": "The token that `stackforge sign-in directory` gives",
                "primary": true,
            }],
            "meta": {
                "resourceType": "ServiceProviderConfig",
                "location": format!("{base}/ServiceProviderConfig"),
            },
        })),
        _ => None,
    }
}

// Answering.

impl Members {
    /// Answers one request of the directory, whose token was checked. A request that is refused
    /// changes nothing.
    ///
    /// # Errors
    /// When the store fails.
    pub fn scim(&self, request: &ScimRequest<'_>, now: i64) -> Result<ScimReply, MemberError> {
        let whole = self.conn.unchecked_transaction()?;
        match self.scim_answer(request, now) {
            Ok(reply) => {
                whole.commit()?;
                Ok(reply)
            }
            Err(Refusal::Said(status, kind, detail)) => Ok(scim_error(status, kind, &detail)),
            Err(Refusal::Store(error)) => Err(error),
        }
    }

    fn scim_answer(&self, request: &ScimRequest<'_>, now: i64) -> Answer<ScimReply> {
        let body = if request.body.is_empty() {
            None
        } else {
            match serde_json::from_slice::<Value>(request.body) {
                Ok(body) => Some(body),
                Err(_) => return bad("invalidSyntax", "The request is not JSON."),
            }
        };
        let path = request.path;
        let path = path.strip_prefix('/').unwrap_or(path);
        let mut parts = path.strip_suffix('/').unwrap_or(path).split('/');
        let (kind, id) = (parts.next().unwrap_or(""), parts.next());
        if parts.next().is_some() {
            return Err(gone());
        }
        match kind {
            "Users" => self.scim_users(request, body.as_ref(), id, now),
            "Groups" => self.scim_groups(request, body.as_ref(), id),
            _ => {
                let found = about(kind, id, request.base).ok_or_else(gone)?;
                if request.method != "GET" {
                    return no_method("GET.");
                }
                said(200, found)
            }
        }
    }

    /// Someone the directory let go of is nobody to it, until it sends them again.
    fn scim_seen(&self) -> Answer<Vec<Listed>> {
        let mut people = self.listed()?;
        people.retain(|p| p.kept.is_some() || p.active);
        Ok(people)
    }

    fn scim_user(&self, id: &str) -> Answer<Listed> {
        let mut people = self.scim_seen()?.into_iter();
        people.find(|p| p.id == id).ok_or_else(gone)
    }

    fn scim_users(
        &self,
        request: &ScimRequest<'_>,
        body: Option<&Value>,
        id: Option<&str>,
        now: i64,
    ) -> Answer<ScimReply> {
        let base = request.base;
        let Some(id) = id else {
            let mut person = Person {
                kept: Kept::default(),
                active: true,
            };
            return match request.method {
                "GET" => {
                    let people = self.scim_seen()?;
                    let all = people.iter().map(|p| person_resource(p, base)).collect();
                    list(all, request.query, true)
                }
                "POST" => {
                    person.every(body, Kind::Replace)?;
                    let id = self.scim_save(None, person, now)?;
                    said(201, person_resource(&self.scim_user(&id)?, base))
                }
                _ => no_method("GET or POST."),
            };
        };
        let before = self.scim_user(id)?;
        let person = match request.method {
            "GET" => {
                return said(200, trimmed(person_resource(&before, base), request.query));
            }
            "DELETE" => {
                keep_an_admin(&self.listed()?, id)?;
                self.release_listed(id)?;
                return Ok(DONE);
            }
            "PATCH" => {
                let mut person = shown(&before);
                person.operations(body)?;
                person
            }
            "PUT" => {
                // The id at the directory is what a sign-in is matched by: leaving it out does
                // not end it.
                let mut person = Person {
                    kept: Kept {
                        external_id: before.kept.and_then(|kept| kept.external_id),
                        ..Kept::default()
                    },
                    active: before.active,
                };
                person.every(body, Kind::Replace)?;
                person
            }
            _ => return no_method("GET, PUT, PATCH or DELETE."),
        };
        self.scim_save(Some(id), person, now)?;
        said(200, person_resource(&self.scim_user(id)?, base))
    }

    fn scim_save(&self, id: Option<&str>, person: Person, now: i64) -> Answer<String> {
        let next = written(person)?;
        let user_name = next.kept.user_name.as_deref().unwrap_or("");
        let people = self.listed()?;
        let has = |p: &Listed| {
            let known = p.kept.as_ref().and_then(|kept| kept.user_name.as_deref());
            p.email == next.email || same(known.unwrap_or(&p.email), user_name)
        };
        // Someone who is here without the directory is taken over by it, rather than there twice.
        let found = id.or_else(|| {
            let here = people.iter().find(|p| p.kept.is_none() && has(p));
            here.map(|p| p.id.as_str())
        });
        if people
            .iter()
            .any(|p| Some(p.id.as_str()) != found && has(p))
        {
            return taken("Another member has this address or userName.");
        }
        if let (false, Some(id)) = (next.active, found) {
            keep_an_admin(&people, id)?;
        }
        Ok(self.save_listed(found, &next, now)?)
    }

    fn scim_group(&self, id: &str) -> Answer<ListedTeam> {
        let mut teams = self.listed_teams()?.into_iter();
        teams.find(|team| team.id == id).ok_or_else(gone)
    }

    fn scim_groups(
        &self,
        request: &ScimRequest<'_>,
        body: Option<&Value>,
        id: Option<&str>,
    ) -> Answer<ScimReply> {
        let base = request.base;
        let Some(id) = id else {
            return match request.method {
                "GET" => {
                    let teams = self.listed_teams()?;
                    let all = teams.iter().map(|t| team_resource(t, base)).collect();
                    list(all, request.query, false)
                }
                "POST" => {
                    let mut team = Team {
                        name: None,
                        external: None,
                        members: Vec::new(),
                    };
                    team.every(body, Kind::Replace)?;
                    let id = self.scim_save_team(None, team)?;
                    said(201, team_resource(&self.scim_group(&id)?, base))
                }
                _ => no_method("GET or POST."),
            };
        };
        let before = self.scim_group(id)?;
        match request.method {
            "GET" => said(200, trimmed(team_resource(&before, base), request.query)),
            "DELETE" => {
                self.remove_listed_team(id)?;
                Ok(DONE)
            }
            "PATCH" => {
                let mut team = Team {
                    name: Some(before.name),
                    external: before.external,
                    members: before.members,
                };
                team.operations(body)?;
                self.scim_save_team(Some(id), team)?;
                // The members of a big group are not sent back at each change.
                Ok(DONE)
            }
            "PUT" => {
                let mut team = Team {
                    name: None,
                    external: before.external,
                    members: Vec::new(),
                };
                team.every(body, Kind::Replace)?;
                self.scim_save_team(Some(id), team)?;
                said(200, team_resource(&self.scim_group(id)?, base))
            }
            _ => no_method("GET, PUT, PATCH or DELETE."),
        }
    }

    fn scim_save_team(&self, before: Option<&str>, team: Team) -> Answer<String> {
        let Some(name) = team.name else {
            return bad("invalidValue", "displayName is needed.");
        };
        let ours = self.built_in_teams()?;
        if ours.iter().any(|(_, its)| same(its, &name)) {
            return taken(format!(
                "{name} is a team of Stackforge, that no directory changes: give the group another name."
            ));
        }
        let teams = self.listed_teams()?;
        if teams
            .iter()
            .any(|t| Some(t.id.as_str()) != before && same(&t.name, &name))
        {
            return taken("Another team has this name.");
        }
        let people = self.listed()?;
        let known: std::collections::BTreeSet<&str> =
            people.iter().map(|p| p.id.as_str()).collect();
        if let Some(stranger) = team.members.iter().find(|id| !known.contains(id.as_str())) {
            return bad("invalidValue", format!("There is no member {stranger}."));
        }
        let id = before.map_or_else(
            || {
                let ours = ours.iter().map(|(id, _)| id.as_str());
                let ids: Vec<&str> = ours.chain(teams.iter().map(|t| t.id.as_str())).collect();
                team_id(&name, &ids)
            },
            str::to_owned,
        );
        self.save_listed_team(&ListedTeam {
            id: id.clone(),
            name,
            external: team.external,
            members: team.members,
        })?;
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::{Grant, Method, SessionPolicy, Subject};

    use super::*;
    use crate::{Company, CompanyAccount};

    const T0: i64 = 1_800_000_000;
    const BASE: &str = "https://acme.example/scim/v2";

    fn ask(members: &Members, method: &str, path: &str, body: &str) -> ScimReply {
        let url = url_parts(path);
        let request = ScimRequest {
            method,
            path: &url.0,
            query: &url.1,
            body: body.as_bytes(),
            base: BASE,
        };
        members.scim(&request, T0).unwrap()
    }

    /// The path and the query of a step; only `%XX` is escaped there.
    fn url_parts(path: &str) -> (String, BTreeMap<String, String>) {
        let plain = |text: &str| {
            let (mut bytes, mut rest) = (Vec::new(), text.as_bytes());
            while let Some((first, after)) = rest.split_first() {
                rest = after;
                if *first == b'%' {
                    let (hex, after) = rest.split_at(2);
                    let hex = std::str::from_utf8(hex).unwrap();
                    bytes.push(u8::from_str_radix(hex, 16).unwrap());
                    rest = after;
                } else {
                    bytes.push(*first);
                }
            }
            String::from_utf8(bytes).unwrap()
        };
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let query = query.split('&').filter_map(|pair| pair.split_once('='));
        let query = query.map(|(key, value)| (plain(key), plain(value)));
        (path.to_owned(), query.collect())
    }

    #[test]
    fn a_directory_is_answered_as_in_typescript() {
        let conversation: Value =
            serde_json::from_str(include_str!("../../../fixtures/scim/conversation.json")).unwrap();
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ada = members
            .add_person("ada@example.org", Some("Ada"), false, T0)
            .unwrap();
        members.add_to_team("admin", &ada).unwrap();
        members.put_team("sales", "Sales").unwrap();
        members.add_to_team("sales", &ada).unwrap();
        members
            .invite("tom@example.org", &["sales"], None, T0)
            .unwrap();
        let mut ids = vec![("$ada".to_owned(), ada)];
        for step in conversation["steps"].as_array().unwrap() {
            let name = step["name"].as_str().unwrap();
            let known = |text: &str| {
                ids.iter()
                    .fold(text.replace("%24", "$"), |all, (name, id)| {
                        all.replace(name, id)
                    })
            };
            let body = step.get("body").map_or(String::new(), Value::to_string);
            let reply = ask(
                &members,
                step["method"].as_str().unwrap(),
                &known(step["path"].as_str().unwrap()),
                &known(&body),
            );
            let said = reply.body.unwrap_or(Value::Null);
            let wanted = &step["reply"];
            if let (201, Some(new)) = (reply.status, wanted["id"].as_str())
                && new.starts_with('$')
            {
                ids.push((new.to_owned(), said["id"].as_str().unwrap().to_owned()));
            }
            let said = ids
                .iter()
                .fold(said.to_string(), |all, (name, id)| all.replace(id, name));
            let mut said: Value = serde_json::from_str(&said).unwrap();
            // Ids made in the same millisecond come in any order.
            if let Some(people) = said.get_mut("members").and_then(Value::as_array_mut) {
                people.sort_by_key(|person| person["value"].to_string());
            }
            assert_eq!(json!(reply.status), step["status"], "{name}: {said}");
            assert_eq!(&said, wanted, "{name}");
        }
    }

    #[test]
    fn turning_someone_off_ends_their_sessions_and_a_team_leaves_no_access() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let new = ask(
            &members,
            "POST",
            "/Users",
            r#"{"userName":"lea@example.org"}"#,
        );
        let id = new.body.unwrap()["id"].as_str().unwrap().to_owned();
        let (_, token) = members.start_session(&id, Method::EmailCode, T0).unwrap();
        assert!(members.session(&token, T0).is_ok());
        let off = r#"{"Operations":[{"op":"Replace","path":"active","value":"False"}]}"#;
        assert_eq!(
            ask(&members, "PATCH", &format!("/Users/{id}"), off).status,
            200
        );
        assert!(members.session(&token, T0).is_err());

        let sales = r#"{"displayName":"Sales"}"#;
        assert_eq!(ask(&members, "POST", "/Groups", sales).status, 201);
        let team = Subject::parse("team:sales").unwrap();
        members.set_app_grant("app", &team, &Grant::All).unwrap();
        assert_eq!(ask(&members, "DELETE", "/Groups/sales", "").status, 204);
        ask(&members, "POST", "/Groups", sales);
        let left = members.app_grants("app").unwrap();
        assert!(left.is_none_or(|grants| grants.is_empty()));
        assert_eq!(ask(&members, "POST", "/Users", "{").status, 400);
    }

    #[test]
    fn a_new_token_replaces_the_other_at_its_first_use() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        assert_eq!(members.directory().unwrap(), None);
        let first = members.new_directory_token("cli", T0).unwrap();
        assert!(members.directory_opens(&first, T0).unwrap());
        let second = members.new_directory_token("cli", T0).unwrap();
        assert!(members.directory_opens(&first, T0).unwrap());
        assert!(members.directory_opens(&second, T0 + 1).unwrap());
        assert!(!members.directory_opens(&first, T0 + 1).unwrap());
        assert_eq!(members.directory().unwrap().unwrap().used, Some(T0 + 1));
        members.end_directory().unwrap();
        assert!(!members.directory_opens(&second, T0).unwrap());
    }

    #[test]
    fn a_sign_in_finds_whom_the_directory_named() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        members
            .declare_company(Some(&Company {
                issuer: "https://id.acme.example".into(),
                client_id: "a".into(),
                name: "Acme".into(),
                domain: None,
                by_address: false,
                required: false,
                assistants: false,
                service: json!({}),
                refusal: None,
            }))
            .unwrap();
        let account = |subject| CompanyAccount {
            issuer: "https://id.acme.example",
            subject,
            email: None,
            name: None,
        };
        let sign_in = |subject| members.company_person(account(subject), None, T0).ok();
        let lea = r#"{"userName":"lea@example.org","externalId":"u-1"}"#;
        let new = ask(&members, "POST", "/Users", lea).body.unwrap();
        let id = new["id"].as_str().unwrap().to_owned();
        assert_eq!(sign_in("u-1"), Some(id.clone()));
        assert_eq!(sign_in("u-2"), None);
        // Hired again, with a new account at the company: the old one is nobody's.
        let again = r#"{"Operations":[{"op":"replace","value":{"externalId":"u-2"}}]}"#;
        ask(&members, "PATCH", &format!("/Users/{id}"), again);
        assert_eq!(sign_in("u-2"), Some(id));
        assert_eq!(sign_in("u-1"), None);
    }
}
