//! The Organization's MCP address (P2-16): `mcp.<domain>/mcp`, one address for the tools of
//! every app, each tool acting for the member with their levels in its app.
//!
//! - **Authorization**: the server is the OAuth 2.1 authorization server of its own MCP
//!   address, as the MCP authorization specification (revision 2026-07-28) asks: protected
//!   resource metadata (RFC 9728), server metadata (RFC 8414), clients known by their metadata
//!   document (CIMD) or registered (RFC 7591, deprecated, kept for the clients that have nothing
//!   else), PKCE S256, `resource` (RFC 8707), `iss` in the response (RFC 9207). The member signs
//!   in at `sign-in.<domain>` as for any app, then agrees on a consent screen. Grants and tokens
//!   live in `members.sqlite` ([`sf_members`]).
//! - **Tools**: `tools/list` asks each app the member may open for its own list (the app filters
//!   by the member's levels, as for its API) and names each tool `<app>_<tool>`, as Cloudflare's
//!   MCP portals do: the app's label has no `_`, so the first `_` splits the name back.
//!   `tools/call` goes to that app's `/mcp`, through its front, with the member's ticket and
//!   levels.
//! - **Audit**: each call is written to the audit log of the app it reached (`mcp.call`, the
//!   tool as resource, the member as actor), in the chain of the app's host.
//!
//! Stateless, as revision 2026-07-28 is: one POST per request, JSON answers, no session.
//! The 2025 revisions (`initialize` first) are answered too.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sf_core::host::Actor;
use sf_front::{BoxFuture, ByLabel, Front, SESSION_COOKIE, Site, cookie};
use sf_host::approval::{APPROVAL_GRANT, APPROVAL_PROFILE, Asks};
use sf_host::{Host, Note};
use sf_members::{
    Consent, MemberError, OAuthClient, OAuthRefusal, SessionInfo, Tokens, client_from_document,
    fingerprint, redirect_matches,
};

use crate::codemode::{Bridge, CodeMode};
use crate::company::{NotApproved, approved};
use crate::outside::{Network, private};
use crate::sign_in::{
    Org, SESSION_PATH, SIGN_IN_LABEL, encode, escape, now, page, parse_form, redirect, safe_return,
    session_cookie,
};

/// The label of the MCP address: `mcp.<domain>`.
pub const MCP_LABEL: &str = "mcp";
/// Its path: the canonical address of the MCP server is `<origin>/mcp`.
pub const MCP_PATH: &str = "/mcp";
/// The one scope: the member's apps, with the member's rights.
pub const SCOPE: &str = "mcp";
/// The revisions this address speaks, newest first.
pub const PROTOCOL_VERSIONS: [&str; 4] = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];
/// The revision used with the apps behind (the SDK's stateless endpoint).
const APP_PROTOCOL: &str = "2026-07-28";
/// What the address answers a 2025 client that asks for a revision it does not know.
const LEGACY_DEFAULT: &str = "2025-11-25";
/// A client's metadata document is read again after a day.
const DOCUMENT_TTL: i64 = 24 * 60 * 60;
/// The largest MCP request, and the largest answer of an app.
const BODY_BYTES: usize = 4 * 1024 * 1024;
const APP_BODY_BYTES: usize = 16 * 1024 * 1024;
const FORM_BYTES: usize = 16 * 1024;
/// A tool name, as the Claude API takes it.
const MAX_TOOL_NAME: usize = 64;
/// The two tools of code mode.
const SEARCH: &str = "search";
const EXECUTE: &str = "execute";
/// The tools of the views: a card in the chat, a panel beside it, and the two a view calls.
const SHOW: &str = "forgeron_show";
const OPEN: &str = "forgeron_open";
const VIEW_SOURCE: &str = "forgeron_view_source";
const VIEW_CALL: &str = "forgeron_call";
/// Where an app's build writes its sealed views, under `assets/`.
const VIEWS_DIR: &str = "_sf/views";

/// Reads a client's metadata document (CIMD) from its `https` address.
pub type ReadDocument = dyn Fn(&str) -> Result<Value, String> + Send + Sync;

/// How the server reads client metadata documents. The default reads them over HTTPS, from
/// public addresses only; tests give their own.
#[derive(Clone)]
pub struct ClientDocuments(pub Arc<ReadDocument>);

impl Default for ClientDocuments {
    fn default() -> Self {
        Self(Arc::new(read_document))
    }
}

impl fmt::Debug for ClientDocuments {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ClientDocuments")
    }
}

/// One app behind the MCP address: its front (gate passed for the member), and its host for
/// the audit (the live version's, which an update changes).
#[derive(Clone)]
pub(crate) struct McpApp {
    pub front: Arc<Front>,
    pub host: Arc<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
}

/// The MCP address of the Organization.
#[derive(Clone)]
pub(crate) struct McpSite {
    pub org: Arc<Org>,
    pub apps: ByLabel<McpApp>,
    /// Code mode (`search` and `execute`); `None`: one tool per operation.
    pub code_mode: Option<Arc<CodeMode>>,
}

impl Site for McpSite {
    fn answer(&self, request: Request) -> BoxFuture<'_, Response<Body>> {
        Box::pin(async move { self.serve(request).await })
    }
}

// What the address publishes.

impl McpSite {
    fn issuer(&self) -> String {
        self.org.origin(MCP_LABEL)
    }

    fn resource(&self) -> String {
        format!("{}{MCP_PATH}", self.issuer())
    }

    fn resource_metadata_url(&self) -> String {
        format!(
            "{}/.well-known/oauth-protected-resource{MCP_PATH}",
            self.issuer()
        )
    }

