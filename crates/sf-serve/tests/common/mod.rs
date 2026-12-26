//! What the tests of the host share: a host opened on a recording header (in memory, with its
//! clock fixed), as the recordings and the conformance guarantees describe it.

use std::collections::{BTreeMap, VecDeque};
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

use serde_json::{Value, json};
use sf_ai::{AiBook, Gateway, Keys, NotReached, Provider, ProviderReply, WireRequest};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult, ResourceKind, canonical_json};
use sf_host::{
    AppBridges, BridgeEvent, BridgeRequest, Bridges, Clock, Connection, Connections, DatabaseQuery,
    Directory, FixedSecrets, Host, Integrity, Mailbox, Migration, Outside, OutsideReply,
    OutsideRequest, People, Person, PersonKind, Resource, Setup, Storage, TicketBook, Vault,
    WebhookTarget, WebhookTargets,
};
use sf_jobs::Jobs;

/// A host for a recording header (`fixtures/host-api`) or a guarantee's header.
pub fn host_for(header: &Value) -> Host {
    let resources = header["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let mut resource = Resource::new(
                ResourceKind::parse(r["kind"].as_str().unwrap()).unwrap(),
                r["name"].as_str().unwrap(),
            );
            resource.data_domain = r["data_domain"].as_str().map(str::to_owned);
            resource.read_only = r["data_mode"].as_str() == Some("read");
            resource.per_person = r["scope"].as_str() == Some("person");
            resource.write = r["write"].as_bool() == Some(true);
            resource.migrations = r["migrations"]
                .as_array()
                .map(|m| {
                    m.iter()
                        .enumerate()
                        .map(|(i, sql)| Migration {
                            name: format!("{i:04}"),
                            sql: sql.as_str().unwrap().to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            resource
        })
        .collect();
    let tickets = header["tickets"].as_object().cloned().unwrap_or_default();
    let tickets = TicketBook::with_hops(tickets.into_iter().map(|(ticket, actor)| {
        let id = actor["id"].as_str().unwrap().to_owned();
        let hops = u32::try_from(actor["hops"].as_u64().unwrap_or(0)).unwrap();
        let actor = match actor["kind"].as_str() {
            Some("user") => Actor::User(id),
            Some("app") => Actor::App(id),
            _ => Actor::Job(id),
        };
        (ticket, actor, hops)
    }));
    let setup = Setup {
        app_id: header["app"]["id"].as_str().unwrap().to_owned(),
        app_version: header["app"]["version"].as_str().unwrap().to_owned(),
        host_version: "0.0.0".to_owned(),
        resources,
        agreements: header["agreements"]
            .as_array()
            .map(|a| a.iter().map(|d| d.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
        secrets: header["secrets"]
            .as_object()
            .map(|s| {
                s.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
            .into_iter()
            .collect(),
        vault: Some(Vault(Arc::new(FixedSecrets {
            person: header["person_secrets"]
                .as_object()
                .map(|people| {
                    people
                        .iter()
                        .map(|(person, values)| {
                            let values = values
                                .as_object()
                                .unwrap()
                                .iter()
                                .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
                                .collect();
                            (person.clone(), values)
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }))),
        grants: header["grants"]
            .as_array()
            .map(|a| a.iter().map(|g| g.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
        people: People::Listed(directory(header)),
        integrity: Integrity::parse(header["integrity"].as_str().unwrap_or("development")).unwrap(),
        clock: Clock::Fixed(header["now"].as_str().unwrap().to_owned()),
        network: header["network"]
            .as_array()
            .map(|n| n.iter().map(|t| t.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
    };
    let jobs = Arc::new(Jobs::memory().unwrap());
    let mut host = Host::open(setup, &Storage::Memory, Arc::new(tickets), Some(jobs))
        .unwrap()
        .0;
    for (name, limit) in header["quotas"].as_object().into_iter().flatten() {
        host.set_quota(name, limit.as_i64()).unwrap();
    }
    host.serve_outside(Arc::new(RecordedOutside(header["outside"].clone())));
    let delivered: BTreeMap<String, usize> =
        serde_json::from_value(header["publishes"].clone()).unwrap_or_default();
    let uses = sf_host::EnclaveUse::list(&header["enclave"]);
    let agreed = RecordedAgreements(uses.clone(), header["agreements"].clone());
    host.serve_enclave(uses, &[7; 32], Arc::new(agreed));
    host.serve_settings(Arc::new(RecordedSettings(
        header["settings"].as_array().cloned().unwrap_or_default(),
    )));
    host.serve_connections(Arc::new(RecordedConnections(header.clone())));
    let leaving = header["leaving"].as_array().into_iter().flatten();
    host.serve_webhooks_out(
        leaving.map(|e| e.as_str().unwrap().to_owned()).collect(),
        Some(Arc::new(RecordedWebhooks(header["webhooks_out"].clone()))),
    );
    let computes = header["computes"].as_array().into_iter().flatten();
    let computes = computes.map(|name| {
        let compute = json!({
            "tools": "python", "script": "worker/compute/sum.py", "size": "small",
            "timeoutSeconds": 60, "outputs": [],
        });
        let name = name.as_str().unwrap().to_owned();
        (name, serde_json::from_value(compute).unwrap())
    });
    host.serve_computes(computes.collect(), std::path::Path::new(""));
    if !header["ai"].is_null() {
        host.serve_ai(recorded_ai(&header["ai"], header["now"].as_str().unwrap()));
    }
    if let Some(sign_up) = header["guests"]["signUp"].as_str() {
        host.serve_guests(sf_host::GuestEntry {
            app: "shop".to_owned(),
            open: sign_up == "open",
            targets: Vec::new(),
            mail: Arc::new(NoMail),
        });
    }
    host.serve_bridges(
        AppBridges {
            publishes: delivered.keys().cloned().collect(),
            ..AppBridges::from_manifest(&json!({ "bridges": { "consumes": header["bridges"] } }))
        },
        Arc::new(RecordedApps {
            providers: header["providers"].clone(),
            delivered,
        }),
    );
    host
}

/// A recording mails nobody.
struct NoMail;

impl sf_host::GuestMail for NoMail {
    fn origin(&self) -> String {
        "https://shop-public.moreau.test".to_owned()
    }
    fn send(&self, _to: &str, _subject: &str, _text: &str, _ttl: i64) {}
}

/// The AI of a recording: its settings, and providers that answer each call in turn
/// (`recordedAi` of host-core).
fn recorded_ai(ai: &Value, now: &str) -> Arc<Gateway> {
    let now = now.to_owned();
    let keys = Box::new(MemoryKeys::default());
    let book = AiBook::open(None, keys, Box::new(move || now.clone())).unwrap();
    book.set(&ai["settings"], "admin").unwrap();
    let answers = ai["answers"].as_array().cloned().unwrap_or_default();
    let provider = RecordedProvider(Mutex::new(answers.into()));
    Arc::new(Gateway::new(Arc::new(book), Box::new(provider)))
}

#[derive(Default)]
struct MemoryKeys(Mutex<BTreeMap<String, String>>);

impl Keys for MemoryKeys {
    fn known(&self) -> Result<Vec<String>, HostError> {
        Ok(self.0.lock().unwrap().keys().cloned().collect())
    }
    fn open(&self, source: &str) -> Result<Option<String>, HostError> {
        Ok(self.0.lock().unwrap().get(source).cloned())
    }
    fn set(&self, source: &str, key: &str, _by: &str) -> Result<(), HostError> {
        self.0.lock().unwrap().insert(source.into(), key.into());
        Ok(())
    }
    fn delete(&self, source: &str, _by: &str) -> Result<(), HostError> {
        self.0.lock().unwrap().remove(source);
        Ok(())
    }
}

struct RecordedProvider(Mutex<VecDeque<Value>>);

impl Provider for RecordedProvider {
    fn post(&self, _request: &WireRequest, _within: Duration) -> Result<ProviderReply, NotReached> {
        let answer = self.0.lock().unwrap().pop_front();
        let answer = answer.ok_or(NotReached::Unreachable)?;
        Ok(ProviderReply {
            status: u16::try_from(answer["status"].as_u64().unwrap_or(200)).unwrap(),
            retry_after: None,
            body: Box::new(Cursor::new(answer["body"].as_str().unwrap().to_owned())),
        })
    }
    fn wait(&self, _duration: Duration) {}
}

/// The connections of a recording: the app's, and each person's.
struct RecordedSettings(Vec<Value>);

impl sf_host::SettingSource for RecordedSettings {
    fn given(&self) -> Result<Vec<Value>, sf_core::host::HostError> {
        Ok(self.0.clone())
    }
}

struct RecordedConnections(Value);

impl Connections for RecordedConnections {
    fn connection(
        &self,
        name: &str,
        person: Option<&str>,
        _stale: Option<&str>,
    ) -> Result<Option<Connection>, HostError> {
        let found = match person {
            Some(person) => &self.0["person_connections"][person][name],
            None => &self.0["connections"][name],
        };
        Ok(serde_json::from_value(found.clone()).unwrap())
    }
}

/// The addresses of a recording: the events each one listens to, its url and its secrets.
struct RecordedWebhooks(Value);

impl WebhookTargets for RecordedWebhooks {
    fn listening(&self, event: &str) -> Result<Vec<String>, HostError> {
        let given = self.0.as_object().into_iter().flatten();
        Ok(given
            .filter(|(_, to)| to["events"].as_array().unwrap().contains(&json!(event)))
            .map(|(id, _)| id.clone())
            .collect())
    }

    fn open(&self, id: &str, event: &str) -> Result<Option<WebhookTarget>, HostError> {
        let listens = self.listening(event)?.iter().any(|one| one == id);
        Ok(listens.then(|| serde_json::from_value(self.0[id].clone()).unwrap()))
    }

    fn tried(&self, _id: &str, _at: &str, _status: Option<u16>) -> Result<(), HostError> {
        Ok(())
    }
}

/// The world outside of a recording: each address answers what the header says, any other is
/// unreachable (`recordedOutside` of host-core).
struct RecordedOutside(Value);

impl Outside for RecordedOutside {
    /// One row, which says what was received (`recordedDatabase` of host-core).
    fn query(&self, query: &DatabaseQuery<'_>) -> OpResult {
        let address = query.address;
        let engine = sf_sql::Engine::of(address.engine).unwrap();
        sf_sql::check(engine, query.sql, query.write)?;
        let received = canonical_json(&json!({
            "engine": address.engine,
            "host": address.host,
            "port": address.port,
            "database": address.database,
            "user": query.user,
            "password": query.password,
            "write": query.write,
            "sql": query.sql,
            "params": query.params,
        }));
        Ok(json!({
            "columns": ["received"],
            "rows": [[received]],
            "affected": 1,
            "inserted": null,
        }))
    }

    fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
        let fails = |kind| Err(HostError::new(kind, "The address did not answer."));
        let headers = |list: &Value| -> Vec<(String, String)> {
            list.as_array()
                .into_iter()
                .flatten()
                .map(|h| {
                    let text = |key: &str| h[key].as_str().unwrap().to_owned();
                    (text("name"), text("value"))
                })
                .collect()
        };
        let Some(answer) = self.0.get(&request.url) else {
            return fails(ErrorKind::Unavailable);
        };
        match answer["fails"].as_str() {
            Some("timeout") => return fails(ErrorKind::Timeout),
            Some(_) => return fails(ErrorKind::Unavailable),
            None => {}
        }
        let body = if answer["echo"] == json!(true) {
            json!({
                "body": STANDARD.encode(request.body.as_deref().unwrap_or_default()),
                "headers": request.headers.iter()
                    .map(|(name, value)| json!({ "name": name, "value": value }))
                    .collect::<Vec<_>>(),
                "method": request.method,
                "url": request.url,
            })
            .to_string()
        } else {
            answer["body"].as_str().unwrap_or_default().to_owned()
        };
        Ok(OutsideReply {
            status: u16::try_from(answer["status"].as_u64().unwrap_or(200)).unwrap(),
            headers: headers(&answer["headers"]),
            body: body.into_bytes(),
        })
    }
}

/// The other apps of a recording: found and checked as on a server, then their stand-in answers
/// (`recordedBridge` of host-core).
struct RecordedApps {
    providers: Value,
    /// How many apps each event reaches.
    delivered: BTreeMap<String, usize>,
}

impl Bridges for RecordedApps {
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult {
        let provides = self.providers.get(&request.consumed.app);
        request.consumed.resolve(provides)?;
        let stand_in = &provides.unwrap()[&request.consumed.operation];
        if let Some(error) = stand_in.get("error") {
            return Ok(json!({ "error": error }));
        }
        Ok(
            json!({ "output": stand_in.get("output").cloned().unwrap_or_else(
            || json!({ "input": request.input, "person": request.person.unwrap_or(request.from) })
        ) }),
        )
    }

    fn publish(&self, event: &BridgeEvent<'_>) -> Result<usize, HostError> {
        Ok(self.delivered.get(event.name).copied().unwrap_or(0))
    }
}

/// The directory of a header: its people and teams.
fn directory(header: &Value) -> Directory {
    let text = |v: &Value| v.as_str().map(str::to_owned);
    let people = header["people"]
        .as_object()
        .map(|p| {
            p.iter()
                .map(|(id, m)| {
                    let person = Person {
                        mailbox: Mailbox {
                            email: m["email"].as_str().unwrap().to_owned(),
                            name: text(&m["name"]),
                        },
                        kind: PersonKind::parse(m["kind"].as_str().unwrap_or("member")).unwrap(),
                        teams: m["teams"]
                            .as_array()
                            .map(|t| t.iter().map(|t| t.as_str().unwrap().to_owned()).collect())
                            .unwrap_or_default(),
                        locale: text(&m["locale"]),
                        time_zone: text(&m["time_zone"]),
                        disabled: m["disabled"].as_bool().unwrap_or(false),
                    };
                    (id.clone(), person)
                })
                .collect()
        })
        .unwrap_or_default();
    let teams = header["teams"]
        .as_object()
        .map(|t| {
            t.iter()
                .map(|(id, team)| (id.clone(), team["name"].as_str().unwrap().to_owned()))
                .collect()
        })
        .unwrap_or_default();
    Directory { people, teams }
}

/// On all that the app asks for, in the domains signed for.
struct RecordedAgreements(Vec<sf_host::EnclaveUse>, Value);

impl sf_host::Agreements for RecordedAgreements {
    fn on(&self, domain: &str) -> Option<sf_host::EnclaveUse> {
        let mut agreed = self.1.as_array().into_iter().flatten();
        let one = self.0.iter().find(|u| u.domain == domain).cloned();
        one.filter(|_| agreed.any(|d| d == domain))
    }
}
