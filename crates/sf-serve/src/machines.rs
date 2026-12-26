//! Machines without a secret on a server: the service a program runs on signs a token that says
//! what runs, and a machine that trusts it gets a key of one hour for it (`sf_host::trust`).

use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderValue, Method, Response, StatusCode, header};
use axum::response::IntoResponse as _;
use serde_json::{Value, json};
use sf_core::access::machine::PASS_SECONDS;
use sf_host::trust::{MachineTrust, issuer_keys, issuer_of, machine_keys, trusted_by};
use sf_host::{Outside, refused_webhook};
use sf_members::{MachineChange, MemberError, Members, NewKey};

use crate::outside::{Network, private_hosts};
use crate::sign_in::{Org, SIGN_IN_LABEL, now, read_form};

/// Makes one change. It asks a service that is to be trusted where its keys are, so a wrong
/// issuer is refused here rather than at the first run.
///
/// # Errors
/// `MemberError::Refused`, in a sentence for whoever asked; or when the store fails.
pub fn change_machine(
    members: &Members,
    change: &MachineChange,
    by: &str,
) -> Result<Option<NewKey>, MemberError> {
    changed(members, change, by, &Network::new())
}

fn changed(
    members: &Members,
    change: &MachineChange,
    by: &str,
    outside: &dyn Outside,
) -> Result<Option<NewKey>, MemberError> {
    let keys = change.trust().map(|trust| {
        let open = private_hosts();
        let private = |host: &str| open.iter().any(|o| o.eq_ignore_ascii_case(host));
        let closed = |address: &str| {
            refused_webhook(address, private).is_some() || address.contains(['?', '#'])
        };
        if closed(&trust.issuer) {
            return Err("The issuer has a whole https address with a public name.".to_owned());
        }
        let keys = issuer_keys(outside, &trust.issuer)?;
        if closed(&keys) {
            return Err("This service keeps its keys at an address that is not public.".to_owned());
        }
        Ok(keys)
    });
    let keys = keys.transpose().map_err(MemberError::Refused)?;
    members.change_machine(change, &keys.unwrap_or_default(), by, now())
}

fn answer(status: StatusCode, body: &Value) -> Response<Body> {
    let mut response = (status, axum::Json(body)).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn refused(status: StatusCode, error: &str, why: &str) -> Response<Body> {
    answer(status, &json!({ "error": error, "error_description": why }))
}

/// Gives a machine a key of one hour for a token it trusts (RFC 6749 section 4.4, RFC 7523). No
/// cookie counts.
pub(crate) async fn token(org: &Arc<Org>, request: Request) -> Response<Body> {
    let invalid = |status, why| refused(status, "invalid_request", why);
    if request.method() != Method::POST {
        return invalid(StatusCode::METHOD_NOT_ALLOWED, "POST a form.");
    }
    let Some(form) = read_form(request).await else {
        return invalid(StatusCode::PAYLOAD_TOO_LARGE, "The request is too big.");
    };
    if form
        .get("grant_type")
        .is_some_and(|grant| grant != "client_credentials")
    {
        let why = "Only client_credentials.";
        return refused(StatusCode::BAD_REQUEST, "unsupported_grant_type", why);
    }
    let (Some(machine), Some(token)) = (form.get("client_id"), form.get("client_assertion")) else {
        let why = "Give client_id, the machine, and client_assertion.";
        return invalid(StatusCode::BAD_REQUEST, why);
    };
    let (ours, machine, token) = (Arc::clone(org), machine.clone(), token.clone());
    // It calls the service.
    let done = tokio::task::spawn_blocking(move || pass(&ours, &machine, &token)).await;
    match done {
        Ok(Ok(Ok(key))) => answer(
            StatusCode::OK,
            &json!({ "access_token": key, "token_type": "Bearer", "expires_in": PASS_SECONDS }),
        ),
        Ok(Ok(Err(why))) => refused(StatusCode::UNAUTHORIZED, "invalid_client", &why),
        Ok(Err(())) => refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "temporarily_unavailable",
            "The service of this token does not give its keys now.",
        ),
        Err(_) => refused(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "Something went wrong here.",
        ),
    }
}

const NOBODY: &str = "No machine of this name trusts the service of this token.";