    async fn serve(&self, request: Request) -> Response<Body> {
        let method = request.method().clone();
        let path = request.uri().path().to_owned();
        if method == Method::OPTIONS {
            return cors(StatusCode::NO_CONTENT.into_response());
        }
        match (method, path.as_str()) {
            (Method::POST, MCP_PATH) => cors(self.mcp(request).await),
            (_, MCP_PATH) => cors(
                (
                    StatusCode::METHOD_NOT_ALLOWED,
                    [(header::ALLOW, "POST, OPTIONS")],
                )
                    .into_response(),
            ),
            (
                Method::GET,
                "/.well-known/oauth-protected-resource"
                | "/.well-known/oauth-protected-resource/mcp",
            ) => cors(json_response(
                StatusCode::OK,
                &json!({
                    "resource": self.resource(),
                    "authorization_servers": [self.issuer()],
                    "scopes_supported": [SCOPE],
                    "bearer_methods_supported": ["header"],
                    "resource_name": format!("{} apps", self.org.org_name()),
                }),
            )),
            (
                Method::GET,
                "/.well-known/oauth-authorization-server"
                | "/.well-known/oauth-authorization-server/mcp"
                | "/.well-known/openid-configuration"
                | "/.well-known/openid-configuration/mcp",
            ) => cors(json_response(StatusCode::OK, &self.server_metadata())),
            (Method::POST, "/register") => cors(self.register(request).await),
            (Method::GET, "/authorize") => {
                let query = parse_form(request.uri().query().unwrap_or(""));
                self.authorize(request.headers(), request.uri(), &query, false)
                    .await
            }
            (Method::POST, "/authorize") => {
                let (parts, body) = request.into_parts();
                match read_body(body, FORM_BYTES).await {
                    Some(body) => {
                        let form = parse_form(std::str::from_utf8(&body).unwrap_or(""));
                        self.authorize(&parts.headers, &parts.uri, &form, true)
                            .await
                    }
                    None => page(StatusCode::PAYLOAD_TOO_LARGE, "Too large", ""),
                }
            }
            (Method::POST, "/token") => cors(self.token(request).await),
            (Method::POST, "/revoke") => cors(self.revoke(request).await),
            (Method::GET, SESSION_PATH) => self.session_handshake(&request),
            (Method::GET, "/") => self.home(),
            _ => page(StatusCode::NOT_FOUND, "Not found", ""),
        }
    }

    fn server_metadata(&self) -> Value {
        let issuer = self.issuer();
        let company = self.org.members().company().ok().flatten();
        let approves = company.is_some_and(|company| company.assistants);
        let mut grants = vec!["authorization_code", "refresh_token"];
        let mut metadata = json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{issuer}/authorize"),
            "token_endpoint": format!("{issuer}/token"),
            "registration_endpoint": format!("{issuer}/register"),
            "revocation_endpoint": format!("{issuer}/revoke"),
            "scopes_supported": [SCOPE],
            "response_types_supported": ["code"],
            "response_modes_supported": ["query"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none"],
            "revocation_endpoint_auth_methods_supported": ["none"],
            "client_id_metadata_document_supported": true,
            "authorization_response_iss_parameter_supported": true,
        });
        if let Some(fields) = metadata.as_object_mut() {
            if approves {
                grants.push(APPROVAL_GRANT);
                let profiles = json!([APPROVAL_PROFILE]);
                fields.insert("authorization_grant_profiles_supported".into(), profiles);
            }
            fields.insert("grant_types_supported".into(), json!(grants));
        }
        metadata
    }

    /// What a person who opens the address in a browser reads: how to connect Claude.
    fn home(&self) -> Response<Body> {
        let url = self.resource();
        let name = self.org.org_name();
        let label = connector_name(name);
        page(
            StatusCode::OK,
            &format!("{name}'s apps for Claude"),
            &format!(
                "<p class=\"fg-muted\">This is the MCP address of {}: <code class=\"fg-mono\">{}</code></p><p class=\"fg-muted\">Add it to Claude (Settings, Connectors, Add custom connector), or in a terminal:</p><pre class=\"fg-mono\">claude mcp add --transport http {} {}</pre><p class=\"fg-auth-hint\">You sign in with your work account; Claude then sees and does what you can in your apps.</p>",
                escape(name),
                escape(&url),
                escape(&label),
                escape(&url)
            ),
        )
    }
}

/// The name of the Organization's connector in an assistant (`claude mcp add … <name>`):
/// its name in lower case, `-` for anything else.
pub(crate) fn connector_name(org_name: &str) -> String {
    let label: String = org_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    label.trim_matches('-').to_owned()
}

// Authorization.

/// A refusal of the authorization endpoint that cannot go back to the client: shown.
/// Where a client's address leads, as the consent screen says it: a name anyone may take.
fn destination(uri: &str) -> String {
    match sf_members::address(uri) {
        Some(a) if a.scheme == "https" => a.host,
        Some(a) if a.scheme != "http" => format!("an app ({}://)", a.scheme),
        _ => "an app on this computer".to_owned(),
    }
}

fn refused_page(text: &str) -> Response<Body> {
    page(
        StatusCode::BAD_REQUEST,
        "This app cannot connect",
        &format!("<p>{}</p>", escape(text)),
    )
}

impl McpSite {
    /// The person signed in on this address, from its own cookie.
    fn signed_in(&self, headers: &HeaderMap) -> Option<(String, SessionInfo)> {
        let token = cookie(headers, SESSION_COOKIE)?;
        let info = self
            .org
            .members()
            .app_session(&token, MCP_LABEL, now())
            .ok()?;
        Some((token, info))
    }

    /// The end of the sign-in handshake: the code from `sign-in.<domain>` becomes this
    /// address's cookie.
    fn session_handshake(&self, request: &Request) -> Response<Body> {
        let query = parse_form(request.uri().query().unwrap_or(""));
        let code = query.get("code").map_or("", String::as_str);
        let back = safe_return(query.get("return").map(String::as_str));
        let exchanged = self.org.members().exchange_code(code, MCP_LABEL, now());
        match exchanged {
            Ok(session) => {
                let age = session.expires.saturating_sub(now()).max(0);
                redirect(
                    &back,
                    Some(&session_cookie(SESSION_COOKIE, &session.token, age)),
                )
            }
            Err(_) => page(
                StatusCode::BAD_REQUEST,
                "Sign-in link expired",
                "<p>This link has expired: go back to your app and connect again.</p>",
            ),
        }
    }

