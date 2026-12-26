//! What apps do for each other (`bridges` of the manifest): calls of an operation another app
//! publishes, and events of one that start runs in others. The host checks what the manifest
//! declares, the permission and who asks; the server ([`Bridges`]) finds the other app.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult, limits};

use crate::work::{self, Starter};
use crate::{Host, Integrity, check, disk, internal};

const CONSUME: &str = "bridges.consume";
const UNATTENDED: &str = "bridges.unattended";
/// How many apps may lead each other to a call or an event (`BRIDGE_HOPS` of the contract): two
/// apps that react to each other stop there.
const BRIDGE_HOPS: u32 = 8;

/// An operation or an event of another app the manifest consumes (`bridges.consumes`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Consumed {
    pub app: String,
    pub operation: String,
    pub major: u64,
    pub hash: String,
    /// A job may call it, for the app itself.
    pub unattended: bool,
    /// An event the app is told of, not an operation it calls.
    pub event: bool,
}

impl Consumed {
    fn read(c: &Value) -> Option<Self> {
        let says = |key: &str| c.get(key).and_then(Value::as_bool) == Some(true);
        Some(Self {
            app: c.get("app")?.as_str()?.to_owned(),
            operation: c.get("operation")?.as_str()?.to_owned(),
            major: c.get("major")?.as_u64()?,
            hash: c.get("hash")?.as_str()?.to_owned(),
            unattended: says("unattended"),
            event: says("event"),
        })
    }

    /// Checks this operation against what the provider publishes now (its manifest's
    /// `bridges.provides`, `None` when it is not installed): the action to run, or the refusal.
    ///
    /// # Errors
    /// `unavailable` without a provider; `precondition_failed` when the operation is gone, is an
    /// event, its major version or hash changed, or it is no longer open to an app by itself.
    pub fn resolve(&self, provides: Option<&Value>) -> Result<String, HostError> {
        let action = self.published(provides)?.get("action");
        action
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| {
                changed(format!(
                    "{} / {} is an event: nobody calls it.",
                    self.app, self.operation
                ))
            })
    }

    fn published<'v>(&self, provides: Option<&'v Value>) -> Result<&'v Value, HostError> {
        let name = format!("{} / {}", self.app, self.operation);
        let Some(provides) = provides else {
            return Err(HostError::new(
                ErrorKind::Unavailable,
                format!(
                    "The app {} is not installed in this Organization.",
                    self.app
                ),
            ));
        };
        let Some(op) = provides.get(&self.operation) else {
            return Err(changed(format!(
                "The installed version of {} publishes no operation {}.",
                self.app, self.operation
            )));
        };
        let major = op
            .get("version")
            .and_then(Value::as_str)
            .and_then(|v| v.split('.').next())
            .and_then(|m| m.parse::<u64>().ok())
            .unwrap_or(0);
        if major != self.major {
            return Err(changed(format!(
                "{name} is at major version {major}; this app was built for {}.",
                self.major
            )));
        }
        if op.get("hash").and_then(Value::as_str) != Some(self.hash.as_str()) {
            return Err(changed(format!(
                "The contract of {name} changed since this app was built (SF2008)."
            )));
        }
        if self.unattended && op.get("unattended").and_then(Value::as_bool) != Some(true) {
            return Err(changed(format!(
                "{name} is no longer open to an app that calls it by itself."
            )));
        }
        Ok(op)
    }
}

fn changed(message: String) -> HostError {
    HostError::new(ErrorKind::PreconditionFailed, message)
}

/// The bridges of an app, from its manifest.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AppBridges {
    /// What it consumes of other apps, by the name it gives it.
    pub consumes: BTreeMap<String, Consumed>,
    /// The names of the events it publishes.
    pub publishes: BTreeSet<String>,
    /// Its handlers of other apps' events: the name of what they consume.
    pub handlers: BTreeMap<String, String>,
}

impl AppBridges {
    /// The `bridges` of a manifest; entries that do not read are left out (the manifest's schema
    /// refuses them first).
    #[must_use]
    pub fn from_manifest(manifest: &Value) -> Self {
        let entries = |key: &str| {
            manifest
                .get("bridges")
                .and_then(|bridges| bridges.get(key))
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
        };
        Self {
            consumes: entries("consumes")
                .filter_map(|(name, c)| Some((name.clone(), Consumed::read(c)?)))
                .collect(),
            publishes: entries("provides")
                .filter(|(_, op)| op.get("event").is_some_and(Value::is_string))
                .map(|(name, _)| name.clone())
                .collect(),
            handlers: entries("handlers")
                .filter_map(|(name, h)| Some((name.clone(), h.get("on")?.as_str()?.to_owned())))
                .collect(),
        }
    }
}

