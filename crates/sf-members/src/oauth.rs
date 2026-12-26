//! The Organization as an OAuth 2.1 authorization server for its MCP address (P2-16): the
//! clients that asked (Claude, an editor), the codes of the consent screen, and the grants a
//! member gave them, each with its access and refresh tokens. The rules are those of the MCP
//! authorization specification (revision 2026-07-28): public clients only, PKCE S256, the
//! `resource` the token is for (RFC 8707), refresh tokens rotated and burnt on reuse.
//!
//! A grant ("an MCP connection") acts for its person with their levels at each call: it carries
//! no permission of its own, so a member's rights change in their connections at once. A
//! disabled person's tokens stop working; revoking a grant ends all its tokens.

use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use sf_core::access::{Assurance, Method};
use sha2::{Digest, Sha256};

use crate::store::{MemberError, Members};
use crate::token::{fingerprint, new_id, new_token};

/// How long an authorization code waits for its token request: one minute.
pub const OAUTH_CODE_TTL: i64 = 60;
/// How long an access token works: one hour.
pub const ACCESS_TOKEN_TTL: i64 = 60 * 60;
/// How long a refresh token waits to be used: 30 days, renewed at each use.
pub const REFRESH_TOKEN_TTL: i64 = 30 * 24 * 60 * 60;
/// A client registered without a document (RFC 7591) and never used is forgotten after a day.
const UNUSED_CLIENT_TTL: i64 = 24 * 60 * 60;
/// The most redirect addresses one client declares.
pub const MAX_REDIRECT_URIS: usize = 10;

/// Why an OAuth request is refused, as the error codes of RFC 6749 and RFC 6750 say it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OAuthRefusal {
    /// A code or refresh token unknown, used, expired, or for another client or address.
    InvalidGrant,
    /// The client is unknown.
    InvalidClient,
    /// The token was asked for another resource (RFC 8707).
    InvalidTarget,
    /// An access token unknown, expired or revoked, or its person disabled.
    InvalidToken,
    /// Client metadata that cannot be registered (RFC 7591).
    InvalidClientMetadata,
    InvalidRedirectUri,
}

impl OAuthRefusal {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidGrant => "invalid_grant",
            Self::InvalidClient => "invalid_client",
            Self::InvalidTarget => "invalid_target",
            Self::InvalidToken => "invalid_token",
            Self::InvalidClientMetadata => "invalid_client_metadata",
            Self::InvalidRedirectUri => "invalid_redirect_uri",
        }
    }
}

/// How a client is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClientKind {
    /// Its id is the HTTPS address of its metadata document, read by the server (CIMD).
    Document,
    /// It registered itself (RFC 7591, kept for the clients that have nothing else).
    Registered,
}

impl ClientKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Registered => "registered",
        }
    }
}

/// A client of the MCP address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OAuthClient {
    pub id: String,
    pub name: String,
    pub redirect_uris: Vec<String>,
    pub kind: ClientKind,
    /// When its document was last read (registered clients: when they registered).
    pub fetched: i64,
}

/// What the consent screen agreed to: the code is made of it.
#[derive(Debug, Clone)]
pub struct Consent<'a> {
    pub client: &'a str,
    pub person: &'a str,
    pub redirect_uri: &'a str,
    /// The PKCE S256 challenge.
    pub challenge: &'a str,
    /// The canonical address of the MCP server the token is for.
    pub resource: &'a str,
    pub scope: &'a str,
    /// How the person proved who they are in the session that agreed.
    pub assurance: Assurance,
}

/// Tokens for a client, shown once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tokens {
    pub access_token: String,
    /// None for what the company approved: it approves again.
    pub refresh_token: Option<String>,
    pub expires_in: i64,
    pub scope: String,
}

/// Who an access token acts for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bearer {
    pub grant: String,
    pub client: String,
    pub person: String,
    pub scope: String,
    pub assurance: Assurance,
}

/// A member's MCP connection, for their account page and the administration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpConnection {
    pub id: String,
    pub person: String,
    pub client: String,
    pub client_name: String,
    pub created: i64,
    pub used: i64,
}

