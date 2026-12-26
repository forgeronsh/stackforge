//! The bridges between the apps of one server: the server side of `bridge.call` and
//! `bridge.publish`. The calling app's host has checked the declaration, the permission, the
//! integrity and who asks; here the provider is found by its app id among the apps the server
//! runs, checked against the consumed hash ([`sf_host::Consumed::resolve`]), and its action is
//! called through its front as the person's own request would be; or, without a person, as the
//! calling app with the access of that one action. An event goes to the hosts of the other apps,
//! which start a run of each handler of it ([`Host::hear`]).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult};
use sf_front::Front;
use sf_host::{AppBridges, BridgeEvent, BridgeRequest, Bridges, Host, Note};

use crate::peers::{Peers, Side};
use crate::sign_in::Org;

/// The largest answer a provider may give, the bound of a bridge input.
const ANSWER_BYTES: usize = sf_core::host::limits::STEP_VALUE_BYTES + 64 * 1024;

/// One app the bridges can reach.
#[derive(Clone)]
pub(crate) struct BridgeApp {
    /// Its label on this server (`tasks`), what its access is kept under.
    pub label: String,
    pub front: Arc<Front>,
    /// The folder of the version that serves: its manifest says what it publishes now.
    pub bundle_dir: Arc<dyn Fn() -> PathBuf + Send + Sync>,
    /// The host of the version that serves.
    pub host: Arc<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
    /// Whose app that version is.
    pub side: Side,
}

impl BridgeApp {
    fn manifest(&self) -> Value {
        std::fs::read_to_string((self.bundle_dir)().join("manifest.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(Value::Null)
    }

    /// Writes in its audit log what another app did in it.
    fn note(&self, op: &str, what: &str, from: &str, request_id: Option<&str>) {
        let actor = Actor::App(from.to_owned());
        let Some(host) = (self.host)() else { return };
        // As the host's own entries: a log that cannot be written does not change the answer.
        let _written = host.note(&Note {
            op,
            resource: Some(what),
            decision: "allow",
            reason: None,
            actor: &actor,
            request_id,
            permission: None,
        });
    }
}

fn provides_of(manifest: &Value) -> Value {
    let provides = manifest.pointer("/bridges/provides");
    provides.cloned().unwrap_or_else(|| json!({}))
}

/// Every app of the server, by app id.
pub(crate) struct ServerBridges {
    apps: RwLock<BTreeMap<String, BridgeApp>>,
    org: Option<Arc<Org>>,
    peers: Peers,
}

impl ServerBridges {
    pub(crate) fn new(org: Option<Arc<Org>>, peers: Peers) -> Self {
        Self {
            apps: RwLock::new(BTreeMap::new()),
            org,
            peers,
        }
    }

    /// Makes `app` reachable under its id, and keeps whose apps its bridges join, both ways.
    pub(crate) fn add(&self, id: String, app: BridgeApp) {
        if let Ok(mut apps) = self.apps.write() {
            apps.insert(id.clone(), app);
        }
        let apps = self.all();
        for (consumer, app) in &apps {
            for consumed in AppBridges::from_manifest(&app.manifest()).consumes.values() {
                let peer = &consumed.app;
                if (*consumer == id || *peer == id)
                    && let Some(provider) = apps.get(peer)
                {
                    // Kept at the first use otherwise.
                    let _kept = self
                        .peers
                        .same((consumer, &app.side), (peer, &provider.side));
                }
            }
        }
    }

    fn all(&self) -> BTreeMap<String, BridgeApp> {
        let apps = self.apps.read();
        apps.map_or_else(|_| BTreeMap::new(), |apps| apps.clone())
    }

    /// Whether the bridge of `app` to `peer` joins the developers it was approved for.
    fn joins(&self, app: (&str, &Side), peer: (&str, &Side)) -> Result<bool, HostError> {
        let same = self.peers.same(app, peer);
        same.map_err(|e| unavailable(&format!("its developer cannot be kept: {e}")))
    }

    /// Forgets the app of an address: it was removed.
    pub(crate) fn remove(&self, label: &str) {
        if let Ok(mut apps) = self.apps.write() {
            apps.retain(|_, app| app.label != label);
        }
    }

    fn find(&self, id: &str) -> Option<BridgeApp> {
        self.apps.read().ok().and_then(|apps| apps.get(id).cloned())
    }

    fn person_header(&self, person: &str, label: &str) -> String {
        match &self.org {
            Some(org) => org.actor_header(person, label, &json!({})),
            // A server without members: the person acts with every level, as in development.
            None => json!({
                "kind": "user",
                "id": person,
                "levels": ["read", "write", "delete", "admin"],
            })
            .to_string(),
        }
    }

    async fn call_async(&self, request: &BridgeRequest<'_>) -> OpResult {
        let target = self.find(&request.consumed.app);
        let manifest = target.as_ref().map(BridgeApp::manifest);
        let provides = manifest.as_ref().map(provides_of);
        let action = request.consumed.resolve(provides.as_ref())?;
        let target = target.ok_or_else(|| unavailable("the provider is gone"))?;
        let caller = self
            .find(request.from)
            .ok_or_else(|| unavailable("the calling app is gone"))?;
        let peer = &request.consumed.app;
        if !self.joins((request.from, &caller.side), (peer, &target.side))? {
            let from = request.from;
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!(
                    "{peer} or {from} now comes from another developer than when their bridge was approved, or from one no seal proves: an admin has to approve {from} again."
                ),
            ));
        }
        let (actor, actor_header) = match request.person {
            Some(person) => (
                Actor::User(person.to_owned()),
                self.person_header(person, &target.label),
            ),
            None => {
                let access = manifest
                    .as_ref()
                    .and_then(|m| m.get("actions")?.get(&action)?.get("access")?.as_str())
                    .ok_or_else(|| unavailable("its action has no access level"))?;
                target.note("bridge.serve", &action, request.from, request.request_id);
                let header = json!({ "kind": "app", "id": request.from, "levels": [access] });
                (Actor::App(request.from.to_owned()), header.to_string())
            }
        };
        let http = Request::post(format!("/api/{action}"))
            .extension(sf_front::ByBridge {
                hops: request.hops + 1,
            })
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(request.input.to_string()))
            .map_err(|e| unavailable(&e.to_string()))?;
        let response = sf_front::forward(
            &target.front,
            http,
            actor,
            Some(actor_header),
            request.request_id,
        )
        .await;
        let status = response.status();
        let bytes = response
            .into_body()
            .collect()
            .await
            .map_err(|e| unavailable(&e.to_string()))?
            .to_bytes();
        if bytes.len() > ANSWER_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                "The provider's answer is too large for a bridge.",
            ));
        }
        let answer: Value = serde_json::from_slice(&bytes)
            .map_err(|_| unavailable(&format!("the provider answered {status} without JSON")))?;
        Ok(answer_of(status, &answer))
    }
}