/// The key, or why not; `Err` when later may be better.
fn pass(org: &Org, machine: &str, token: &str) -> Result<Result<String, String>, ()> {
    let nobody = || Ok(Err(NOBODY.to_owned()));
    let Some(issuer) = issuer_of(token) else {
        return nobody();
    };
    let read = || org.members().trusts(machine, &issuer).map_err(|_| ());
    let held = read()?;
    let Some(first) = held.first() else {
        return nobody();
    };
    let keys = machine_keys(org.outside(), &first.keys).ok_or(())?;
    let trusts: Vec<MachineTrust> = held
        .iter()
        .map(|trust| MachineTrust {
            issuer: issuer.clone(),
            audience: trust.audience.clone(),
            claims: trust.claims.clone(),
            pinned: trust.pinned.clone(),
        })
        .collect();
    let (at, pinned) = match trusted_by(token, &trusts, &org.origin(SIGN_IN_LABEL), &keys, now()) {
        Ok(found) => found,
        Err(why) => {
            return Ok(Err(format!(
                "This token is not one the machine trusts: {why}."
            )));
        }
    };
    // Read again: the machine may have been stopped while the service answered.
    let still = read()?;
    let Some(trust) = held
        .get(at)
        .filter(|trust| still.iter().any(|one| one.id == trust.id))
    else {
        return nobody();
    };
    let given = org
        .members()
        .machine_pass(&trust.id, pinned.as_deref(), now());
    Ok(given.map_err(|_| ())?.ok_or_else(|| NOBODY.to_owned()))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use http_body_util::BodyExt as _;
    use sf_core::access::AppAccess;
    use sf_front::Site as _;

    use super::*;
    use crate::company::tests::{ISSUER, Service};
    use crate::sign_in::{SignInConfig, SignInSite};

    struct Acme {
        org: Arc<Org>,
        service: Service,
        _dir: tempfile::TempDir,
    }

    impl Acme {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let config = SignInConfig::default();
            let org = Org::open(dir.path(), "acme.example", config, BTreeMap::new(), |_| {});
            let org = org.unwrap();
            let service = Service::new();
            org.call_outside(Box::new(service.clone()));
            let access = AppAccess {
                levels: Vec::new(),
                profiles: Vec::new(),
            };
            org.members().install_app("notes", &access).unwrap();
            Self {
                org: Arc::new(org),
                service,
                _dir: dir,
            }
        }

        fn change(&self, value: Value) -> Result<Option<NewKey>, String> {
            let change = serde_json::from_value(value).unwrap();
            changed(&self.org.members(), &change, "test", self.org.outside())
                .map_err(|e| e.to_string())
        }

        /// What a program gets with a token that says `claims`.
        async fn exchange(&self, claims: Value) -> (u16, Value) {
            let mut said = json!({
                "iss": ISSUER, "aud": self.org.origin(SIGN_IN_LABEL), "iat": now(), "exp": now() + 60,
                "repository": "acme/site", "repository_id": "42",
            });
            let more = claims.as_object().unwrap().clone();
            said.as_object_mut().unwrap().extend(more);
            let form = format!("client_id=ci&client_assertion={}", self.service.sign(&said));
            let request = Request::builder().method("POST").uri("/machines/token");
            let site = SignInSite(Arc::clone(&self.org));
            let reply = site.answer(request.body(Body::from(form)).unwrap()).await;
            let status = reply.status().as_u16();
            let body = reply.into_body().collect().await.unwrap().to_bytes();
            (status, serde_json::from_slice(&body).unwrap())
        }

        fn levels(&self, key: &str) -> Option<Vec<String>> {
            let holder = self.org.members().holder(key, "notes", now()).unwrap();
            holder.map(|holder| holder.levels)
        }
    }

    #[tokio::test]
    async fn a_token_of_a_trusted_service_stands_for_a_key() {
        let acme = Acme::new();
        let trust = json!({ "issuer": ISSUER, "claims": { "repository": "Acme/Site" } });
        let made = acme.change(json!({
            "do": "create", "name": "ci", "access": { "notes": ["read"] }, "trust": trust,
        }));
        assert_eq!(made, Ok(None));

        let (status, given) = acme.exchange(json!({})).await;
        assert_eq!((status, &given["expires_in"]), (200, &json!(3600)));
        let key = given["access_token"].as_str().unwrap();
        assert_eq!(acme.levels(key).unwrap(), ["read"]);
        let view = acme.org.members().machines().unwrap().remove(0);
        assert!(view.keys.is_empty() && view.trusts[0].used.is_some());

        for (claims, why) in [
            (json!({ "aud": "https://other.example" }), "audience"),
            (json!({ "exp": 1 }), "time"),
            (json!({ "iss": "https://elsewhere.example" }), "No machine"),
            // Somebody else took the name.
            (json!({ "repository_id": "43" }), "repository_id"),
        ] {
            let (status, refused) = acme.exchange(claims).await;
            assert_eq!((status, &refused["error"]), (401, &json!("invalid_client")));
            let said = refused["error_description"].as_str().unwrap();
            assert!(said.contains(why), "{said}");
        }
        // Renamed: the same repository.
        let renamed = acme.exchange(json!({ "repository": "acme/web" })).await;
        assert_eq!(renamed.0, 200);

        acme.change(json!({ "do": "stop", "name": "ci" })).unwrap();
        assert_eq!(acme.levels(key), None);
        assert_eq!(acme.exchange(json!({})).await.0, 401);
        acme.change(json!({ "do": "start", "name": "ci" })).unwrap();
        assert!(acme.levels(key).is_some());
        let id = &view.trusts[0].id;
        acme.change(json!({ "do": "end-trust", "name": "ci", "id": id }))
            .unwrap();
        assert_eq!(acme.levels(key), None);
    }

    #[test]
    fn a_service_that_cannot_be_trusted_is_refused_at_once() {
        let acme = Acme::new();
        for (issuer, claims, why) in [
            (
                "https://nobody.example",
                json!({ "sub": "x" }),
                "No service",
            ),
            ("https://ci.internal", json!({ "sub": "x" }), "public name"),
            (
                "http://id.acme.example",
                json!({ "sub": "x" }),
                "public name",
            ),
            (ISSUER, json!({}), "1 to 10 claims"),
            (ISSUER, json!({ "aud": "x" }), "1 to 10 claims"),
        ] {
            let refused = acme.change(json!({
                "do": "create", "name": "ci", "access": {},
                "trust": { "issuer": issuer, "claims": claims },
            }));
            let refused = refused.unwrap_err();
            assert!(refused.contains(why), "{refused}");
            assert!(acme.org.members().machines().unwrap().is_empty());
        }
    }
}