    /// The client a `client_id` names: a document read (again, after a day), or a client
    /// that registered.
    async fn client(&self, id: &str) -> Result<OAuthClient, String> {
        let known = self.org.members().client(id).map_err(|e| e.to_string())?;
        if !id.starts_with("https://") {
            return known.ok_or_else(|| "This app is not known to the server.".to_owned());
        }
        if let Some(client) = known.filter(|c| now().saturating_sub(c.fetched) < DOCUMENT_TTL) {
            return Ok(client);
        }
        let read = Arc::clone(&self.org.client_documents().0);
        let url = id.to_owned();
        let document = tokio::task::spawn_blocking(move || read(&url))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("The app's description could not be read ({e})."))?;
        let client = client_from_document(id, &document, now())
            .map_err(|(_, why)| format!("The app's description is not valid: {why}."))?;
        self.org
            .members()
            .remember_client(&client, now())
            .map_err(|e| e.to_string())?;
        Ok(client)
    }

    async fn authorize(
        &self,
        headers: &HeaderMap,
        uri: &axum::http::Uri,
        params: &BTreeMap<String, String>,
        posted: bool,
    ) -> Response<Body> {
        let field = |name: &str| params.get(name).map_or("", String::as_str);
        // Signed in first: nothing is read from elsewhere for someone who is not a member.
        let Some((token, session)) = self.signed_in(headers) else {
            if posted {
                return page(
                    StatusCode::UNAUTHORIZED,
                    "Signed out",
                    "<p>Your session has ended: go back to your app and connect again.</p>",
                );
            }
            let back = uri.path_and_query().map_or("/", |p| p.as_str()).to_owned();
            return redirect(
                &format!(
                    "{}/?app={MCP_LABEL}&return={}",
                    self.org.origin(SIGN_IN_LABEL),
                    encode(&back)
                ),
                None,
            );
        };
        let client = match self.client(field("client_id")).await {
            Ok(client) => client,
            Err(why) => return refused_page(&why),
        };
        let redirect_uri = field("redirect_uri");
        if !redirect_matches(&client.redirect_uris, redirect_uri) {
            return refused_page("The app asked to go back to an address it did not declare.");
        }
        let back =
            |error: &str| self.back_to_client(redirect_uri, field("state"), &[("error", error)]);
        if field("response_type") != "code" {
            return back("unsupported_response_type");
        }
        if field("code_challenge_method") != "S256" || field("code_challenge").len() != 43 {
            return back("invalid_request");
        }
        let resource = self.resource();
        let asked = field("resource").trim_end_matches('/');
        if !asked.is_empty()
            && !asked.eq_ignore_ascii_case(&resource)
            && !asked.eq_ignore_ascii_case(&self.issuer())
        {
            return back("invalid_target");
        }
        let csrf = fingerprint(&format!("{token}\nmcp-consent"));
        if !posted {
            return self.consent_page(&client, &session.person, params, &csrf);
        }
        if field("csrf") != csrf {
            return refused_page("This form has expired: go back to your app and connect again.");
        }
        if field("decision") != "allow" {
            return back("access_denied");
        }
        let code = self.org.members().authorization_code(
            &Consent {
                client: &client.id,
                person: &session.person,
                redirect_uri,
                challenge: field("code_challenge"),
                resource: &resource,
                scope: SCOPE,
                assurance: session.assurance,
            },
            now(),
        );
        match code {
            Ok(code) => self.back_to_client(redirect_uri, field("state"), &[("code", &code)]),
            Err(_) => back("server_error"),
        }
    }

    /// Sends the browser back to the client with `params`, its `state` and this issuer.
    fn back_to_client(
        &self,
        redirect_uri: &str,
        state: &str,
        params: &[(&str, &str)],
    ) -> Response<Body> {
        let mut to = redirect_uri.to_owned();
        let mut sep = if to.contains('?') { '&' } else { '?' };
        let issuer = self.issuer();
        let state = (!state.is_empty()).then_some(("state", state));
        for (name, value) in params
            .iter()
            .copied()
            .chain(state)
            .chain([("iss", issuer.as_str())])
        {
            to.push(sep);
            to.push_str(name);
            to.push('=');
            to.push_str(&query_encode(value));
            sep = '&';
        }
        redirect(&to, None)
    }

    fn consent_page(
        &self,
        client: &OAuthClient,
        person: &str,
        params: &BTreeMap<String, String>,
        csrf: &str,
    ) -> Response<Body> {
        let apps = self.reachable(person);
        let list = if apps.is_empty() {
            "<p>You have no app it could use yet.</p>".to_owned()
        } else {
            format!(
                "<ul>{}</ul>",
                apps.iter()
                    .map(|a| format!("<li>{}</li>", escape(a)))
                    .collect::<String>()
            )
        };
        let hidden: String = [
            "client_id",
            "redirect_uri",
            "response_type",
            "code_challenge",
            "code_challenge_method",
            "state",
            "resource",
            "scope",
        ]
        .iter()
        .filter_map(|name| params.get(*name).map(|v| (name, v)))
        .map(|(name, value)| {
            format!(
                "<input type=\"hidden\" name=\"{name}\" value=\"{}\">",
                escape(value)
            )
        })
        .collect();
        let from = sf_members::address(&client.id)
            .map(|a| a.host)
            .unwrap_or_default();
        let from = if from.is_empty() {
            String::new()
        } else {
            format!(" ({})", escape(&from))
        };
        let to = destination(params.get("redirect_uri").map_or("", String::as_str));
        page(
            StatusCode::OK,
            &format!("Connect {}", client.name),
            &format!(
                "<p><strong>{}</strong>{from} asks to use your apps of {}, as you: it will see and do what you can, nothing more.</p><p>If you allow it, you go back to <strong>{}</strong>. Cancel if you did not start this yourself.</p>{list}<p>You can end this connection at any time.</p><form method=\"post\" action=\"/authorize\">{hidden}<input type=\"hidden\" name=\"csrf\" value=\"{csrf}\"><button class=\"fg-btn fg-btn-primary fg-btn-lg\" name=\"decision\" value=\"allow\">Allow</button><button class=\"fg-btn fg-btn-ghost fg-btn-lg\" name=\"decision\" value=\"deny\">Cancel</button></form>",
                escape(&client.name),
                escape(self.org.org_name()),
                escape(&to),
            ),
        )
    }

    async fn register(&self, request: Request) -> Response<Body> {
        let Some(body) = read_body(request.into_body(), FORM_BYTES).await else {
            return oauth_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "invalid_client_metadata",
                "too large",
            );
        };
        let Ok(metadata) = serde_json::from_slice::<Value>(&body) else {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_client_metadata",
                "not JSON",
            );
        };
        let registered = self.org.members().register_client(&metadata, now());
        match registered {
            Ok(Ok(client)) => json_response(
                StatusCode::CREATED,
                &json!({
                    "client_id": client.id,
                    "client_id_issued_at": client.fetched,
                    "client_name": client.name,
                    "redirect_uris": client.redirect_uris,
                    "grant_types": ["authorization_code", "refresh_token"],
                    "response_types": ["code"],
                    "token_endpoint_auth_method": "none",
                }),
            ),
            Ok(Err((refusal, why))) => oauth_error(StatusCode::BAD_REQUEST, refusal.as_str(), &why),
            Err(_) => oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", ""),
        }
    }

    async fn token(&self, request: Request) -> Response<Body> {
        let Some(body) = read_body(request.into_body(), FORM_BYTES).await else {
            return oauth_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "invalid_request",
                "too large",
            );
        };
        let form = parse_form(std::str::from_utf8(&body).unwrap_or(""));
        let field = |name: &str| form.get(name).map_or("", String::as_str);
        let resource = Some(field("resource").trim_end_matches('/'))
            .filter(|r| !r.is_empty())
            .map(|r| {
                if r.eq_ignore_ascii_case(&self.issuer()) {
                    self.resource()
                } else {
                    r.to_owned()
                }
            });
        let client = field("client_id");
        if field("grant_type") == APPROVAL_GRANT {
            return self
                .approved(field("assertion"), client, resource.as_deref())
                .await;
        }
        if client.is_empty() || self.org.members().client(client).ok().flatten().is_none() {
            return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client", "unknown client");
        }
        let members = self.org.members();
        let tokens = match field("grant_type") {
            "authorization_code" => members.redeem_code(
                field("code"),
                client,
                field("redirect_uri"),
                field("code_verifier"),
                resource.as_deref(),
                now(),
            ),
            "refresh_token" => {
                members.refresh(field("refresh_token"), client, resource.as_deref(), now())
            }
            _ => {
                return oauth_error(StatusCode::BAD_REQUEST, "unsupported_grant_type", "");
            }
        };
        drop(members);
        match tokens {
            Ok(tokens) => tokens_given(&tokens),
            Err(MemberError::OAuth(refusal)) => {
                oauth_error(StatusCode::BAD_REQUEST, refusal.as_str(), "")
            }
            Err(_) => oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", ""),
        }
    }

    /// What the company approved, for a token. The client need not be known here: the company
    /// says which it is. Its description is read for the name the member sees in their
    /// connections.
    async fn approved(
        &self,
        assertion: &str,
        client: &str,
        resource: Option<&str>,
    ) -> Response<Body> {
        let asks = Asks {
            client: client.to_owned(),
            issuer: self.issuer(),
            resource: self.resource(),
        };
        if resource.is_some_and(|resource| resource != asks.resource) {
            return oauth_error(StatusCode::BAD_REQUEST, "invalid_target", "");
        }
        let (org, assertion) = (Arc::clone(&self.org), assertion.to_owned());
        // It calls the company's service.
        let done =
            tokio::task::spawn_blocking(move || approved(&org, &assertion, &asks, SCOPE)).await;
        let (status, error, why) = match done.unwrap_or(Err(NotApproved::Failed)) {
            Ok(tokens) => {
                if client.starts_with("https://") {
                    let _named = self.client(client).await;
                }
                return tokens_given(&tokens);
            }
            Err(NotApproved::Off) => (
                StatusCode::BAD_REQUEST,
                "unsupported_grant_type",
                "this Organization does not take approvals".to_owned(),
            ),
            Err(NotApproved::Refused(why)) => (StatusCode::BAD_REQUEST, "invalid_grant", why),
            Err(NotApproved::Later) => (
                StatusCode::SERVICE_UNAVAILABLE,
                "temporarily_unavailable",
                "the company's service does not give its keys now".to_owned(),
            ),
            Err(NotApproved::Failed) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                String::new(),
            ),
        };
        oauth_error(status, error, &why)
    }

    async fn revoke(&self, request: Request) -> Response<Body> {
        let Some(body) = read_body(request.into_body(), FORM_BYTES).await else {
            return oauth_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "invalid_request",
                "too large",
            );
        };
        let form = parse_form(std::str::from_utf8(&body).unwrap_or(""));
        let token = form.get("token").map_or("", String::as_str);
        match self.org.members().revoke_token(token) {
            Ok(()) => StatusCode::OK.into_response(),
            Err(_) => oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", ""),
        }
    }
}