/// Whether `verifier` answers the S256 `challenge` (RFC 7636): 43 to 128 characters of the
/// unreserved set, whose sha256 in base64url is the challenge.
#[must_use]
pub fn pkce_matches(challenge: &str, verifier: &str) -> bool {
    use base64::Engine as _;
    let valid = (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'));
    valid
        && base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(Sha256::digest(verifier.as_bytes()))
            == challenge
}

/// The parts of an absolute address the rules look at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Address<'a> {
    pub scheme: String,
    pub host: String,
    pub port: Option<&'a str>,
    /// The path and query, from the first `/` or `?` after the authority.
    pub rest: &'a str,
}

/// Splits `scheme://host[:port]rest`; `None` for anything else, or with a fragment or
/// credentials.
#[must_use]
pub fn address(uri: &str) -> Option<Address<'_>> {
    if uri.contains('#') || uri.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (scheme, rest) = uri.split_once("://")?;
    let valid_scheme = scheme
        .bytes()
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic())
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
    if !valid_scheme {
        return None;
    }
    let end = rest.find(['/', '?']).unwrap_or(rest.len());
    let (authority, rest) = rest.split_at(end);
    if authority.contains('@') {
        return None;
    }
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let (host, after) = inner.split_once(']')?;
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':')?),
        };
        (format!("[{host}]"), port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        }
    };
    if port.is_some_and(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    // The characters of a name or of an address, and no other.
    let valid_host = match host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        Some(ip) => {
            !ip.is_empty()
                && ip
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() || matches!(b, b':' | b'.'))
        }
        None => host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')),
    };
    if !valid_host {
        return None;
    }
    Some(Address {
        scheme: scheme.to_ascii_lowercase(),
        host: host.to_ascii_lowercase(),
        port,
        rest,
    })
}

fn loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

/// Whether a client may declare `uri` as where its codes go: `https`, `http` on this machine
/// only (a desktop app's listener), or an app's own scheme (`cursor://`); never a fragment,
/// nor a scheme a browser runs (`javascript:`, `data:`).
#[must_use]
pub fn redirect_uri_allowed(uri: &str) -> bool {
    if uri.len() > 2000 {
        return false;
    }
    let Some(a) = address(uri) else {
        return false;
    };
    match a.scheme.as_str() {
        "https" => !a.host.is_empty(),
        "http" => loopback(&a.host),
        "javascript" | "data" | "file" | "vbscript" | "blob" | "about" => false,
        _ => true,
    }
}

/// Whether `given` is one of the client's addresses: the same string, except the port of an
/// `http` address on this machine, which an app picks when it listens (RFC 8252 §7.3).
#[must_use]
pub fn redirect_matches(registered: &[String], given: &str) -> bool {
    if registered.iter().any(|r| r == given) {
        return true;
    }
    let Some(g) = address(given) else {
        return false;
    };
    g.scheme == "http"
        && loopback(&g.host)
        && registered
            .iter()
            .filter_map(|r| address(r))
            .any(|r| r.scheme == "http" && r.host == g.host && r.rest == g.rest)
}

/// Reads a client's metadata document (CIMD): its `client_id` must be the address it was read
/// from, with a name and redirect addresses this server allows.
///
/// # Errors
/// `InvalidClientMetadata` or `InvalidRedirectUri`, with what is wrong.
pub fn client_from_document(
    url: &str,
    document: &Value,
    now: i64,
) -> Result<OAuthClient, (OAuthRefusal, String)> {
    let bad = |text: &str| (OAuthRefusal::InvalidClientMetadata, text.to_owned());
    if document.get("client_id").and_then(Value::as_str) != Some(url) {
        return Err(bad("client_id is not the address of the document"));
    }
    let auth = document
        .get("token_endpoint_auth_method")
        .and_then(Value::as_str)
        .unwrap_or("none");
    if auth != "none" {
        return Err(bad("only public clients (token_endpoint_auth_method none)"));
    }
    let uris = redirect_uris(document)?;
    let name = client_name(document, url);
    Ok(OAuthClient {
        id: url.to_owned(),
        name,
        redirect_uris: uris,
        kind: ClientKind::Document,
        fetched: now,
    })
}

fn redirect_uris(document: &Value) -> Result<Vec<String>, (OAuthRefusal, String)> {
    let uris: Vec<String> = document
        .get("redirect_uris")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if uris.is_empty() || uris.len() > MAX_REDIRECT_URIS {
        return Err((
            OAuthRefusal::InvalidRedirectUri,
            format!("between 1 and {MAX_REDIRECT_URIS} redirect_uris"),
        ));
    }
    if let Some(refused) = uris.iter().find(|u| !redirect_uri_allowed(u)) {
        return Err((
            OAuthRefusal::InvalidRedirectUri,
            format!("{refused} is not allowed: https, http on localhost, or an app's own scheme"),
        ));
    }
    Ok(uris)
}