/// One call of another app's operation, once the host passed its Trust checks.
#[derive(Debug, Clone)]
pub struct BridgeRequest<'a> {
    /// The calling app.
    pub from: &'a str,
    /// The name it consumes the operation under.
    pub name: &'a str,
    pub consumed: &'a Consumed,
    pub input: &'a Value,
    /// The person of the ticket: the provider runs with their access. `None`: the app calls by
    /// itself, with the access of that one action.
    pub person: Option<&'a str>,
    /// How many apps led each other to this call, before it.
    pub hops: u32,
    pub request_id: Option<&'a str>,
}

/// An event an app tells the others of.
#[derive(Debug, Clone)]
pub struct BridgeEvent<'a> {
    /// The app it happened in.
    pub from: &'a str,
    /// The name it is published under.
    pub name: &'a str,
    /// Its id: told twice, it starts the same runs.
    pub id: &'a str,
    pub at: &'a str,
    pub data: &'a Value,
    /// How many apps led each other to it.
    pub hops: u32,
}

/// The server side of the bridges: finds the other app in the Organization, checks it with
/// [`Consumed::resolve`], and runs the operation.
pub trait Bridges: Send + Sync {
    /// The provider's answer: `{ "output": .. }`, or its own refusal `{ "error": { code, message } }`.
    ///
    /// # Errors
    /// When the provider cannot be reached as built (`unavailable`, `precondition_failed`).
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult;