fn tokens_given(tokens: &Tokens) -> Response<Body> {
    let mut given = json!({
        "access_token": tokens.access_token,
        "token_type": "Bearer",
        "expires_in": tokens.expires_in,
        "scope": tokens.scope,
    });
    if let (Some(refresh), Some(fields)) = (&tokens.refresh_token, given.as_object_mut()) {
        fields.insert("refresh_token".into(), json!(refresh));
    }
    json_response(StatusCode::OK, &given)
}

// The MCP server.

/// A JSON-RPC answer.
fn rpc_result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// How a call through the address ended, for the audit.
enum Outcome {
    Ok,
    ToolError,
    Refused,
    /// The member may not open the app: the call never reached it.
    NoAccess,
    Failed,
}

impl McpSite {
    /// The apps behind the address a person may open, by label: the launcher's rule (at least
    /// one level in the app). Each app then shows only the tools their levels allow, as its API
    /// does.
    fn reachable(&self, person: &str) -> Vec<String> {
        self.org
            .app_labels()
            .into_iter()
            .filter(|label| self.apps.get(label).is_some() && self.org.opens(person, label))
            .collect()
    }

    fn unauthorized(&self, error: Option<&str>) -> Response<Body> {
        let mut challenge = format!(
            "Bearer resource_metadata=\"{}\", scope=\"{SCOPE}\"",
            self.resource_metadata_url()
        );
        if let Some(error) = error {
            challenge.push_str(&format!(", error=\"{error}\""));
        }
        let mut response = json_response(
            StatusCode::UNAUTHORIZED,
            &json!({ "error": error.unwrap_or("unauthorized") }),
        );
        if let Ok(value) = HeaderValue::from_str(&challenge) {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, value);
        }
        response
    }

    async fn mcp(&self, request: Request) -> Response<Body> {
        let bearer = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| {
                v.strip_prefix("Bearer ")
                    .or_else(|| v.strip_prefix("bearer "))
            })
            .map(str::trim)
            .map(str::to_owned);
        let Some(token) = bearer else {
            return self.unauthorized(None);
        };
        let checked = self.org.members().bearer(&token, &self.resource(), now());
        let bearer = match checked {
            Ok(bearer) => bearer,
            Err(MemberError::OAuth(OAuthRefusal::InvalidToken)) => {
                return self.unauthorized(Some("invalid_token"));
            }
            Err(_) => return json_response(StatusCode::INTERNAL_SERVER_ERROR, &json!({})),
        };
        let asked_version = request
            .headers()
            .get("mcp-protocol-version")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        if let Some(version) = &asked_version
            && !PROTOCOL_VERSIONS.contains(&version.as_str())
        {
            return json_response(
                StatusCode::BAD_REQUEST,
                &rpc_error(
                    &Value::Null,
                    -32600,
                    &format!("Unsupported protocol version {version}"),
                ),
            );
        }
        let Some(body) = read_body(request.into_body(), BODY_BYTES).await else {
            return json_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &rpc_error(&Value::Null, -32600, "Request too large"),
            );
        };
        let Ok(message) = serde_json::from_slice::<Value>(&body) else {
            return json_response(
                StatusCode::BAD_REQUEST,
                &rpc_error(&Value::Null, -32700, "Parse error"),
            );
        };
        if !message.is_object() {
            return json_response(
                StatusCode::BAD_REQUEST,
                &rpc_error(&Value::Null, -32600, "One JSON-RPC message per request"),
            );
        }
        let Some(id) = message.get("id").cloned() else {
            // A notification (`notifications/initialized`, a cancel): nothing to answer.
            return StatusCode::ACCEPTED.into_response();
        };
        let method = message.get("method").and_then(Value::as_str).unwrap_or("");
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        let caller = Caller {
            person: bearer.person,
            assurance: json!({ "method": bearer.assurance.method.as_str(), "at": bearer.assurance.at }),
        };
        let answer = match method {
            "initialize" => {
                let asked = params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let version = if PROTOCOL_VERSIONS.contains(&asked) {
                    asked
                } else {
                    LEGACY_DEFAULT
                };
                rpc_result(
                    &id,
                    json!({
                        "protocolVersion": version,
                        "capabilities": { "tools": {}, "resources": {} },
                        "serverInfo": self.server_info(),
                        "instructions": self.instructions(&caller.person),
                    }),
                )
            }
            "server/discover" => rpc_result(
                &id,
                json!({
                    "supportedVersions": PROTOCOL_VERSIONS,
                    "capabilities": { "tools": {}, "resources": {} },
                    "serverInfo": self.server_info(),
                    "instructions": self.instructions(&caller.person),
                }),
            ),
            "ping" => rpc_result(&id, json!({})),
            "tools/list" => rpc_result(&id, json!({ "tools": self.list(&caller).await })),
            "resources/list" => self.resources_list(&id).await,
            "resources/read" => self.resources_read(&id, &params).await,
            "tools/call" => match &self.code_mode {
                Some(_)
                    if matches!(
                        params.get("name").and_then(Value::as_str),
                        Some(SHOW | OPEN | VIEW_SOURCE | VIEW_CALL)
                    ) =>
                {
                    self.view_tool(&id, &params, &caller).await
                }
                Some(code_mode)
                    if matches!(
                        params.get("name").and_then(Value::as_str),
                        Some(SEARCH | EXECUTE)
                    ) =>
                {
                    self.run_script(code_mode, &id, &params, &caller).await
                }
                _ => self.call(&id, &params, &caller).await,
            },
            _ => rpc_error(&id, -32601, &format!("Method not found: {method}")),
        };
        json_response(StatusCode::OK, &answer)
    }

    fn server_info(&self) -> Value {
        json!({
            "name": "stackforge",
            "title": format!("{} apps", self.org.org_name()),
            "version": env!("CARGO_PKG_VERSION"),
        })
    }

    fn instructions(&self, person: &str) -> String {
        let apps = self.reachable(person);
        if self.code_mode.is_some() {
            let mut text = format!(
                "The apps of {} the member can open: {}. Use search to find what they can do and the signature of an operation, then execute to run a short JavaScript function that calls them (apps.<app>.<module>.<verb>), as the member and with their rights. A write is a preview until it goes through apps.apply: show the member what will change and wait for their agreement first.",
                self.org.org_name(),
                if apps.is_empty() {
                    "none".to_owned()
                } else {
                    apps.join(", ")
                }
            );
            let views = self.app_views(person);
            if !views.is_empty() {
                text.push_str("\nViews: forgeron_show draws a card in the chat, forgeron_open a panel beside it. Pass app, view and params.");
                for (app, listed) in views {
                    for v in listed {
                        text.push_str(&format!(
                            "\n- {app} / {} ({}): {}. {}",
                            text_at(&v, "/name"),
                            text_at(&v, "/kind"),
                            text_at(&v, "/title"),
                            text_at(&v, "/description")
                        ));
                    }
                }
            }
            return text;
        }
        format!(
            "The apps of {} the member can open: {}. Each tool is named <app>_<tool> and acts as the member, with their rights in that app.",
            self.org.org_name(),
            if apps.is_empty() {
                "none".to_owned()
            } else {
                apps.join(", ")
            }
        )
    }

    /// One MCP request to an app, for the member; its JSON-RPC answer.
    async fn ask_app(
        &self,
        app: &str,
        caller: &Caller,
        method: &str,
        params: Value,
        name: Option<&str>,
        request_id: &str,
    ) -> Result<Value, String> {
        let target = self.apps.get(app).ok_or("no such app")?;
        let mut params = if params.is_object() {
            params
        } else {
            json!({})
        };
        if let Some(map) = params.as_object_mut() {
            map.insert(
                "_meta".to_owned(),
                json!({
                    "io.modelcontextprotocol/protocolVersion": APP_PROTOCOL,
                    "io.modelcontextprotocol/clientInfo": { "name": "stackforge-mcp-address", "version": env!("CARGO_PKG_VERSION") },
                    "io.modelcontextprotocol/clientCapabilities": {},
                }),
            );
        }
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut builder = Request::post(MCP_PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", APP_PROTOCOL)
            .header("mcp-method", method);
        if let Some(name) = name {
            builder = builder.header("mcp-name", name);
        }
        let request = builder
            .body(Body::from(body.to_string()))
            .map_err(|e| e.to_string())?;
        let header = self
            .org
            .actor_header(&caller.person, app, &caller.assurance);
        let response = sf_front::forward(
            &target.front,
            request,
            Actor::User(caller.person.clone()),
            Some(header),
            Some(request_id),
        )
        .await;
        let status = response.status();
        let bytes = read_body(response.into_body(), APP_BODY_BYTES)
            .await
            .ok_or("the app's answer is too large")?;
        if status == StatusCode::NOT_FOUND {
            return Err("the app offers no MCP".to_owned());
        }
        serde_json::from_slice::<Value>(&bytes)
            .map_err(|_| format!("the app answered {status} without JSON"))
    }

    /// The tools of every app the member may open, by app: each app keeps only those their
    /// levels allow, as its API does.
    async fn app_lists(&self, caller: &Caller) -> Vec<(String, Vec<Value>)> {
        let apps = self.reachable(&caller.person);
        let mut asks = tokio::task::JoinSet::new();
        for (order, app) in apps.into_iter().enumerate() {
            let me = self.clone();
            let caller = caller.clone();
            asks.spawn(async move {
                let id = sf_front::request_id();
                let answer = me
                    .ask_app(&app, &caller, "tools/list", json!({}), None, &id)
                    .await;
                (order, app, answer)
            });
        }
        let mut lists = Vec::new();
        while let Some(done) = asks.join_next().await {
            if let Ok(done) = done {
                lists.push(done);
            }
        }
        lists.sort_by_key(|(order, _, _)| *order);
        lists
            .into_iter()
            .filter_map(|(_, app, answer)| {
                let listed = answer
                    .ok()?
                    .pointer("/result/tools")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                Some((app, listed))
            })
            .collect()
    }

    /// What `tools/list` answers: the two tools of code mode, or every app's tools.
    async fn list(&self, caller: &Caller) -> Vec<Value> {
        let Some(code_mode) = &self.code_mode else {
            return self.tools(caller).await;
        };
        match code_mode.tools().await {
            Ok(Value::Array(mut tools)) => {
                if !self.app_views(&caller.person).is_empty()
                    && let Ok(Value::Object(views)) = code_mode.views().await
                    && let Some(Value::Array(extra)) = views.get("tools")
                {
                    tools.extend(extra.iter().cloned());
                }
                tools
            }
            // Without the runner, the address still serves: one tool per operation.
            _ => self.tools(caller).await,
        }
    }

    /// The sealed views of the apps a member may open, by app label: what each app's build wrote
    /// in `assets/_sf/views/index.json`, keeping the views the member's levels reach.
    fn app_views(&self, person: &str) -> Vec<(String, Vec<Value>)> {
        let mut found = Vec::new();
        for app in self.reachable(person) {
            let Some(dir) = self.apps.get(&app).and_then(|a| a.front.assets.clone()) else {
                continue;
            };
            let Ok(text) = std::fs::read_to_string(dir.join(VIEWS_DIR).join("index.json")) else {
                continue;
            };
            let Ok(index) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            if index.get("format").and_then(Value::as_str) != Some("stackforge.views/1") {
                continue;
            }
            let levels = self.org.levels_of(person, &app);
            let views: Vec<Value> = index
                .get("views")
                .and_then(Value::as_array)
                .map(|all| {
                    all.iter()
                        .filter(|v| {
                            v.get("name").and_then(Value::as_str).is_some_and(safe_name)
                                && matches!(
                                    v.get("kind").and_then(Value::as_str),
                                    Some("card" | "panel")
                                )
                                && v.get("access")
                                    .and_then(Value::as_str)
                                    .is_some_and(|a| levels.iter().any(|l| l == a))
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            if !views.is_empty() {
                found.push((app, views));
            }
        }
        found
    }

    async fn resources_list(&self, id: &Value) -> Value {
        let Some(views) = self.loaders().await else {
            return rpc_result(id, json!({ "resources": [] }));
        };
        let mime = text_at(&views, "/mime").to_owned();
        rpc_result(
            id,
            json!({ "resources": [
                { "uri": value_at(&views, "/card/uri"), "name": "Forgeron card", "mimeType": mime },
                { "uri": value_at(&views, "/panel/uri"), "name": "Forgeron panel", "mimeType": mime },
            ] }),
        )
    }

    async fn resources_read(&self, id: &Value, params: &Value) -> Value {
        let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
        let Some(views) = self.loaders().await else {
            return rpc_error(id, -32002, &format!("Unknown resource: {uri}"));
        };
        for kind in ["card", "panel"] {
            if text_at(&views, &format!("/{kind}/uri")) == uri {
                let ui = if kind == "panel" {
                    json!({ "csp": {}, "preferredDisplayMode": "fullscreen" })
                } else {
                    json!({ "csp": {} })
                };
                return rpc_result(
                    id,
                    json!({ "contents": [{
                        "uri": uri,
                        "mimeType": value_at(&views, "/mime"),
                        "text": value_at(&views, &format!("/{kind}/html")),
                        "_meta": { "ui": ui },
                    }] }),
                );
            }
        }
        rpc_error(id, -32002, &format!("Unknown resource: {uri}"))
    }

    /// The runner's description of the views: their tools and the two loaders.
    async fn loaders(&self) -> Option<Value> {
        match self.code_mode.as_ref()?.views().await {
            Ok(views) if views.is_object() => Some(views),
            _ => None,
        }
    }

    /// `forgeron_show`, `forgeron_open`, `forgeron_view_source` and `forgeron_call`.
    async fn view_tool(&self, id: &Value, params: &Value, caller: &Caller) -> Value {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("");
        let args = params.get("arguments").cloned().unwrap_or(Value::Null);
        let text = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned()
        };
        let fail = |message: String| {
            rpc_result(
                id,
                json!({ "content": [{ "type": "text", "text": message }], "isError": true }),
            )
        };
        let app = text("app");
        if name == VIEW_CALL {
            let operation = text("operation");
            let valid = !operation.is_empty()
                && operation.split('.').count() >= 2
                && operation.split('.').count() <= 3
                && operation
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
            if !valid || !self.reachable(&caller.person).contains(&app) {
                return fail("UNKNOWN_TOOL: not an operation of an app you may open.".to_owned());
            }
            let input = args.get("input").cloned().unwrap_or_else(|| json!({}));
            let result = self
                .bridged(&app, &operation.replace('.', "_"), input, caller)
                .await;
            return rpc_result(id, result);
        }
        let view_name = text("view");
        let found = self
            .app_views(&caller.person)
            .into_iter()
            .find(|(label, _)| *label == app)
            .and_then(|(_, listed)| {
                listed
                    .into_iter()
                    .find(|v| text_at(v, "/name") == view_name)
            });
        let Some(view) = found else {
            return fail(format!(
                "UNKNOWN_VIEW: No view {view_name} in {app} for you."
            ));
        };
        let kind = text_at(&view, "/kind");
        match name {
            SHOW | OPEN => {
                let wanted = if name == SHOW { "card" } else { "panel" };
                if kind != wanted {
                    let use_instead = if kind == "card" { SHOW } else { OPEN };
                    return fail(format!("{view_name} is a {kind}: use {use_instead}."));
                }
                let params = match args.get("params") {
                    Some(p) if p.is_object() => p.clone(),
                    _ => json!({}),
                };
                let verb = if name == SHOW { "Showing" } else { "Opened" };
                rpc_result(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": format!(
                            "{verb} {} ({app}). The person sees it now.",
                            text_at(&view, "/title")
                        ) }],
                        "structuredContent": { "app": app, "view": view_name, "params": params },
                    }),
                )
            }
            _ => {
                let Some(dir) = self.apps.get(&app).and_then(|a| a.front.assets.clone()) else {
                    return fail("UNKNOWN_VIEW: the file is missing.".to_owned());
                };
                match std::fs::read_to_string(dir.join(VIEWS_DIR).join(format!("{view_name}.html")))
                {
                    Ok(html) => rpc_result(
                        id,
                        json!({
                            "content": [{ "type": "text", "text": "Loaded." }],
                            "structuredContent": { "html": html },
                        }),
                    ),
                    Err(_) => fail("UNKNOWN_VIEW: the file is missing.".to_owned()),
                }
            }
        }
    }

    async fn tools(&self, caller: &Caller) -> Vec<Value> {
        let mut tools = Vec::new();
        for (app, listed) in self.app_lists(caller).await {
            for mut tool in listed {
                let Some(name) = tool.get("name").and_then(Value::as_str) else {
                    continue;
                };
                let full = format!("{app}_{name}");
                if full.len() > MAX_TOOL_NAME {
                    continue;
                }
                let description = tool
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let described = format!("[{app}] {description}");
                if let Some(map) = tool.as_object_mut() {
                    map.insert("name".to_owned(), Value::String(full));
                    map.insert(
                        "description".to_owned(),
                        Value::String(described.trim_end().to_owned()),
                    );
                }
                tools.push(tool);
            }
        }
        tools
    }

    /// A `search` or `execute` script, for the member: the runner gets the tool lists of their
    /// apps, and each call of the script comes back through [`Self::call`], so it is checked
    /// and written to the app's audit log like any tool call.
    async fn run_script(
        &self,
        code_mode: &CodeMode,
        id: &Value,
        params: &Value,
        caller: &Caller,
    ) -> Value {
        let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
        let code = params
            .pointer("/arguments/code")
            .cloned()
            .unwrap_or(Value::Null);
        let apps: Vec<Value> = self
            .app_lists(caller)
            .await
            .into_iter()
            .map(|(app, tools)| json!({ "app": app, "name": app, "tools": tools }))
            .collect();
        let me = self.clone();
        let who = caller.clone();
        let bridge: Bridge = Arc::new(move |app: String, tool: String, arguments: Value| {
            let me = me.clone();
            let who = who.clone();
            Box::pin(async move { me.bridged(&app, &tool, arguments, &who).await })
        });
        match code_mode.run(tool, &code, Value::Array(apps), bridge).await {
            Ok(result) => rpc_result(id, result),
            Err(why) => rpc_result(
                id,
                json!({ "content": [{ "type": "text", "text": format!("The script could not run: {why}") }], "isError": true }),
            ),
        }
    }

    /// One call of a script: the tool result of the app, or the refusal as a tool error with a
    /// code the script can test.
    async fn bridged(&self, app: &str, tool: &str, arguments: Value, caller: &Caller) -> Value {
        let params = json!({ "name": format!("{app}_{tool}"), "arguments": arguments });
        let answer = self.call(&json!(0), &params, caller).await;
        if let Some(result) = answer.get("result") {
            return result.clone();
        }
        let code = match answer.pointer("/error/code").and_then(Value::as_i64) {
            Some(-32602) => "UNKNOWN_TOOL",
            Some(-32603) => "UNAVAILABLE",
            _ => "ERROR",
        };
        let message = answer
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("The call failed.");
        json!({
            "content": [{ "type": "text", "text": format!("{code}: {message}") }],
            "structuredContent": { "error": { "code": code, "message": message } },
            "isError": true,
        })
    }

    async fn call(&self, id: &Value, params: &Value, caller: &Caller) -> Value {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("");
        let unknown = || rpc_error(id, -32602, &format!("Unknown tool: {name}"));
        let Some((app, tool)) = name.split_once('_') else {
            return unknown();
        };
        if tool.is_empty() || self.apps.get(app).is_none() {
            return unknown();
        }
        let request_id = sf_front::request_id();
        if !self.reachable(&caller.person).iter().any(|a| a == app) {
            self.audit(app, tool, caller, &Outcome::NoAccess, &request_id);
            return unknown();
        }
        let forwarded = match params.get("arguments") {
            Some(arguments) => json!({ "name": tool, "arguments": arguments }),
            None => json!({ "name": tool }),
        };
        let answer = self
            .ask_app(
                app,
                caller,
                "tools/call",
                forwarded,
                Some(tool),
                &request_id,
            )
            .await;
        let (outcome, reply) = match answer {
            Ok(mut answer) => {
                if let Some(map) = answer.as_object_mut() {
                    map.insert("id".to_owned(), id.clone());
                }
                let outcome = if answer.get("error").is_some() {
                    Outcome::Refused
                } else if answer.pointer("/result/isError") == Some(&Value::Bool(true)) {
                    Outcome::ToolError
                } else {
                    Outcome::Ok
                };
                (outcome, answer)
            }
            Err(why) => (
                Outcome::Failed,
                rpc_error(
                    id,
                    -32603,
                    &format!("The app {app} could not answer: {why}"),
                ),
            ),
        };
        self.audit(app, tool, caller, &outcome, &request_id);
        reply
    }

    /// Writes the call to the audit log of the app it reached.
    fn audit(&self, app: &str, tool: &str, caller: &Caller, outcome: &Outcome, request_id: &str) {
        let Some(host) = self.apps.get(app).and_then(|a| (a.host)()) else {
            return;
        };
        let (decision, reason) = match outcome {
            Outcome::Ok => ("allow", None),
            Outcome::ToolError => ("allow", Some("tool_error")),
            Outcome::Refused => ("deny", Some("refused")),
            Outcome::NoAccess => ("deny", Some("no_access")),
            Outcome::Failed => ("allow", Some("app_unavailable")),
        };
        let actor = Actor::User(caller.person.clone());
        let _written = host.note(&Note {
            op: "mcp.call",
            resource: Some(tool),
            decision,
            reason,
            actor: &actor,
            request_id: Some(request_id),
            permission: Some("mcp.expose"),
        });
    }
}