/// The name the consent screen shows: the client's, at most 100 characters, else its address.
fn client_name(document: &Value, fallback: &str) -> String {
    let name: String = document
        .get("client_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect();
    let name = name.trim();
    if name.is_empty() {
        fallback.to_owned()
    } else {
        name.to_owned()
    }
}

/// A refresh token and its grant, as read.
type RefreshRow = (String, i64, i64, String, String, String, String, i64);
/// An access token and its grant, as read.
type AccessRow = (
    String,
    i64,
    String,
    String,
    String,
    String,
    String,
    i64,
    i64,
    i64,
);

impl Members {
    /// Registers a client from its metadata (RFC 7591): it gets an `mcl_` id. Registered
    /// clients never used are forgotten after a day, so that registering costs nothing.
    ///
    /// # Errors
    /// `OAuth(InvalidClientMetadata | InvalidRedirectUri)`, with the store's failures.
    pub fn register_client(
        &self,
        metadata: &Value,
        now: i64,
    ) -> Result<Result<OAuthClient, (OAuthRefusal, String)>, MemberError> {
        let auth = metadata
            .get("token_endpoint_auth_method")
            .and_then(Value::as_str)
            .unwrap_or("none");
        if auth != "none" {
            return Ok(Err((
                OAuthRefusal::InvalidClientMetadata,
                "only public clients (token_endpoint_auth_method none)".to_owned(),
            )));
        }
        let uris = match redirect_uris(metadata) {
            Ok(uris) => uris,
            Err(refusal) => return Ok(Err(refusal)),
        };
        self.conn.execute(
            "DELETE FROM oauth_client WHERE kind = 'registered' AND created < ?1 AND id NOT IN (SELECT client FROM oauth_grant) AND id NOT IN (SELECT client FROM oauth_code)",
            params![now.saturating_sub(UNUSED_CLIENT_TTL)],
        )?;
        let id = new_id("mcl_", now)?;
        let client = OAuthClient {
            name: client_name(metadata, "Unnamed client"),
            id,
            redirect_uris: uris,
            kind: ClientKind::Registered,
            fetched: now,
        };
        self.put_client(&client, now)?;
        Ok(Ok(client))
    }

    /// Keeps a client read from its document, until it is read again.
    ///
    /// # Errors
    /// When the store fails.
    pub fn remember_client(&self, client: &OAuthClient, now: i64) -> Result<(), MemberError> {
        self.put_client(client, now)
    }

    fn put_client(&self, client: &OAuthClient, now: i64) -> Result<(), MemberError> {
        let uris = Value::from(client.redirect_uris.clone()).to_string();
        self.conn.execute(
            "INSERT INTO oauth_client (id, name, redirect_uris, kind, created, fetched) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (id) DO UPDATE SET name = ?2, redirect_uris = ?3, fetched = ?6",
            params![client.id, client.name, uris, client.kind.as_str(), now, client.fetched],
        )?;
        Ok(())
    }

    /// A client the server knows.
    ///
    /// # Errors
    /// When the store fails.
    pub fn client(&self, id: &str) -> Result<Option<OAuthClient>, MemberError> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, name, redirect_uris, kind, fetched FROM oauth_client WHERE id = ?1",
                params![id],
                |row| {
                    let uris: String = row.get(2)?;
                    let kind: String = row.get(3)?;
                    Ok(OAuthClient {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        redirect_uris: serde_json::from_str(&uris).unwrap_or_default(),
                        kind: if kind == "document" {
                            ClientKind::Document
                        } else {
                            ClientKind::Registered
                        },
                        fetched: row.get(4)?,
                    })
                },
            )
            .optional()?)
    }

    /// The code the consent screen sends back to the client, valid one minute, once.
    ///
    /// # Errors
    /// `UnknownPerson` for a disabled person; the store's failures.
    pub fn authorization_code(
        &self,
        consent: &Consent<'_>,
        now: i64,
    ) -> Result<String, MemberError> {
        if self.person(consent.person)?.is_none_or(|p| p.disabled) {
            return Err(MemberError::UnknownPerson(consent.person.to_owned()));
        }
        let code = new_token()?;
        self.conn.execute(
            "INSERT INTO oauth_code (code_sha256, client, person, redirect_uri, challenge, resource, scope, method, authenticated_at, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                fingerprint(&code),
                consent.client,
                consent.person,
                consent.redirect_uri,
                consent.challenge,
                consent.resource,
                consent.scope,
                consent.assurance.method.as_str(),
                consent.assurance.at,
                now.saturating_add(OAUTH_CODE_TTL)
            ],
        )?;
        Ok(code)
    }

    /// The token request of the authorization code grant: a new grant, with its first tokens.
    /// A code presented twice revokes the grant it made (OAuth 2.1 §4.1.3).
    ///
    /// # Errors
    /// `OAuth(InvalidGrant | InvalidTarget)`; the store's failures.
    pub fn redeem_code(
        &self,
        code: &str,
        client: &str,
        redirect_uri: &str,
        verifier: &str,
        resource: Option<&str>,
        now: i64,
    ) -> Result<Tokens, MemberError> {
        let key = fingerprint(code);
        type Row = (
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            i64,
            i64,
            i64,
        );
        let row: Option<Row> = self
            .conn
            .query_row(
                "SELECT client, person, redirect_uri, challenge, resource, scope, method, authenticated_at, expires, used FROM oauth_code WHERE code_sha256 = ?1",
                params![key],
                |r| {
                    Ok((
                        r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?,
                        r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?,
                    ))
                },
            )
            .optional()?;
        let refused = || MemberError::OAuth(OAuthRefusal::InvalidGrant);
        let (
            for_client,
            person,
            for_uri,
            challenge,
            for_resource,
            scope,
            method,
            at,
            expires,
            used,
        ) = row.ok_or_else(refused)?;
        if used != 0 {
            let made: Option<String> = self.conn.query_row(
                "SELECT grant_id FROM oauth_code WHERE code_sha256 = ?1",
                params![key],
                |r| r.get(0),
            )?;
            if let Some(grant) = made {
                self.revoke_mcp_connection(&grant)?;
            }
            return Err(refused());
        }
        self.conn.execute(
            "UPDATE oauth_code SET used = 1 WHERE code_sha256 = ?1",
            params![key],
        )?;
        if for_client != client || for_uri != redirect_uri || now >= expires {
            return Err(refused());
        }
        if !pkce_matches(&challenge, verifier) {
            return Err(refused());
        }
        if resource.is_some_and(|r| r != for_resource) {
            return Err(MemberError::OAuth(OAuthRefusal::InvalidTarget));
        }
        if self.person(&person)?.is_none_or(|p| p.disabled) {
            return Err(refused());
        }
        let assurance = Assurance {
            method: Method::parse(&method).unwrap_or(Method::EmailCode),
            at,
        };
        let grant = self.new_grant(client, &person, &for_resource, &scope, assurance, now)?;
        self.conn.execute(
            "UPDATE oauth_code SET grant_id = ?2 WHERE code_sha256 = ?1",
            params![key, grant],
        )?;
        self.conn.execute(
            "DELETE FROM oauth_code WHERE expires < ?1 AND grant_id IS NULL",
            params![now.saturating_sub(OAUTH_CODE_TTL)],
        )?;
        self.tokens(&grant, &scope, now)
    }

    fn new_grant(
        &self,
        client: &str,
        person: &str,
        resource: &str,
        scope: &str,
        assurance: Assurance,
        now: i64,
    ) -> Result<String, MemberError> {
        let grant = new_id("mcg_", now)?;
        self.conn.execute(
            "INSERT INTO oauth_grant (id, client, person, resource, scope, method, authenticated_at, created, used) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![grant, client, person, resource, scope, assurance.method.as_str(), assurance.at, now],
        )?;
        Ok(grant)
    }

    fn new_oauth_token(
        &self,
        grant: &str,
        kind: &str,
        expires: i64,
    ) -> Result<String, MemberError> {
        let token = new_token()?;
        self.conn.execute(
            "INSERT INTO oauth_token (token_sha256, grant_id, kind, expires) VALUES (?1, ?2, ?3, ?4)",
            params![fingerprint(&token), grant, kind, expires],
        )?;
        Ok(token)
    }

    fn tokens(&self, grant: &str, scope: &str, now: i64) -> Result<Tokens, MemberError> {
        self.conn
            .execute("DELETE FROM oauth_token WHERE expires < ?1", params![now])?;
        let access = now.saturating_add(ACCESS_TOKEN_TTL);
        let refresh = now.saturating_add(REFRESH_TOKEN_TTL);
        Ok(Tokens {
            access_token: self.new_oauth_token(grant, "access", access)?,
            refresh_token: Some(self.new_oauth_token(grant, "refresh", refresh)?),
            expires_in: ACCESS_TOKEN_TTL,
            scope: scope.to_owned(),
        })
    }

    /// Takes an approval of the company; `false` when it was taken already.
    ///
    /// # Errors
    /// When the store fails.
    pub fn take_approval(&self, id: &str, until: i64, now: i64) -> Result<bool, MemberError> {
        self.conn.execute(
            "DELETE FROM oauth_approval WHERE expires < ?1",
            params![now],
        )?;
        let taken = self.conn.execute(
            "INSERT OR IGNORE INTO oauth_approval (id_sha256, expires) VALUES (?1, ?2)",
            params![fingerprint(id), until],
        )?;
        Ok(taken == 1)
    }

    /// The token of a member whose company approved `client`: one connection for both, however
    /// many times it approves, and no refresh token.
    ///
    /// # Errors
    /// `UnknownPerson` for a disabled person; the store's failures.
    pub fn approved(
        &self,
        client: &str,
        person: &str,
        resource: &str,
        scope: &str,
        assurance: Assurance,
        now: i64,
    ) -> Result<Tokens, MemberError> {
        if self.person(person)?.is_none_or(|p| p.disabled) {
            return Err(MemberError::UnknownPerson(person.to_owned()));
        }
        let known: Option<String> = self
            .conn
            .query_row(
                "SELECT g.id FROM oauth_grant g JOIN oauth_company_grant c ON c.grant_id = g.id WHERE g.client = ?1 AND g.person = ?2 AND g.resource = ?3 AND g.revoked = 0",
                params![client, person, resource],
                |row| row.get(0),
            )
            .optional()?;
        let grant = if let Some(grant) = known {
            self.conn.execute(
                "UPDATE oauth_grant SET authenticated_at = ?2, used = ?3 WHERE id = ?1",
                params![grant, assurance.at, now],
            )?;
            grant
        } else {
            let grant = self.new_grant(client, person, resource, scope, assurance, now)?;
            self.conn.execute(
                "INSERT INTO oauth_company_grant (grant_id) VALUES (?1)",
                params![grant],
            )?;
            grant
        };
        self.conn
            .execute("DELETE FROM oauth_token WHERE expires < ?1", params![now])?;
        let until = now.saturating_add(ACCESS_TOKEN_TTL);
        Ok(Tokens {
            access_token: self.new_oauth_token(&grant, "access", until)?,
            refresh_token: None,
            expires_in: ACCESS_TOKEN_TTL,
            scope: scope.to_owned(),
        })
    }

    /// Ends every connection the company approved.
    pub(crate) fn end_approved(&self) -> Result<(), MemberError> {
        self.conn.execute_batch(
            "UPDATE oauth_grant SET revoked = 1 WHERE id IN (SELECT grant_id FROM oauth_company_grant);
             DELETE FROM oauth_token WHERE grant_id IN (SELECT grant_id FROM oauth_company_grant);
             DELETE FROM oauth_company_grant;",
        )?;
        Ok(())
    }

    /// The refresh token grant: new tokens, the old refresh token used. A refresh token
    /// presented twice means it was stolen: the whole grant is revoked.
    ///
    /// # Errors
    /// `OAuth(InvalidGrant | InvalidTarget)`; the store's failures.
    pub fn refresh(
        &self,
        refresh_token: &str,
        client: &str,
        resource: Option<&str>,
        now: i64,
    ) -> Result<Tokens, MemberError> {
        let key = fingerprint(refresh_token);
        let row: Option<RefreshRow> = self
            .conn
            .query_row(
                "SELECT t.grant_id, t.expires, t.used, g.client, g.person, g.resource, g.scope, g.revoked FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id WHERE t.token_sha256 = ?1 AND t.kind = 'refresh'",
                params![key],
                |r| {
                    Ok((
                        r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?,
                        r.get(6)?, r.get(7)?,
                    ))
                },
            )
            .optional()?;
        let refused = || MemberError::OAuth(OAuthRefusal::InvalidGrant);
        let (grant, expires, used, for_client, person, for_resource, scope, revoked) =
            row.ok_or_else(refused)?;
        if used != 0 {
            self.revoke_mcp_connection(&grant)?;
            return Err(refused());
        }
        if revoked != 0 || now >= expires || for_client != client {
            return Err(refused());
        }
        if resource.is_some_and(|r| r != for_resource) {
            return Err(MemberError::OAuth(OAuthRefusal::InvalidTarget));
        }
        if self.person(&person)?.is_none_or(|p| p.disabled) {
            return Err(refused());
        }
        self.conn.execute(
            "UPDATE oauth_token SET used = 1 WHERE token_sha256 = ?1",
            params![key],
        )?;
        self.tokens(&grant, &scope, now)
    }

    /// Who an access token acts for, if it is for `resource`, still valid, and its person
    /// active. Marks the grant used (at most once a minute).
    ///
    /// # Errors
    /// `OAuth(InvalidToken)`; the store's failures.
    pub fn bearer(
        &self,
        access_token: &str,
        resource: &str,
        now: i64,
    ) -> Result<Bearer, MemberError> {
        let row: Option<AccessRow> =
            self.conn
                .query_row(
                    "SELECT t.grant_id, t.expires, g.client, g.person, g.resource, g.scope, g.method, g.authenticated_at, g.revoked, g.used FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id WHERE t.token_sha256 = ?1 AND t.kind = 'access'",
                    params![fingerprint(access_token)],
                    |r| {
                        Ok((
                            r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?,
                            r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?,
                        ))
                    },
                )
                .optional()?;
        let refused = || MemberError::OAuth(OAuthRefusal::InvalidToken);
        let (grant, expires, client, person, for_resource, scope, method, at, revoked, used) =
            row.ok_or_else(refused)?;
        if revoked != 0 || now >= expires || for_resource != resource {
            return Err(refused());
        }
        if self.person(&person)?.is_none_or(|p| p.disabled) {
            return Err(refused());
        }
        if now.saturating_sub(used) >= 60 {
            self.conn.execute(
                "UPDATE oauth_grant SET used = ?2 WHERE id = ?1",
                params![grant, now],
            )?;
        }
        Ok(Bearer {
            grant,
            client,
            person,
            scope,
            assurance: Assurance {
                method: Method::parse(&method).unwrap_or(Method::EmailCode),
                at,
            },
        })
    }

    /// Token revocation (RFC 7009): an access or refresh token ends its whole grant. An
    /// unknown token is no error.
    ///
    /// # Errors
    /// When the store fails.
    pub fn revoke_token(&self, token: &str) -> Result<(), MemberError> {
        let grant: Option<String> = self
            .conn
            .query_row(
                "SELECT grant_id FROM oauth_token WHERE token_sha256 = ?1",
                params![fingerprint(token)],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(grant) = grant {
            self.revoke_mcp_connection(&grant)?;
        }
        Ok(())
    }

    /// The MCP connections of a person (or of everyone with `None`), newest first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn mcp_connections(&self, person: Option<&str>) -> Result<Vec<McpConnection>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT g.id, g.person, g.client, COALESCE(c.name, g.client), g.created, g.used FROM oauth_grant g LEFT JOIN oauth_client c ON c.id = g.client WHERE g.revoked = 0 AND (?1 IS NULL OR g.person = ?1) ORDER BY g.created DESC, g.id DESC",
        )?;
        let rows = statement.query_map(params![person], |r| {
            Ok(McpConnection {
                id: r.get(0)?,
                person: r.get(1)?,
                client: r.get(2)?,
                client_name: r.get(3)?,
                created: r.get(4)?,
                used: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Ends an MCP connection: its tokens stop working at once.
    ///
    /// # Errors
    /// When the store fails.
    pub fn revoke_mcp_connection(&self, id: &str) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE oauth_grant SET revoked = 1 WHERE id = ?1",
            params![id],
        )?;
        self.conn
            .execute("DELETE FROM oauth_token WHERE grant_id = ?1", params![id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sf_core::access::SessionPolicy;

    use super::*;

    const T0: i64 = 1_797_500_000;
    const RESOURCE: &str = "https://mcp.acme.test/mcp";
    const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    fn members() -> (Members, String) {
        let m = Members::memory(SessionPolicy::default()).unwrap();
        let ada = m
            .add_person("ada@acme.test", Some("Ada"), false, T0)
            .unwrap();
        (m, ada)
    }

    fn client(m: &Members) -> OAuthClient {
        m.register_client(
            &json!({ "client_name": "Claude", "redirect_uris": ["http://localhost:33418/callback"] }),
            T0,
        )
        .unwrap()
        .unwrap()
    }

    fn consent<'a>(client: &'a str, person: &'a str) -> Consent<'a> {
        Consent {
            client,
            person,
            redirect_uri: "http://localhost:33418/callback",
            challenge: CHALLENGE,
            resource: RESOURCE,
            scope: "mcp",
            assurance: Assurance {
                method: Method::EmailCode,
                at: T0,
            },
        }
    }

    #[test]
    fn pkce_is_the_rfc_7636_example() {
        assert!(pkce_matches(CHALLENGE, VERIFIER));
        assert!(!pkce_matches(
            CHALLENGE,
            "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl"
        ));
        assert!(!pkce_matches(CHALLENGE, "short"));
    }

    #[test]
    fn redirect_addresses_are_https_loopback_or_an_apps_own() {
        assert!(redirect_uri_allowed(
            "https://claude.ai/api/mcp/auth_callback"
        ));
        assert!(redirect_uri_allowed("http://127.0.0.1:5000/cb"));
        assert!(redirect_uri_allowed("http://[::1]/cb"));
        assert!(redirect_uri_allowed(
            "cursor://anysphere.cursor-mcp/oauth/callback"
        ));
        assert!(!redirect_uri_allowed("http://evil.example/cb"));
        assert!(!redirect_uri_allowed("javascript://alert(1)"));
        assert!(!redirect_uri_allowed("https://claude.ai/cb#x"));
        assert!(!redirect_uri_allowed("https://user@claude.ai/cb"));
        assert!(!redirect_uri_allowed("/relative"));
        for odd in [
            "https://a;b/cb",
            "https://*/cb",
            "https://a,b/cb",
            "x://a;b/",
            "http://[a;b]/",
        ] {
            assert!(!redirect_uri_allowed(odd), "{odd}");
        }
        let registered = vec!["http://localhost:1234/callback".to_owned()];
        assert!(redirect_matches(
            &registered,
            "http://localhost:5555/callback"
        ));
        assert!(!redirect_matches(
            &registered,
            "http://localhost:5555/other"
        ));
        assert!(!redirect_matches(
            &["https://a.example/cb".to_owned()],
            "https://a.example:444/cb"
        ));
    }

    #[test]
    fn a_document_names_itself() {
        let url = "https://claude.ai/oauth/mcp-oauth-client-metadata";
        let doc = json!({ "client_id": url, "client_name": "Claude", "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"] });
        let c = client_from_document(url, &doc, T0).unwrap();
        assert_eq!((c.name.as_str(), c.kind), ("Claude", ClientKind::Document));
        assert!(client_from_document("https://other.example/doc", &doc, T0).is_err());
        let secret = json!({ "client_id": url, "redirect_uris": ["https://claude.ai/cb"], "token_endpoint_auth_method": "client_secret_basic" });
        assert!(client_from_document(url, &secret, T0).is_err());
    }

    #[test]
    fn a_code_becomes_a_grant_once_with_its_verifier() {
        let (m, ada) = members();
        let c = client(&m);
        let code = m.authorization_code(&consent(&c.id, &ada), T0).unwrap();
        let redeem = |verifier: &str| {
            m.redeem_code(
                &code,
                &c.id,
                "http://localhost:33418/callback",
                verifier,
                Some(RESOURCE),
                T0 + 5,
            )
        };
        assert!(matches!(
            redeem("wrong-verifier-wrong-verifier-wrong-verifier-x"),
            Err(MemberError::OAuth(OAuthRefusal::InvalidGrant))
        ));
        // A refused attempt burns the code too.
        assert!(redeem(VERIFIER).is_err());

        let code = m.authorization_code(&consent(&c.id, &ada), T0).unwrap();
        let tokens = m
            .redeem_code(
                &code,
                &c.id,
                "http://localhost:33418/callback",
                VERIFIER,
                Some(RESOURCE),
                T0 + 5,
            )
            .unwrap();
        let bearer = m.bearer(&tokens.access_token, RESOURCE, T0 + 10).unwrap();
        assert_eq!(bearer.person, ada);
        assert_eq!(bearer.client, c.id);
        assert!(matches!(
            m.bearer(&tokens.access_token, "https://mcp.other.test/mcp", T0 + 10),
            Err(MemberError::OAuth(OAuthRefusal::InvalidToken))
        ));
        assert!(
            m.bearer(&tokens.access_token, RESOURCE, T0 + 5 + ACCESS_TOKEN_TTL)
                .is_err()
        );
        assert!(
            m.bearer(tokens.refresh_token.as_deref().unwrap(), RESOURCE, T0 + 10)
                .is_err()
        );
        let listed = m.mcp_connections(Some(&ada)).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].client_name, "Claude");

        // The code again: refused, and the grant it made ends.
        assert!(
            m.redeem_code(
                &code,
                &c.id,
                "http://localhost:33418/callback",
                VERIFIER,
                Some(RESOURCE),
                T0 + 6
            )
            .is_err()
        );
        assert!(m.bearer(&tokens.access_token, RESOURCE, T0 + 10).is_err());
    }

    #[test]
    fn refresh_tokens_rotate_and_a_reused_one_ends_the_grant() {
        let (m, ada) = members();
        let c = client(&m);
        let code = m.authorization_code(&consent(&c.id, &ada), T0).unwrap();
        let first = m
            .redeem_code(
                &code,
                &c.id,
                "http://localhost:33418/callback",
                VERIFIER,
                None,
                T0,
            )
            .unwrap();
        let second = m
            .refresh(
                first.refresh_token.as_deref().unwrap(),
                &c.id,
                Some(RESOURCE),
                T0 + 100,
            )
            .unwrap();
        assert!(m.bearer(&second.access_token, RESOURCE, T0 + 101).is_ok());
        assert!(matches!(
            m.refresh(
                second.refresh_token.as_deref().unwrap(),
                "mcl_other",
                None,
                T0 + 102
            ),
            Err(MemberError::OAuth(OAuthRefusal::InvalidGrant))
        ));
        // The first refresh token, stolen and played again: everything stops.
        assert!(
            m.refresh(
                first.refresh_token.as_deref().unwrap(),
                &c.id,
                None,
                T0 + 200
            )
            .is_err()
        );
        assert!(m.bearer(&second.access_token, RESOURCE, T0 + 201).is_err());
        assert!(
            m.refresh(
                second.refresh_token.as_deref().unwrap(),
                &c.id,
                None,
                T0 + 202
            )
            .is_err()
        );
        assert!(m.mcp_connections(Some(&ada)).unwrap().is_empty());
    }

    #[test]
    fn a_disabled_member_or_a_revoked_connection_stops_its_tokens() {
        let (m, ada) = members();
        let c = client(&m);
        let code = m.authorization_code(&consent(&c.id, &ada), T0).unwrap();
        let t = m
            .redeem_code(
                &code,
                &c.id,
                "http://localhost:33418/callback",
                VERIFIER,
                None,
                T0,
            )
            .unwrap();
        m.set_disabled(&ada, true).unwrap();
        assert!(m.bearer(&t.access_token, RESOURCE, T0 + 1).is_err());
        m.set_disabled(&ada, false).unwrap();
        assert!(m.bearer(&t.access_token, RESOURCE, T0 + 1).is_ok());
        m.revoke_token(t.refresh_token.as_deref().unwrap()).unwrap();
        assert!(m.bearer(&t.access_token, RESOURCE, T0 + 2).is_err());
    }

    #[test]
    fn unused_registrations_are_forgotten() {
        let (m, _) = members();
        let old = client(&m);
        assert!(m.client(&old.id).unwrap().is_some());
        let later = m
            .register_client(
                &json!({ "redirect_uris": ["https://x.example/cb"] }),
                T0 + 2 * UNUSED_CLIENT_TTL,
            )
            .unwrap()
            .unwrap();
        assert_eq!(later.name, "Unnamed client");
        assert!(m.client(&old.id).unwrap().is_none());
        assert!(
            m.register_client(&json!({ "redirect_uris": ["http://evil.example/cb"] }), T0)
                .unwrap()
                .is_err()
        );
    }
}
