//! Sign-in with the company's own accounts on a server (OpenID Connect): the way to the
//! company's service and back. What the admin declared is with the members, its secret in the
//! Vault. Both are read at each sign-in, so a change made beside the server (`stackforge
//! sign-in`) counts at once.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sf_core::access::Method;
use sf_host::Outside;
use sf_host::oidc::{
    COMPANY_PATH, CameBack, CompanyClient, CompanyRefusal, company_name, discover, refused_issuer,
};
use sf_host::refused_webhook;
use sf_members::{Company, CompanyAccount, CompanyChange, CompanyTrouble, MemberError, Members};
use sha2::{Digest as _, Sha256};

use crate::accounts::random;
use crate::outside::{Network, private_hosts};
use crate::sign_in::{Org, SIGN_IN_LABEL, now};
use crate::vault::{Vault, VaultError};

/// The label the secret is kept under: no app can be called this.
const LABEL: &str = "sf:sign-in";
const SECRET: &str = "secret";
/// Where a person leaves for their company's service.
pub(crate) const COMPANY_START: &str = "/company/start";
/// The cookie of a sign-in in progress at the company, on the sign-in site only.
pub(crate) const FLOW_COOKIE: &str = "__Host-sf_company";
pub(crate) const FLOW_SECONDS: i64 = 10 * 60;

/// Why a change was not made.
#[derive(Debug, thiserror::Error)]
pub enum CompanyError {
    #[error(transparent)]
    Members(#[from] MemberError),
    #[error(transparent)]
    Vault(#[from] VaultError),
}

fn refused<T>(message: impl Into<String>) -> Result<T, CompanyError> {
    Err(MemberError::Refused(message.into()).into())
}

/// Makes one change; the token of a directory is given back, once. It asks the service where it signs people in, so a wrong issuer is refused
/// here rather than at the first sign-in.
///
/// # Errors
/// `MemberError::Refused`, in a sentence for whoever asked; or when a store fails.
pub fn change_company(
    members: &Members,
    vault: &Vault,
    change: &CompanyChange,
    by: &str,
) -> Result<Option<String>, CompanyError> {
    changed(members, vault, change, by, &Network::new())
}

fn changed(
    members: &Members,
    vault: &Vault,
    change: &CompanyChange,
    by: &str,
    outside: &dyn Outside,
) -> Result<Option<String>, CompanyError> {
    let before = members.company()?;
    match change {
        CompanyChange::Directory { on: true } => {
            return Ok(Some(members.new_directory_token(by, now())?));
        }
        CompanyChange::Directory { on: false } => members.end_directory()?,
        CompanyChange::Remove {} => {
            members.declare_company(None)?;
            vault.delete(LABEL, None, SECRET, by)?;
        }
        CompanyChange::Require { on } => {
            let Some(company) = before else {
                return refused("This server has no company sign-in to require.");
            };
            members.declare_company(Some(&Company {
                required: *on,
                ..company
            }))?;
        }
        CompanyChange::Set {
            issuer,
            client_id,
            client_secret,
            name,
            domain,
            by_address,
        } => {
            let open = private_hosts();
            let private = |host: &str| open.iter().any(|o| o.eq_ignore_ascii_case(host));
            if refused_webhook(issuer, private).is_some() || issuer.contains(['?', '#']) {
                return refused("The issuer has a whole https address with a public name.");
            }
            if let Some(why) = refused_issuer(issuer, domain.as_deref()) {
                return refused(why);
            }
            let service = match discover(outside, issuer) {
                Ok(service) => service,
                Err(why) => return refused(why),
            };
            let addresses = [&service.authorize, &service.token, &service.keys];
            if addresses
                .iter()
                .any(|address| refused_webhook(address, private).is_some())
            {
                return refused("This service names addresses that are not public https ones.");
            }
            vault.set(LABEL, None, SECRET, client_secret, by)?;
            let name = name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty());
            let name = name
                .or_else(|| company_name(issuer))
                .unwrap_or("your company account");
            members.declare_company(Some(&Company {
                issuer: issuer.clone(),
                client_id: client_id.clone(),
                name: name.to_owned(),
                domain: domain.clone(),
                by_address: *by_address,
                required: before.is_some_and(|company| company.required),
                service: serde_json::json!(service),
                refusal: None,
            }))?;
        }
    }
    Ok(None)
}

/// Someone on their way to their company's service, as their own browser keeps it.
#[derive(Serialize, Deserialize)]
pub(crate) struct Flow {
    state: String,
    verifier: String,
    nonce: String,
    pub(crate) app: String,
    pub(crate) back: String,
    /// The invitation they came with, or empty.
    invitation: String,
}

impl Flow {
    pub(crate) fn read(cookie: Option<&str>) -> Option<Self> {
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(cookie?).ok()?).ok()
    }