/// Who calls through the address.
#[derive(Clone)]
struct Caller {
    person: String,
    assurance: Value,
}

// HTTP helpers.

/// The text at a JSON pointer, or empty.
fn text_at<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value.pointer(pointer).and_then(Value::as_str).unwrap_or("")
}

/// The value at a JSON pointer, or null.
fn value_at(value: &Value, pointer: &str) -> Value {
    value.pointer(pointer).cloned().unwrap_or(Value::Null)
}

/// A view's name as the manifest keeps it: lowercase letters, digits and dashes, so that it
/// names a file under `_sf/views/` and nothing else.
fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn json_response(status: StatusCode, body: &Value) -> Response<Body> {
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body.to_string(),
    )
        .into_response()
}

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response<Body> {
    let body = if description.is_empty() {
        json!({ "error": error })
    } else {
        json!({ "error": error, "error_description": description })
    };
    json_response(status, &body)
}

/// Lets a client in a browser page call the address: bearer tokens, never cookies, cross it.
fn cors(mut response: Response<Body>) -> Response<Body> {
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(
            "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, last-event-id",
        ),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("www-authenticate, mcp-protocol-version"),
    );
    response
}

/// A body of at most `limit` bytes.
async fn read_body(body: Body, limit: usize) -> Option<bytes::Bytes> {
    let limited = http_body_util::Limited::new(body, limit);
    Some(limited.collect().await.ok()?.to_bytes())
}