    /// Tells the apps that consume the event ([`Host::hear`]): how many of them have work to do.
    ///
    /// # Errors
    /// When one of them could not keep it: the event is told again, which changes nothing for
    /// the others.
    fn publish(&self, event: &BridgeEvent<'_>) -> Result<usize, HostError>;
}

impl Host {
    /// A bridge call: a consumed operation, the permission `bridges.consume`, an unmodified host
    /// and a person's ticket; then the provider, audited either way with the name of the
    /// operation as the resource. A job may call too, for the app itself, when the manifest says
    /// so (`unattended`) and `bridges.unattended` is granted. An app called that way may not.
    pub(crate) fn bridge_op(&self, call: &check::Call, actor: &Actor) -> OpResult {
        // The audit names the permission of every refusal; the reply, only when it is what lacks.
        let deny = |error: HostError| {
            let permission = error.permission.as_deref().unwrap_or(CONSUME);
            let reason = Some(error.kind.as_str());
            self.record(call, "deny", reason, actor, None, Some(permission));
            Err(error)
        };
        let name = call.resource.clone().unwrap_or_default();
        let found = self
            .bridges
            .as_ref()
            .and_then(|(own, bridges)| own.consumes.get(&name).map(|c| (c, bridges)));
        let Some((consumed, bridges)) = found else {
            return deny(undeclared(
                &name,
                format!("The bridge `{name}` is not consumed in the manifest."),
            ));
        };
        if !self.granted(CONSUME) {
            return deny(not_granted(CONSUME));
        }
        if self.integrity() == Integrity::Modified {
            return deny(paused());
        }
        let alone = consumed.unattended && matches!(actor, Actor::Job(_));
        let person = if alone {
            None
        } else {
            let Ok(person) = self.setup.people.person_of(actor) else {
                return deny(HostError::new(
                    ErrorKind::PersonUnknown,
                    "A bridge call needs the ticket of a person of the organization, or a job of an app that consumes the operation as `unattended`.",
                ));
            };
            Some(person)
        };
        if alone && !self.granted(UNATTENDED) {
            return deny(not_granted(UNATTENDED));
        }
        if call.hops >= BRIDGE_HOPS {
            return deny(too_far());
        }
        let input = call.args.get("input").cloned().unwrap_or(Value::Null);
        if input.to_string().len() > limits::STEP_VALUE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "A bridge input holds at most {} bytes of JSON.",
                    limits::STEP_VALUE_BYTES
                ),
            ));
        }
        let request = BridgeRequest {
            from: &self.setup.app_id,
            name: &name,
            consumed,
            input: &input,
            person: person.as_deref(),
            hops: call.hops,
            request_id: call.request_id.as_deref(),
        };
        match self.simulated(call, || bridges.call(&request)) {
            Ok(answer) => {
                let permission = if alone { UNATTENDED } else { CONSUME };
                self.record(call, "allow", None, actor, None, Some(permission));
                Ok(answer)
            }
            Err(error) => deny(error),
        }
    }

    /// An event of the app for the others: one it publishes, from an unmodified host.
    pub(crate) fn publish_op(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let deny = |error: HostError| {
            let reason = Some(error.kind.as_str());
            self.record(
                call,
                "deny",
                reason,
                actor,
                None,
                error.permission.as_deref(),
            );
            Err(error)
        };
        let name = call.resource.clone().unwrap_or_default();
        let bridges = self
            .bridges
            .as_ref()
            .filter(|(own, _)| own.publishes.contains(&name));
        let Some((_, bridges)) = bridges else {
            return deny(undeclared(
                &name,
                format!("The event `{name}` is not published in the manifest."),
            ));
        };
        if self.integrity() == Integrity::Modified {
            return deny(paused());
        }
        if call.hops >= BRIDGE_HOPS {
            return deny(too_far());
        }
        let data = call.args.get("data").unwrap_or(&Value::Null);
        if data.to_string().len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "An event for other apps holds at most {} bytes of JSON.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
            ));
        }
        let event = BridgeEvent {
            from: &self.setup.app_id,
            name: &name,
            id: work::text(&call.args, "id").unwrap_or_default(),
            at: work::text(&call.args, "at").unwrap_or_default(),
            data,
            hops: call.hops,
        };
        let told = self.simulated(call, || {
            Ok(json!({ "delivered": bridges.publish(&event)? }))
        })?;
        if told.get("delivered").and_then(Value::as_u64).unwrap_or(0) > 0 {
            self.record(call, "allow", None, actor, None, None);
        }
        Ok(told)
    }

    /// Hears of an event of another app, which publishes `provides` now: starts a run of each
    /// handler of it, once however often it is told. Whether this app has work to do: not when
    /// nothing in it consumes the event, the permission is not granted, or the contract is no
    /// longer the one it was built with.
    ///
    /// # Errors
    /// When the runs cannot be kept.
    pub fn hear(&self, event: &BridgeEvent<'_>, provides: &Value) -> Result<bool, HostError> {
        let Some((own, _)) = &self.bridges else {
            return Ok(false);
        };
        if !self.granted(CONSUME) {
            return Ok(false);
        }
        let handlers = own.handlers.iter().filter(|(_, on)| {
            own.consumes.get(*on).is_some_and(|c| {
                c.event
                    && c.app == event.from
                    && c.operation == event.name
                    && c.published(Some(provides)).is_ok()
            })
        });
        let runs = handlers
            .map(|(handler, _)| {
                Ok(json!({
                    "id": disk::random_name().map_err(|e| internal(&e.to_string()))?,
                    "kind": "bridge",
                    "name": handler,
                    "key": format!("{}:{}", event.from, event.id),
                    "input": { "id": event.id, "at": event.at, "data": event.data },
                }))
            })
            .collect::<Result<Vec<_>, HostError>>()?;
        if runs.is_empty() {
            return Ok(false);
        }
        let by = Starter {
            person: None,
            hops: event.hops + 1,
        };
        self.work(|work, now| runs.iter().try_for_each(|run| work.start(run, now, by)))?;
        Ok(true)
    }

    fn granted(&self, permission: &str) -> bool {
        self.setup.grants.iter().any(|g| g == permission)
    }
}

fn undeclared(name: &str, message: String) -> HostError {
    HostError::new(ErrorKind::ResourceNotDeclared, message)
        .with_permission(format!("bridge:{name}"))
}

fn not_granted(permission: &str) -> HostError {
    HostError::new(
        ErrorKind::PermissionDenied,
        format!("The permission `{permission}` is not granted to this app."),
    )
    .with_permission(permission)
}

fn paused() -> HostError {
    HostError::new(
        ErrorKind::IntegrityDegraded,
        "This installation was modified: bridges are paused.",
    )
}

fn too_far() -> HostError {
    changed(format!(
        "{BRIDGE_HOPS} apps already led each other to this work: it stops here, or it might never end."
    ))
}