    pub(crate) fn written(&self) -> String {
        URL_SAFE_NO_PAD.encode(serde_json::json!(self).to_string())
    }
}

/// Why nobody was signed in, in words for the person.
const NOT_MEMBER: &str = "Your company account is not a member of this Organization. Ask an admin to invite its address.";
const EXPIRED: &str = "This sign-in took too long or was already used. Try again.";
const FAILED: &str = "Something went wrong here. Try again in a moment.";
const OFF: &str = "This Organization does not sign in with its company's accounts any more.";

fn client_of(company: &Company) -> Option<CompanyClient> {
    Some(CompanyClient {
        service: serde_json::from_value(company.service.clone()).ok()?,
        id: company.client_id.clone(),
        domain: company.domain.clone(),
    })
}

fn callback(org: &Org) -> String {
    format!("{}{COMPANY_PATH}", org.origin(SIGN_IN_LABEL))
}

/// Where the person signs in, and what their browser keeps meanwhile; `None` when there is no
/// company sign-in.
pub(crate) fn start(org: &Org, app: &str, back: &str, invitation: &str) -> Option<(String, Flow)> {
    let client = client_of(&org.members().company().ok()??)?;
    let flow = Flow {
        state: random().ok()?,
        verifier: random().ok()?,
        nonce: random().ok()?,
        app: app.to_owned(),
        back: back.to_owned(),
        invitation: invitation.chars().take(200).collect(),
    };
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(flow.verifier.as_bytes()));
    let address = client.address(&callback(org), &flow.state, &flow.nonce, &challenge)?;
    Some((address, flow))
}

