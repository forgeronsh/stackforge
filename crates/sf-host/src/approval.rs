//! An assistant the company approved (Claude, an editor): the company's service signs who the
//! person is and which application asks, and the assistant exchanges that for a token of the MCP
//! address, with no consent screen (Identity Assertion JWT Authorization Grant, "ID-JAG", on
//! RFC 7523; the MCP extension "enterprise-managed authorization").
//!
//! The draft asks for applications that authenticate themselves. Claude does not: it is known by
//! its public description. So an approval opens one exchange only, and is for this address alone.
//!
//! The same rules as `packages/host-core/src/approval.ts`; `fixtures/oidc/approval.json` holds
//! both to the same answers.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::http::Outside;
use crate::oidc::{
    CompanyClient, CompanyPerson, SKEW, check_token, is_for, part, person_in, read, read_object,
    seconds,
};

/// The grant an approval is presented with.
pub const APPROVAL_GRANT: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/// The profile of it that a server says it takes.
pub const APPROVAL_PROFILE: &str = "urn:ietf:params:oauth:grant-profile:id-jag";
/// What its header says it is: an identity token of a sign-in is never taken for one.
const TYPE: &str = "oauth-id-jag+jwt";

/// What the company approved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Approval {
    pub person: CompanyPerson,
    /// Its own id: it is taken once.
    pub id: String,
    /// Until when somebody could present it again, in seconds.
    pub until: i64,
}

/// Who asks, and for what: the MCP address and its origin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asks {
    pub client: String,
    pub issuer: String,
    pub resource: String,
}

/// Reads the keys of the company, then the approval; `Ok(None)` when the keys do not read.
///
/// # Errors
/// What is wrong with it, in a word.
pub fn company_approval(
    outside: &dyn Outside,
    token: &str,
    company: &CompanyClient,
    asks: &Asks,
    now: i64,
) -> Result<Option<Approval>, &'static str> {
    // Nobody makes this host call the company with a token that does not even name it.
    let said = token.split('.').nth(1).and_then(part);
    let issuer = said.as_ref().and_then(|claims| claims.get("iss"));
    if issuer.and_then(Value::as_str) != Some(&company.service.issuer) {
        return Err("issuer");
    }
    // Read each time: a key the service took back approves nothing.
    let reply = outside.call(&read(&company.service.keys)).ok();
    let Some(found) = reply.as_ref().and_then(read_object) else {
        return Ok(None);
    };
    let keys = found.get("keys").and_then(Value::as_array);
    check_approval(token, company, asks, keys.map_or(&[], Vec::as_slice), now).map(Some)
}

/// What a token approves, or why it is not taken.
fn check_approval(
    token: &str,
    company: &CompanyClient,
    asks: &Asks,
    keys: &[Value],
    now: i64,
) -> Result<Approval, &'static str> {
    let (claims, made) = check_token(token, &company.service.issuer, keys, now, |claims| {
        // For others too, one of them could present it here.
        is_for(claims, &asks.issuer) == (true, false)
    })?;
    let header = token.split('.').next().and_then(part);
    let kind = header.as_ref().and_then(|header| header.get("typ"));
    if !kind
        .and_then(Value::as_str)
        .is_some_and(|kind| kind.eq_ignore_ascii_case(TYPE))
    {
        return Err("type");
    }
    if claims.get("client_id").and_then(Value::as_str) != Some(&asks.client) {
        return Err("client");
    }
    let ours = |one: &Value| *one == asks.resource || *one == asks.issuer;
    let fits = match claims.get("resource") {
        None => true,
        Some(Value::Array(all)) => all.iter().any(ours),
        Some(one) => ours(one),
    };
    if !fits {
        return Err("resource");
    }
    let id = claims
        .get("jti")
        .and_then(Value::as_str)
        .filter(|id| (1..=255).contains(&id.chars().count()))
        .ok_or("id")?;
    let person = person_in(&claims, made, company, now)?;
    let ends = seconds(&claims, "exp").ok_or("time")?;
    Ok(Approval {
        person,
        id: id.to_owned(),
        until: ends.saturating_add(SKEW),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde_json::json;
    use sf_core::host::HostError;

    use super::*;
    use crate::connectors::ClientAuth;
    use crate::http::{OutsideReply, OutsideRequest};
    use crate::oidc::CompanyService;

    fn text(of: &Value, key: &str) -> String {
        of[key].as_str().unwrap().to_owned()
    }

    fn cases() -> Vec<Value> {
        serde_json::from_str(include_str!("../../../fixtures/oidc/approval.json")).unwrap()
    }

    fn read_case(case: &Value) -> (String, CompanyClient, Asks, i64) {
        let parts = ["header", "claims"].map(|part| URL_SAFE_NO_PAD.encode(text(case, part)));
        let issuer = text(case, "issuer");
        let company = CompanyClient {
            service: CompanyService {
                keys: format!("{issuer}/keys"),
                issuer,
                authorize: String::new(),
                token: String::new(),
                auth: ClientAuth::Basic,
            },
            id: "stackforge".into(),
            domain: case["domain"].as_str().map(str::to_owned),
        };
        (
            format!("{}.{}", parts.join("."), text(case, "signature")),
            company,
            serde_json::from_value(case["asks"].clone()).unwrap(),
            case["now"].as_i64().unwrap(),
        )
    }

    #[test]
    fn approvals_read_as_in_typescript() {
        for case in cases() {
            let (token, company, asks, now) = read_case(&case);
            let keys = case["keys"].as_array().unwrap();
            let found = check_approval(&token, &company, &asks, keys, now)
                .map_or_else(|why| json!(why), |approval| json!(approval));
            assert_eq!(found, case["expect"], "{}", case["name"]);
        }
    }

    struct Down(Mutex<Vec<String>>);

    impl Outside for Down {
        fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
            self.0.lock().unwrap().push(request.url.clone());
            Ok(OutsideReply {
                status: 503,
                headers: Vec::new(),
                body: Vec::new(),
            })
        }
    }

    #[test]
    fn the_company_is_called_only_with_a_token_that_names_it() {
        let (token, company, asks, now) = read_case(&cases()[0]);
        let outside = Down(Mutex::default());
        let other = format!(
            "e30.{}.e30",
            URL_SAFE_NO_PAD.encode(r#"{"iss":"https://x.example"}"#)
        );
        for wrong in [other.as_str(), "nothing"] {
            let found = company_approval(&outside, wrong, &company, &asks, now);
            assert_eq!(found, Err("issuer"));
        }
        assert!(outside.0.lock().unwrap().is_empty());
        let found = company_approval(&outside, &token, &company, &asks, now);
        assert_eq!(found, Ok(None));
        assert_eq!(*outside.0.lock().unwrap(), [company.service.keys]);
    }
}
