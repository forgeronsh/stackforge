//! Sign-in with the company's own accounts on a server (OpenID Connect): the way to the
//! company's service and back. What the admin declared is with the members, its secret in the
//! Vault. Both are read at each sign-in, so a change made beside the server (`stackforge
//! sign-in`) counts at once.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sf_core::access::{Assurance, Method};
use sf_host::Outside;
use sf_host::approval::{Asks, company_approval};
use sf_host::oidc::{
    COMPANY_PATH, CameBack, CompanyClient, CompanyPerson, CompanyRefusal, company_name, discover,
    refused_issuer,
};
use sf_host::refused_webhook;
use sf_members::{
    Company, CompanyAccount, CompanyChange, CompanyTrouble, MemberError, Members, Tokens,
};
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
        CompanyChange::Assistants { on } => {
            let Some(company) = before else {
                return refused("Set your company's sign-in first: it says who approves.");
            };
            members.declare_company(Some(&Company {
                assistants: *on,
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
                required: before.as_ref().is_some_and(|company| company.required),
                // Said of the service that was declared then.
                assistants: before
                    .is_some_and(|company| company.assistants && company.issuer == *issuer),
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
    let account = account_of(&company, &person);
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

/// Why an approval of the company opens nothing.
pub(crate) enum NotApproved {
    /// This server does not take approvals.
    Off,
    /// Later may be better.
    Later,
    /// In words for who set it up.
    Refused(String),
    Failed,
}

impl From<MemberError> for NotApproved {
    fn from(error: MemberError) -> Self {
        Self::Refused(
            match error {
                MemberError::CompanyUnknown => {
                    "nobody here is this account: its person signs in here once, or is invited"
                }
                MemberError::CompanyTaken => {
                    "the member with this address signs in with another account"
                }
                MemberError::UnknownPerson(_) => "this member is turned off",
                _ => return Self::Failed,
            }
            .to_owned(),
        )
    }
}

/// An assistant presents what the company approved: a token of the MCP address. It calls the
/// service.
pub(crate) fn approved(
    org: &Org,
    assertion: &str,
    asks: &Asks,
    scope: &str,
) -> Result<Tokens, NotApproved> {
    let declared = || {
        let company = org.members().company()?;
        Ok::<_, NotApproved>(company.filter(|company| company.assistants))
    };
    let company = declared()?.ok_or(NotApproved::Off)?;
    let client = client_of(&company).ok_or(NotApproved::Off)?;
    let approval = company_approval(org.outside(), assertion, &client, asks, now())
        .map_err(|why| NotApproved::Refused(format!("this approval is not taken: {why}")))?
        .ok_or(NotApproved::Later)?;
    // Read again: the admin may have changed it while the service answered.
    if declared()?.is_none_or(|now| now.issuer != company.issuer) {
        return Err(NotApproved::Off);
    }
    let members = org.members();
    if !members.take_approval(&approval.id, approval.until, now())? {
        let why = "this approval was used already";
        return Err(NotApproved::Refused(why.to_owned()));
    }
    let person = &approval.person;
    let account = account_of(&company, person);
    let member = members.company_person(account, None, now())?;
    let assurance = Assurance {
        method: Method::Company,
        at: person.at,
    };
    let (client, resource) = (&asks.client, &asks.resource);
    Ok(members.approved(client, &member, resource, scope, assurance, now())?)
}

fn account_of<'a>(company: &'a Company, person: &'a CompanyPerson) -> CompanyAccount<'a> {
    CompanyAccount {
        issuer: &company.issuer,
        subject: &person.subject,
        email: person.email.as_deref().filter(|_| company.by_address),
        name: person.name.as_deref(),
    }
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
    use sf_front::{ByLabel, Site as _};
    use sf_host::{OutsideReply, OutsideRequest};

    use super::*;
    use crate::mcp::McpSite;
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
            // What approves an application says that it is one.
            let typ = claims.get("client_id").map(|_| "oauth-id-jag+jwt");
            let header = json!({ "alg": "ES256", "typ": typ.unwrap_or("JWT") });
            let signed = format!("{}.{}", part(&header), part(claims));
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
            Self::with(Service::new())
        }

        fn with(service: Service) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let config = SignInConfig::default();
            let org = Org::open(dir.path(), "acme.example", config, BTreeMap::new(), |_| {});
            let org = org.unwrap();
            org.call_outside(Box::new(service));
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

    #[test]
    fn an_assistant_the_company_approved_connects_until_it_does_not() {
        let service = Service::new();
        let acme = Acme::with(service.clone());
        let ana = acme.member("ana@acme.example");
        let asks = Asks {
            client: "claude-of-acme".into(),
            issuer: "https://mcp.acme.example".into(),
            resource: "https://mcp.acme.example/mcp".into(),
        };
        let ask = |id: &str, more: Value| {
            let mut claims = json!({ "iss": ISSUER, "aud": asks.issuer, "client_id": asks.client, "jti": id, "iat": now(), "exp": now() + 60 });
            let said = [proven("1", "ana@acme.example"), more];
            for said in said {
                claims
                    .as_object_mut()
                    .unwrap()
                    .extend(said.as_object().unwrap().clone());
            }
            approved(&acme.org, &service.sign(&claims), &asks, "mcp").map_err(|why| match why {
                NotApproved::Refused(why) => why,
                NotApproved::Off => "off".into(),
                NotApproved::Later | NotApproved::Failed => "failed".into(),
            })
        };
        let opens = |token: &str| {
            let members = acme.org.members();
            members.bearer(token, &asks.resource, now()).ok()
        };
        let switch = |on| acme.change(&CompanyChange::Assistants { on });
        assert_eq!(ask("1", json!({})), Err("off".into()));
        switch(true).unwrap();
        let first = ask("1", json!({})).unwrap();
        assert_eq!(first.refresh_token, None);
        let bearer = opens(&first.access_token).unwrap();
        assert_eq!(
            (bearer.person, bearer.assurance.method),
            (ana.clone(), Method::Company)
        );

        assert!(ask("1", json!({})).unwrap_err().contains("used already"));
        for (more, why) in [
            (json!({ "client_id": "another" }), "client"),
            (json!({ "aud": "https://mcp.other.example" }), "audience"),
            (
                json!({ "sub": "2", "email": "eve@acme.example" }),
                "nobody here",
            ),
            (json!({ "sub": "2" }), "another account"),
        ] {
            let refused = ask(why, more).unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }

        // Approved again: the same connection. A new secret changes nothing.
        acme.set(true).unwrap();
        let second = ask("2", json!({})).unwrap();
        let connections = acme.org.members().mcp_connections(Some(&ana)).unwrap();
        assert_eq!(connections.len(), 1);
        switch(false).unwrap();
        for ended in [&first, &second] {
            assert_eq!(opens(&ended.access_token), None);
        }
        switch(true).unwrap();
        acme.org.members().set_disabled(&ana, true).unwrap();
        assert!(ask("3", json!({})).unwrap_err().contains("turned off"));
        acme.change(&CompanyChange::Remove {}).unwrap();
        assert!(switch(true).is_err());
    }

    #[tokio::test]
    async fn the_mcp_address_takes_an_approval() {
        let service = Service::new();
        let acme = Acme::with(service.clone());
        acme.member("ana@acme.example");
        let site = McpSite {
            org: Arc::clone(&acme.org),
            apps: ByLabel::default(),
            code_mode: None,
        };
        let ask = async |path: &str, body: Option<String>| {
            let request = Request::builder()
                .method(if body.is_some() { "POST" } else { "GET" })
                .uri(path)
                .body(Body::from(body.unwrap_or_default()));
            let reply = site.answer(request.unwrap()).await;
            let status = reply.status().as_u16();
            let body: Value = serde_json::from_str(&text(reply).await).unwrap();
            (status, body)
        };
        let origin = acme.org.origin("mcp");
        let mut claims = proven("1", "ana@acme.example");
        let more = json!({ "iss": ISSUER, "aud": origin, "client_id": "claude", "jti": "1", "iat": now(), "exp": now() + 60 });
        let more = more.as_object().unwrap().clone();
        claims.as_object_mut().unwrap().extend(more);
        let form = |resource: &str| {
            let grant = encode(sf_host::approval::APPROVAL_GRANT);
            let assertion = service.sign(&claims);
            Some(format!(
                "grant_type={grant}&client_id=claude&assertion={assertion}&resource={}",
                encode(resource)
            ))
        };
        let metadata = "/.well-known/oauth-authorization-server";
        let grants = |found: &Value| found["grant_types_supported"].as_array().unwrap().len();
        assert_eq!(grants(&ask(metadata, None).await.1), 2);
        let (status, refused) = ask("/token", form(&origin)).await;
        assert_eq!(
            (status, &refused["error"]),
            (400, &json!("unsupported_grant_type"))
        );

        acme.change(&CompanyChange::Assistants { on: true })
            .unwrap();
        assert_eq!(grants(&ask(metadata, None).await.1), 3);
        let other = ask("/token", form("https://mcp.other.example/mcp")).await.1;
        assert_eq!(other["error"], "invalid_target");
        let (status, given) = ask("/token", form(&format!("{origin}/mcp"))).await;
        assert_eq!(
            (status, &given["expires_in"]),
            (200, &json!(3600)),
            "{given}"
        );
        assert_eq!(given.get("refresh_token"), None);
        let (status, again) = ask("/token", form(&origin)).await;
        assert_eq!((status, &again["error"]), (400, &json!("invalid_grant")));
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