/// A person comes back from their company: the token of their session. It calls the service.
///
/// # Errors
/// Why nobody is signed in, in words for the person.
pub(crate) fn finish(
    org: &Org,
    params: &BTreeMap<String, String>,
    flow: Option<&Flow>,
) -> Result<String, &'static str> {
    let flow = flow
        .filter(|flow| params.get("state") == Some(&flow.state))
        .ok_or(EXPIRED)?;
    let Some(code) = params.get("code") else {
        return Err("Your company's sign-in did not let you through.");
    };
    let company = org.members().company().map_err(|_| FAILED)?.ok_or(OFF)?;
    let client = client_of(&company).ok_or(OFF)?;
    let vault = org.vault().map_err(|_| FAILED)?;
    let secret = vault.get(LABEL, None, SECRET).map_err(|_| FAILED)?;
    let given = CameBack {
        code,
        verifier: &flow.verifier,
        nonce: &flow.nonce,
        redirect: &callback(org),
    };
    let person = client
        .person(org.outside(), &secret.ok_or(OFF)?, given, now())
        .map_err(|refusal| {
            let (why, said) = match &refusal {
                CompanyRefusal::Unreachable(why) => (
                    why.as_str(),
                    "Your company's sign-in does not answer. Try again in a moment.",
                ),
                CompanyRefusal::Refused(why) => (
                    why.as_str(),
                    "Your company's sign-in refused this Organization. Its admin has to check the client id and secret.",
                ),
                CompanyRefusal::Identity(why) => (
                    *why,
                    "What your company's sign-in answered cannot be trusted. Tell an admin.",
                ),
            };
            // For the admin, who reads it beside what they declared: a person can only tell them.
            let refusal = Some(CompanyTrouble {
                at: now(),
                why: why.chars().take(200).collect(),
            });
            let _kept = org.members().declare_company(Some(&Company {
                refusal,
                ..company.clone()
            }));
            said
        })?;
    let members = org.members();
    if company.refusal.is_some() {
        let _kept = members.declare_company(Some(&Company {
            refusal: None,
            ..company.clone()
        }));
    }
    let account = CompanyAccount {
        issuer: &company.issuer,
        subject: &person.subject,
        email: person.email.as_deref().filter(|_| company.by_address),
        name: person.name.as_deref(),
    };
    let invitation = (!flow.invitation.is_empty()).then_some(flow.invitation.as_str());
    let member = members
        .company_person(account, invitation, now())
        .map_err(|error| match error {
            MemberError::CompanyUnknown => NOT_MEMBER,
            MemberError::CompanyTaken => {
                "The member with your address signs in with another account of your company. Ask an admin."
            }
            _ => FAILED,
        })?;
    members
        .start_session_proven(&member, Method::Company, person.at, now())
        .map(|(_id, token)| token)
        .map_err(|error| match error {
            MemberError::UnknownPerson(_) => NOT_MEMBER,
            _ => FAILED,
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::{Arc, Mutex};

    use axum::body::Body;
    use axum::extract::Request;
    use axum::http::{Response, header};
    use http_body_util::BodyExt as _;
    use ring::rand::SystemRandom;
    use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
    use serde_json::{Value, json};
    use sf_core::access::ADMIN_TEAM;
    use sf_core::host::HostError;
    use sf_front::Site as _;
    use sf_host::{OutsideReply, OutsideRequest};

    use super::*;
    use crate::sign_in::{SignInConfig, SignInSite, encode, parse_form};

    pub(crate) const ISSUER: &str = "https://id.acme.example";

    /// The company's service: a code is what a test wants to be said, given once.
    #[derive(Clone)]
    pub(crate) struct Service {
        key: Arc<EcdsaKeyPair>,
        used: Arc<Mutex<Vec<String>>>,
    }

    impl Service {
        pub(crate) fn new() -> Self {
            let random = SystemRandom::new();
            let of = &ECDSA_P256_SHA256_FIXED_SIGNING;
            let made = EcdsaKeyPair::generate_pkcs8(of, &random).unwrap();
            Self {
                key: Arc::new(EcdsaKeyPair::from_pkcs8(of, made.as_ref(), &random).unwrap()),
                used: Arc::default(),
            }
        }

        fn token(&self, form: &BTreeMap<String, String>) -> Value {
            let given: Value = serde_json::from_str(&form["code"]).unwrap();
            let proof = URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes()));
            let mut used = self.used.lock().unwrap();
            if used.contains(&form["code"])
                || given["code_challenge"] != proof
                || given["redirect_uri"] != form["redirect_uri"]
            {
                return json!({ "error": "invalid_grant" });
            }
            used.push(form["code"].clone());
            let mut claims = json!({ "iss": ISSUER, "aud": "stackforge", "iat": now(), "exp": now() + 60, "nonce": given["nonce"] });
            let said = given["claims"].as_object().unwrap().clone();
            claims.as_object_mut().unwrap().extend(said);
            json!({ "access_token": "a", "id_token": self.sign(&claims) })
        }

        pub(crate) fn sign(&self, claims: &Value) -> String {
            let part = |value: &Value| URL_SAFE_NO_PAD.encode(value.to_string());
            let signed = format!("{}.{}", part(&json!({ "alg": "ES256" })), part(claims));
            let seal = self.key.sign(&SystemRandom::new(), signed.as_bytes());
            let seal = URL_SAFE_NO_PAD.encode(seal.unwrap());
            format!("{signed}.{seal}")
        }
    }

    impl Outside for Service {
        fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
            let body = match request.url.strip_prefix(ISSUER).unwrap_or_default() {
                "/.well-known/openid-configuration" => json!({
                    "issuer": ISSUER,
                    "authorization_endpoint": format!("{ISSUER}/authorize"),
                    "token_endpoint": format!("{ISSUER}/token"),
                    "jwks_uri": format!("{ISSUER}/keys"),
                }),
                "/token" => {
                    let form = std::str::from_utf8(request.body.as_ref().unwrap()).unwrap();
                    self.token(&parse_form(form))
                }
                "/keys" => {
                    let point = self.key.public_key().as_ref();
                    let half = |from: usize| URL_SAFE_NO_PAD.encode(&point[from..from + 32]);
                    json!({ "keys": [{ "kty": "EC", "crv": "P-256", "x": half(1), "y": half(33) }] })
                }
                _ => json!(null),
            };
            Ok(OutsideReply {
                status: if body.is_null() { 404 } else { 200 },
                headers: Vec::new(),
                body: body.to_string().into_bytes(),
            })
        }
    }

    struct Acme {
        org: Arc<Org>,
        _dir: tempfile::TempDir,
    }

    impl Acme {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let config = SignInConfig::default();
            let org = Org::open(dir.path(), "acme.example", config, BTreeMap::new(), |_| {});
            let org = org.unwrap();
            org.call_outside(Box::new(Service::new()));
            let acme = Self {
                org: Arc::new(org),
                _dir: dir,
            };
            acme.set(true).unwrap();
            acme
        }

        fn change(&self, change: &CompanyChange) -> Result<Option<String>, CompanyError> {
            let vault = self.org.vault().unwrap();
            changed(
                &self.org.members(),
                &vault,
                change,
                "test",
                self.org.outside(),
            )
        }

        fn set(&self, by_address: bool) -> Result<Option<String>, CompanyError> {
            self.change(&CompanyChange::Set {
                issuer: ISSUER.into(),
                client_id: "stackforge".into(),
                client_secret: "s".into(),
                name: Some("Acme".into()),
                domain: None,
                by_address,
            })
        }

        fn member(&self, email: &str) -> String {
            let members = self.org.members();
            members.add_person(email, None, false, now()).unwrap()
        }

        async fn get(&self, path: &str, cookie: &str) -> Response<Body> {
            let request = Request::builder().uri(path).header(header::COOKIE, cookie);
            let site = SignInSite(Arc::clone(&self.org));
            site.answer(request.body(Body::empty()).unwrap()).await
        }

        /// Leaves for the company, and gives the way back once `claims` are proved there.
        async fn leave(&self, claims: &Value, query: &str) -> (String, String) {
            let left = self.get(&format!("{COMPANY_START}?{query}"), "").await;
            let to = left.headers()[header::LOCATION]
                .to_str()
                .unwrap()
                .to_owned();
            assert!(to.starts_with(&format!("{ISSUER}/authorize?")), "{to}");
            let asked = parse_form(to.split_once('?').unwrap().1);
            let mut code = json!(asked);
            code["claims"] = claims.clone();
            let back = format!(
                "{COMPANY_PATH}?state={}&code={}",
                asked["state"],
                encode(&code.to_string())
            );
            (back, cookie_of(&left, FLOW_COOKIE).unwrap())
        }

        async fn sign_in(&self, claims: &Value, query: &str) -> Result<String, String> {
            let (back, cookie) = self.leave(claims, query).await;
            self.come_back(&back, &cookie).await
        }

        /// Who is signed in then, or the page they read.
        async fn come_back(&self, back: &str, cookie: &str) -> Result<String, String> {
            let reply = self.get(back, cookie).await;
            match cookie_of(&reply, "__Host-sf_org") {
                Some(cookie) => {
                    let token = cookie.split_once('=').unwrap().1.to_owned();
                    let session = self.org.members().session(&token, now()).unwrap();
                    assert_eq!(session.assurance.method, Method::Company);
                    Ok(session.person)
                }
                None => Err(text(reply).await),
            }
        }
    }

    fn cookie_of(reply: &Response<Body>, name: &str) -> Option<String> {
        let all = reply.headers().get_all(header::SET_COOKIE).iter();
        all.filter_map(|cookie| cookie.to_str().ok()?.split(';').next())
            .find(|cookie| {
                cookie
                    .split_once('=')
                    .is_some_and(|(n, v)| n == name && !v.is_empty())
            })
            .map(str::to_owned)
    }

    async fn text(reply: Response<Body>) -> String {
        let bytes = reply.into_body().collect().await.unwrap().to_bytes();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    fn proven(subject: &str, email: &str) -> Value {
        json!({ "sub": subject, "email": email, "email_verified": true })
    }

    #[tokio::test]
    async fn a_member_is_known_by_their_address_once_then_by_their_account() {
        let acme = Acme::new();
        let ana = acme.member("ana@acme.example");
        let _bob = acme.member("bob@acme.example");
        let page = text(acme.get("/?app=notes&return=%2Fx", "").await).await;
        assert!(page.contains("Continue with Acme"), "{page}");

        let (back, cookie) = acme.leave(&proven("1", "Ana@acme.example"), "").await;
        assert_eq!(acme.come_back(&back, &cookie).await.as_ref(), Ok(&ana));
        // The code is spent.
        let again = acme.come_back(&back, &cookie).await.unwrap_err();
        assert!(again.contains("refused this Organization"), "{again}");
        let kept = acme.org.members().company().unwrap().unwrap().refusal;
        assert_eq!(kept.unwrap().why, "invalid_grant");

        // Renamed at the company, even to somebody else's address: still the same member.
        let renamed = acme.sign_in(&proven("1", "bob@acme.example"), "").await;
        assert_eq!(renamed.as_ref(), Ok(&ana));
        let company = acme.org.members().company().unwrap().unwrap();
        assert_eq!(company.refusal, None);
        assert_eq!(acme.org.members().company_people(ISSUER).unwrap(), 1);

        let taken = acme.sign_in(&proven("2", "ana@acme.example"), "").await;
        assert!(
            taken
                .unwrap_err()
                .contains("another account of your company")
        );
        acme.org.members().set_disabled(&ana, true).unwrap();
        let gone = acme.sign_in(&proven("1", "ana@acme.example"), "").await;
        assert!(gone.unwrap_err().contains("is not a member"));
    }

    #[tokio::test]
    async fn nobody_takes_a_place_by_an_address_or_from_another_browser() {
        let acme = Acme::new();
        acme.member("ana@acme.example");
        let mut unproven = proven("1", "ana@acme.example");
        unproven["email_verified"] = json!(false);
        for (claims, why) in [
            (unproven, "is not a member"),
            (proven("1", "eve@acme.example"), "is not a member"),
            (
                json!({ "sub": "1", "nonce": "another" }),
                "cannot be trusted",
            ),
        ] {
            let refused = acme.sign_in(&claims, "").await.unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }
        let claims = proven("1", "ana@acme.example");
        let (back, _) = acme.leave(&claims, "").await;
        let (_, other) = acme.leave(&claims, "").await;
        for cookie in ["", other.as_str()] {
            let refused = acme.come_back(&back, cookie).await.unwrap_err();
            assert!(refused.contains("took too long"), "{refused}");
        }
        acme.set(false).unwrap();
        assert!(acme.sign_in(&claims, "").await.is_err());
    }

    #[tokio::test]
    async fn required_it_leaves_the_other_ways_to_admins() {
        let acme = Acme::new();
        let ana = acme.member("ana@acme.example");
        let root = acme.member("root@acme.example");
        let before = {
            let members = acme.org.members();
            members.add_to_team(ADMIN_TEAM, &root).unwrap();
            members.sign_in_code("ana@acme.example", now()).unwrap()
        };
        acme.change(&CompanyChange::Require { on: true }).unwrap();
        {
            let members = acme.org.members();
            let code = |email| members.sign_in_code(email, now()).unwrap();
            assert_eq!(code("ana@acme.example"), None);
            assert!(code("root@acme.example").is_some());
            let old = members.check_sign_in_code("ana@acme.example", &before.unwrap(), now());
            assert!(old.is_err());
        }
        let signed = acme.sign_in(&proven("1", "ana@acme.example"), "").await;
        assert_eq!(signed, Ok(ana));

        // An invitation is accepted with the company's account, whatever its address there.
        let org = Arc::clone(&acme.org);
        let link = org.invite("lea@acme.example", &[], None).unwrap();
        let token = link.split_once("token=").unwrap().1.to_owned();
        let page = text(acme.get(&format!("/invite?token={token}"), "").await).await;
        assert!(
            page.contains("Continue with Acme") && !page.contains("<form"),
            "{page}"
        );
        let claims = proven("3", "l.roux@acme.example");
        let query = format!("invitation={token}");
        let lea = acme.sign_in(&claims, &query).await.unwrap();
        let person = acme.org.members().person(&lea).unwrap().unwrap();
        assert_eq!(person.email, "lea@acme.example");
        // Used once.
        let late = acme.sign_in(&proven("4", "t@acme.example"), &query).await;
        assert!(late.unwrap_err().contains("is not a member"));
    }

    #[test]
    fn a_change_that_signs_nobody_in_is_refused() {
        let acme = Acme::new();
        let set = |issuer: &str| {
            let change = CompanyChange::Set {
                issuer: issuer.into(),
                client_id: "a".into(),
                client_secret: "s".into(),
                name: None,
                domain: None,
                by_address: true,
            };
            acme.change(&change).unwrap_err().to_string()
        };
        assert!(set("http://id.acme.example").contains("https"));
        assert!(set("https://accounts.google.com").contains("main domain"));
        assert!(set("https://nobody.example").contains("Nothing that signs people in"));
        let kept = acme.org.members().company().unwrap().unwrap();
        assert_eq!(kept.client_id, "stackforge");
        acme.change(&CompanyChange::Remove {}).unwrap();
        assert!(acme.change(&CompanyChange::Require { on: true }).is_err());
    }

    #[tokio::test]
    async fn the_directory_is_answered_with_its_token_only() {
        let acme = Acme::new();
        let site = SignInSite(Arc::clone(&acme.org));
        let ask = async |token: &str, method: &str, body: &str| {
            let request = Request::builder()
                .method(method)
                .uri("/scim/v2/Users?filter=userName%20eq%20%22lea%40acme.example%22")
                .header(header::HOST, "sign-in.acme.example")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(body.to_owned()))
                .unwrap();
            let reply = site.answer(request).await;
            let status = reply.status().as_u16();
            let body: Value = serde_json::from_str(&text(reply).await).unwrap();
            (status, body)
        };
        assert_eq!(ask("sfd_guess", "GET", "").await.0, 401);
        let on = CompanyChange::Directory { on: true };
        let token = acme.change(&on).unwrap().unwrap();
        assert_eq!(ask(&token, "GET", "").await.1["totalResults"], 0);
        let lea = r#"{"userName":"lea@acme.example","externalId":"u-9"}"#;
        let (status, made) = ask(&token, "POST", lea).await;
        assert_eq!(status, 201, "{made}");
        let found = ask(&token, "GET", "").await.1;
        assert_eq!(found["Resources"][0]["id"], made["id"]);
        let location = made["meta"]["location"].as_str().unwrap();
        assert!(location.contains("sign-in.acme.example"), "{location}");
        acme.change(&CompanyChange::Directory { on: false })
            .unwrap();
        assert_eq!(ask(&token, "GET", "").await.0, 401);
    }
}