/// Percent-encodes a value for a query, every byte outside the unreserved set.
fn query_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// Client metadata documents.

/// Reads a client metadata document over HTTPS: a public address only, no redirect, at most
/// 64 KiB, in 5 seconds.
fn read_document(url: &str) -> Result<Value, String> {
    use sf_host::Outside as _;
    let parsed = sf_members::address(url).ok_or("not an address")?;
    if parsed.scheme != "https" || parsed.rest.is_empty() || parsed.rest == "/" {
        return Err("not an https address with a path".to_owned());
    }
    let host = parsed.host.trim_start_matches('[').trim_end_matches(']');
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(private) {
        return Err(format!("{host} is not a public address"));
    }
    let reply = Network::within(Duration::from_secs(5), 64 * 1024)
        .call(&sf_host::OutsideRequest {
            url: url.to_owned(),
            method: "GET".to_owned(),
            headers: vec![("accept".to_owned(), "application/json".to_owned())],
            body: None,
        })
        .map_err(|e| e.message)?;
    if reply.status != 200 {
        return Err(format!("status {}", reply.status));
    }
    serde_json::from_slice(&reply.body).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_are_read_from_public_https_addresses_only() {
        assert!(read_document("http://example.com/client.json").is_err());
        assert!(read_document("https://example.com").is_err());
        assert!(read_document("https://127.0.0.1/client.json").is_err());
        assert!(read_document("https://localhost/client.json").is_err());
    }

    #[test]
    fn query_values_are_encoded() {
        assert_eq!(query_encode("a b&c=d/é"), "a%20b%26c%3Dd%2F%C3%A9");
    }
}