/// What a provider's API answer becomes for the caller: its result, or its own refusal.
fn answer_of(status: StatusCode, answer: &Value) -> Value {
    if answer.get("ok").and_then(Value::as_bool) == Some(true) {
        return json!({ "output": answer.get("result").cloned().unwrap_or(Value::Null) });
    }
    let code = answer
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("INTERNAL");
    let message = answer
        .pointer("/error/message")
        .and_then(Value::as_str)
        .map_or_else(|| format!("The provider answered {status}."), str::to_owned);
    json!({ "error": { "code": code, "message": message } })
}

fn unavailable(why: &str) -> HostError {
    HostError::new(
        ErrorKind::Unavailable,
        format!("The provider could not answer: {why}."),
    )
}

fn unheard(error: &HostError) -> HostError {
    let why = &error.message;
    HostError::new(
        ErrorKind::Unavailable,
        format!("An app could not be told: {why}"),
    )
}

impl Bridges for ServerBridges {
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult {
        // The host answers inside `block_in_place` on the server's runtime.
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return Err(unavailable("no runtime"));
        };
        handle.block_on(self.call_async(request))
    }

    fn publish(&self, event: &BridgeEvent<'_>) -> Result<usize, HostError> {
        let Some(from) = self.find(event.from) else {
            return Ok(0);
        };
        let provides = provides_of(&from.manifest());
        // Everyone is told before a failure is: the app tells it again, which starts nothing twice.
        let mut told = 0;
        let mut failed = None;
        for (id, app) in self.all() {
            let consumes = || {
                let bridges = AppBridges::from_manifest(&app.manifest());
                bridges
                    .consumes
                    .values()
                    .any(|c| c.event && c.app == event.from && c.operation == event.name)
            };
            if id == event.from || !consumes() {
                continue;
            }
            let heard = match self.joins((&id, &app.side), (event.from, &from.side)) {
                Ok(true) => (app.host)().map_or(Ok(false), |host| host.hear(event, &provides)),
                other => other,
            };
            match heard {
                Ok(false) => {}
                Ok(true) => {
                    app.note("bridge.event", event.name, event.from, None);
                    told += 1;
                }
                Err(error) => failed = Some(error),
            }
        }
        failed.map_or(Ok(told), |error| Err(unheard(&error)))
    }
}

/// `stackforge dev` runs one app: its bridges reach nothing, and say how to reach them. Nobody
/// hears its events.
pub(crate) struct NoProviders;

impl Bridges for NoProviders {
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult {
        Err(HostError::new(
            ErrorKind::Unavailable,
            format!(
                "The app {} does not run here: `stackforge serve` both apps to call it.",
                request.consumed.app
            ),
        ))
    }

    fn publish(&self, _event: &BridgeEvent<'_>) -> Result<usize, HostError> {
        Ok(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_api_answer_becomes_an_output_or_the_providers_refusal() {
        assert_eq!(
            answer_of(
                StatusCode::OK,
                &json!({ "ok": true, "result": { "key": "OPS-1" } })
            ),
            json!({ "output": { "key": "OPS-1" } })
        );
        assert_eq!(
            answer_of(
                StatusCode::NOT_FOUND,
                &json!({ "ok": false, "error": { "code": "NOT_FOUND", "message": "No team SALES." } })
            ),
            json!({ "error": { "code": "NOT_FOUND", "message": "No team SALES." } })
        );
        assert_eq!(
            answer_of(StatusCode::BAD_GATEWAY, &json!({})),
            json!({ "error": { "code": "INTERNAL", "message": "The provider answered 502 Bad Gateway." } })
        );
    }
}
