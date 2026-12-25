//! The bridges between the apps of one server (Bridges v1): the server side of `bridge.call`.
//! The calling app's host has checked the declaration, the permission, the integrity and the
//! person; here the provider is found by its app id among the apps the server runs, checked
//! against the consumed hash ([`sf_host::Consumed::resolve`]), and its action is called as the
//! person through its front, as the person's own request would be.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult};
use sf_front::Front;
use sf_host::{BridgeRequest, Bridges};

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
}

/// An action of a provider to run as a person.
pub(crate) struct Call<'a> {
    pub target: &'a BridgeApp,
    pub action: &'a str,
    pub person: &'a str,
    /// The input, as JSON.
    pub input: &'a str,
    pub request_id: Option<&'a str>,
}

/// Every app of the server, by app id.
#[derive(Default)]
pub(crate) struct ServerBridges {
    apps: RwLock<BTreeMap<String, BridgeApp>>,
    org: Option<Arc<Org>>,
}

impl ServerBridges {
    pub(crate) fn new(org: Option<Arc<Org>>) -> Self {
        Self {
            apps: RwLock::new(BTreeMap::new()),
            org,
        }
    }

    /// Makes `app` reachable under its id.
    pub(crate) fn add(&self, id: String, app: BridgeApp) {
        if let Ok(mut apps) = self.apps.write() {
            apps.insert(id, app);
        }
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

    /// The apps that publish the operation `name` at this major version, with the action to run.
    pub(crate) fn publishing(&self, name: &str, major: u64) -> Vec<(BridgeApp, String)> {
        let apps: Vec<BridgeApp> = self
            .apps
            .read()
            .map(|apps| apps.values().cloned().collect())
            .unwrap_or_default();
        apps.into_iter()
            .filter_map(|app| {
                let provides = provides_of(&(app.bundle_dir)());
                let action = published(&provides, name, major)?;
                Some((app, action))
            })
            .collect()
    }

    /// Runs an action of a provider as a person, through its front as their own request would be.
    pub(crate) async fn run(
        &self,
        call: &Call<'_>,
        assurance: &Value,
    ) -> Result<(StatusCode, Bytes), HostError> {
        let actor_header = match &self.org {
            Some(org) => org.actor_header(call.person, &call.target.label, assurance),
            // A server without members: the person acts with every level, as in development.
            None => json!({
                "kind": "user",
                "id": call.person,
                "levels": ["read", "write", "delete", "admin"],
            })
            .to_string(),
        };
        let http = Request::post(format!("/api/{}", call.action))
            .extension(sf_front::ByBridge)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(call.input.to_owned()))
            .map_err(|e| unavailable(&e.to_string()))?;
        let response = sf_front::forward(
            &call.target.front,
            http,
            Actor::User(call.person.to_owned()),
            Some(actor_header),
            call.request_id,
        )
        .await;
        let status = response.status();
        let bytes = response
            .into_body()
            .collect()
            .await
            .map_err(|e| unavailable(&e.to_string()))?
            .to_bytes();
        Ok((status, bytes))
    }

    async fn call_async(&self, request: &BridgeRequest<'_>) -> OpResult {
        let target = self.find(&request.consumed.app);
        let provides = target.as_ref().map(|t| provides_of(&(t.bundle_dir)()));
        let action = request.consumed.resolve(provides.as_ref())?;
        let target = target.ok_or_else(|| unavailable("the provider is gone"))?;
        let call = Call {
            target: &target,
            action: &action,
            person: request.person,
            input: &request.input.to_string(),
            request_id: request.request_id,
        };
        let (status, bytes) = self.run(&call, &json!({})).await?;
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

/// The action a manifest's `bridges.provides` publishes as `name`, at this major version.
fn published(provides: &Value, name: &str, major: u64) -> Option<String> {
    let op = provides.get(name)?;
    let version = op.get("version")?.as_str()?.split('.').next()?;
    (version.parse::<u64>().ok()? == major).then_some(())?;
    op.get("action")?.as_str().map(str::to_owned)
}

fn provides_of(dir: &std::path::Path) -> Value {
    std::fs::read_to_string(dir.join("manifest.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|m| m.pointer("/bridges/provides").cloned())
        .unwrap_or_else(|| json!({}))
}

fn unavailable(why: &str) -> HostError {
    HostError::new(
        ErrorKind::Unavailable,
        format!("The provider could not answer: {why}."),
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
}

/// `stackforge dev` runs one app: its bridges reach nothing, and say how to reach them.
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_operation_is_found_by_name_and_major() {
        let provides = json!({
            "search": { "action": "issues.find", "version": "1.4.0" },
            "moved": { "event": "issue.moved" },
        });
        assert_eq!(
            published(&provides, "search", 1).as_deref(),
            Some("issues.find")
        );
        assert_eq!(published(&provides, "search", 2), None);
        assert_eq!(published(&provides, "moved", 1), None);
        assert_eq!(published(&provides, "other", 1), None);
    }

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
