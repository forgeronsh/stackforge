//! Machines without a secret: the service a program runs on (GitHub Actions, GitLab, Microsoft
//! Entra, Kubernetes) signs a token that says what runs, and a machine trusts what its owner
//! wrote down of it. The token is exchanged for a key of one hour (RFC 7523, `client_assertion`).
//!
//! The same rules as `packages/host-core/src/trust.ts`; `fixtures/oidc/machines.json` holds both
//! to the same answers.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::http::Outside;
use crate::oidc::{Claims, check_token, described, is_for, part, read, read_object};

/// Where a program gives the token of its service, on the sign-in site.
pub const MACHINE_TOKEN_PATH: &str = "/machines/token";

/// What a machine trusts: the tokens of `issuer` for `audience` that say every one of `claims`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MachineTrust {
    pub issuer: String,
    /// `None`: the address of the Organization.
    pub audience: Option<String>,
    pub claims: BTreeMap<String, String>,
    /// The id of the repository (`claims` has its name), known from the first token on.
    pub pinned: Option<String>,
}

/// A repository is written by its name, which somebody else may take once it is free. The first
/// token taken tells its id, which counts from then on in place of the name.
const NAMED: [(&str, &str); 2] = [
    ("repository", "repository_id"),
    ("project_path", "project_id"),
];

/// Reads where the issuer keeps its keys.
///
/// # Errors
/// Why it cannot be trusted, in a sentence for the admin.
pub fn issuer_keys(outside: &dyn Outside, issuer: &str) -> Result<String, String> {
    let path = described(issuer);
    let found = outside.call(&read(&path)).ok();
    let found = found
        .as_ref()
        .and_then(read_object)
        .ok_or_else(|| format!("No service that signs tokens answers at {path}."))?;
    let text = |name: &str| found.get(name).and_then(Value::as_str);
    if text("issuer") != Some(issuer) {
        return Err(format!(
            "This service calls itself {}: give that address.",
            text("issuer").unwrap_or("nothing")
        ));
    }
    text("jwks_uri")
        .filter(|keys| Url::parse(keys).is_ok())
        .map(str::to_owned)
        .ok_or_else(|| format!("What answers at {path} does not say where its keys are."))
}

/// The keys at an address; `None` when they do not read. They are read each time: a key the
/// service took back opens nothing.
#[must_use]
pub fn machine_keys(outside: &dyn Outside, address: &str) -> Option<Vec<Value>> {
    let found = read_object(&outside.call(&read(address)).ok()?)?;
    found.get("keys")?.as_array().cloned()
}

/// Who a token says it is from, before anything of it is checked.
#[must_use]
pub fn issuer_of(token: &str) -> Option<String> {
    let claims = part(token.split('.').nth(1)?)?;
    claims.get("iss")?.as_str().map(str::to_owned)
}

impl MachineTrust {
    /// The one claim that names a repository, and the claim of its id.
    fn named(&self) -> Option<(&'static str, &'static str)> {
        NAMED
            .into_iter()
            .find(|(name, _)| self.claims.contains_key(*name))
    }

    /// Why `claims` are not what is trusted, or `None`.
    fn unfit(&self, claims: &Claims, home: &str) -> Option<String> {
        if !is_for(claims, self.audience.as_deref().unwrap_or(home)).0 {
            return Some("audience".to_owned());
        }
        let text = |claim: &str| claims.get(claim).and_then(Value::as_str);
        for (claim, wanted) in &self.claims {
            let (fits, differs) = match (self.named(), &self.pinned) {
                (Some((name, id)), Some(pinned)) if claim == name => {
                    (text(id) == Some(pinned.as_str()), id)
                }
                // GitHub and GitLab take a name in any case, and write it in their own.
                (Some((name, _)), None) if claim == name => (
                    text(name).is_some_and(|said| said.to_lowercase() == wanted.to_lowercase()),
                    name,
                ),
                _ => (text(claim) == Some(wanted.as_str()), claim.as_str()),
            };
            if !fits {
                return Some(differs.to_owned());
            }
        }
        None
    }
}

/// The first of `trusts`, all of one issuer, that a token fits, and the id to remember of its
/// repository.
///
/// # Errors
/// Why there is none: the name of the claim that differs, or what is wrong with the token.
pub fn trusted_by(
    token: &str,
    trusts: &[MachineTrust],
    home: &str,
    keys: &[Value],
    now: i64,
) -> Result<(usize, Option<String>), String> {
    let issuer = trusts.first().map_or("", |trust| trust.issuer.as_str());
    let (claims, _made) = check_token(token, issuer, keys, now, |_| true)?;
    let mut why = "issuer".to_owned();
    for (at, trust) in trusts.iter().enumerate() {
        let Some(differs) = trust.unfit(&claims, home) else {
            let id = trust.named().and_then(|(_, id)| claims.get(id)?.as_str());
            return Ok((at, trust.pinned.clone().or_else(|| id.map(str::to_owned))));
        };
        why = differs;
    }
    Err(why)
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde_json::json;

    use super::*;

    #[test]
    fn trusts_as_in_typescript() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../fixtures/oidc/machines.json")).unwrap();
        for case in cases {
            let text = |key: &str| case[key].as_str().unwrap();
            let parts = ["header", "claims"].map(|part| URL_SAFE_NO_PAD.encode(text(part)));
            let token = format!("{}.{}", parts.join("."), text("signature"));
            let trusts: Vec<MachineTrust> = serde_json::from_value(case["trusts"].clone()).unwrap();
            let keys = case["keys"].as_array().unwrap();
            let now = case["now"].as_i64().unwrap();
            let found = trusted_by(&token, &trusts, text("home"), keys, now);
            let found = found.map_or_else(
                |why| json!(why),
                |(at, pinned)| json!({ "at": at, "pinned": pinned }),
            );
            assert_eq!(found, case["expect"], "{}", case["name"]);
        }
    }
}
