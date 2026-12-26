//! The accounts an Organization's apps act with (`connectors` of type `google`, `microsoft` or
//! `oauth2`): connected by a person who says yes at the service, kept sealed in the Vault, and
//! renewed here. An app never sees a token.
//!
//! The same rules as `packages/host-core/src/accounts.ts`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult};
use sf_host::oauth::{OAuthClient, OAuthService, Tokens, account_label, read_tokens};
use sf_host::{
    ConnectedAccount, Connection, ConnectionAuth, Outside, connection_key, refused_connection,
};
use sha2::{Digest as _, Sha256};

use crate::manifest::ConnectorDecl;
use crate::outside::{Network, private_hosts};
use crate::vault::{Vault, VaultError};

/// The label the clients of the Organization are kept under: no app can be called this.
const OAUTH_LABEL: &str = "sf:oauth";
/// Where the services send people back, on the sign-in site.
pub(crate) const CONNECTED_PATH: &str = "/_sf/connect/callback";
/// How long a person has to say yes, in milliseconds.
const FLOW_MS: i64 = 10 * 60 * 1000;
/// An access is renewed this long before its end.
const MARGIN_MS: i64 = 60 * 1000;

/// The name an account is kept under, next to its connector.
fn account_key(connector: &str) -> String {
    format!("{}/account", connection_key(connector))
}

/// An account as the Vault keeps it.
#[derive(Clone, Serialize, Deserialize)]
struct Account {
    label: Option<String>,
    access: String,
    refresh: Option<String>,
    expires: Option<i64>,
    /// The client it was connected with, and the scopes asked then.
    client: String,
    scopes: Vec<String>,
    /// Who connected it, and when.
    by: String,
    at: String,
}

impl Account {
    fn ends(&self, at: i64) -> bool {
        self.expires.is_some_and(|expires| expires <= at)
    }

    /// Whether it still serves: same client, and every scope the live version asks.
    fn fits(&self, service: &OAuthService, declared: &ConnectorDecl) -> bool {
        self.client == service.client_id && declared.scopes.iter().all(|s| self.scopes.contains(s))
    }

    fn renewed(&self, tokens: Tokens) -> Self {
        Self {
            access: tokens.access,
            refresh: tokens.refresh.or_else(|| self.refresh.clone()),
            expires: tokens.expires,
            ..self.clone()
        }
    }
}

/// Someone on their way to a service.
struct Flow {
    app: String,
    connector: String,
    /// Who started, and has to be the one who comes back.
    by: String,
    /// Whose account it will be: `None` for the app's.
    person: Option<String>,
    verifier: String,
    redirect: String,
    back: Option<String>,
    until: i64,
}

/// An account: its app, its person (`None`: the app's own) and its connector.
type Slot = (String, Option<String>, String);

/// What is under way, for the life of the server.
pub(crate) struct Running {
    outside: OnceLock<Box<dyn Outside>>,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
    /// Who is on their way, by the state their address carries.
    flows: Mutex<BTreeMap<String, Flow>>,
    /// The renewals. A service may give a token to renew with once: one call at a time.
    renewals: Mutex<BTreeMap<Slot, Weak<Mutex<()>>>>,
}

impl Default for Running {
    fn default() -> Self {
        Self {
            outside: OnceLock::new(),
            now: Box::new(now_ms),
            flows: Mutex::default(),
            renewals: Mutex::default(),
        }
    }
}

impl Running {
    #[cfg(test)]
    pub(crate) fn set_outside(&self, outside: Box<dyn Outside>) {
        let _set = self.outside.set(outside);
    }

    /// The way outside, opened at the first call.
    pub(crate) fn outside(&self) -> &dyn Outside {
        &**self.outside.get_or_init(|| Box::new(Network::new()))
    }
}

fn now_ms() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Where accounts live: the Organization of a server, or a developer's machine.
pub(crate) trait Place: Send + Sync {
    fn running(&self) -> &Running;
    fn vault(&self) -> Result<Arc<Vault>, VaultError>;
    /// The connectors the live version of `app` declares.
    fn declared(&self, app: &str) -> Vec<ConnectorDecl>;
    /// Where the services send people back: what an admin registers there.
    fn callback(&self) -> String;

    /// The Organization's client at a provider.
    fn client(&self, provider: &str) -> Result<Option<OAuthClient>, HostError> {
        read(self.vault(), OAUTH_LABEL, None, provider)
    }

    /// The connection an admin gave for a connector.
    fn connection(&self, app: &str, name: &str) -> Result<Option<Connection>, HostError> {
        read(self.vault(), app, None, &connection_key(name))
    }
}

/// What the Vault keeps under a name; what does not read counts as absent.
fn read<T: serde::de::DeserializeOwned>(
    vault: Result<Arc<Vault>, VaultError>,
    app: &str,
    person: Option<&str>,
    name: &str,
) -> Result<Option<T>, HostError> {
    let kept = vault
        .and_then(|vault| vault.get(app, person, name))
        .map_err(closed)?;
    Ok(kept.and_then(|text| serde_json::from_str(&text).ok()))
}

fn closed(error: VaultError) -> HostError {
    HostError::new(ErrorKind::Internal, error.to_string())
}

fn refused(why: impl Into<String>) -> HostError {
    HostError::new(ErrorKind::PreconditionFailed, why.into())
}

/// Who connected what, once they came back from the service.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Connected {
    /// The address to end at.
    pub back: Option<String>,
}

/// The accounts of a place.
#[derive(Clone, Copy)]
pub(crate) struct Accounts<'a>(pub &'a dyn Place);

impl Accounts<'_> {
    fn now(self) -> i64 {
        (self.0.running().now)()
    }

    fn declared(self, app: &str, name: &str) -> Option<ConnectorDecl> {
        self.0.declared(app).into_iter().find(|d| d.name == name)
    }

    fn service(
        self,
        app: &str,
        declared: &ConnectorDecl,
    ) -> Result<Option<OAuthService>, HostError> {
        if declared.is_provider() {
            let client = self.0.client(&declared.kind)?;
            return Ok(client.and_then(|c| OAuthService::of_provider(&declared.kind, c)));
        }
        let kept = self.0.connection(app, &declared.name)?;
        Ok(kept.and_then(OAuthService::of_connection))
    }

    fn account(
        self,
        app: &str,
        person: Option<&str>,
        name: &str,
    ) -> Result<Option<Account>, HostError> {
        read(self.0.vault(), app, person, &account_key(name))
    }

    /// The account of `person` (`None`: the app's), without a call outside; `None`, none that
    /// fits.
    fn connected(
        self,
        app: &str,
        declared: &ConnectorDecl,
        person: Option<&str>,
    ) -> Result<Option<Account>, HostError> {
        let Some(service) = self.service(app, declared)? else {
            return Ok(None);
        };
        let account = self.account(app, person, &declared.name)?;
        Ok(account.filter(|account| account.fits(&service, declared)))
    }

    /// What a call through a connector uses now, or `None` when it is not connected. `person`:
    /// whose ticket it is. `stale`: the token the service just refused.
    fn connection(
        self,
        app: &str,
        name: &str,
        person: Option<&str>,
        stale: Option<&str>,
    ) -> Result<Option<Connection>, HostError> {
        let Some(declared) = self.declared(app, name) else {
            return Ok(None);
        };
        if declared.is_given_whole() {
            let kept = self.0.connection(app, name)?;
            return Ok(kept.filter(|c| !matches!(c.auth, ConnectionAuth::OAuth2 { .. })));
        }
        if declared.per_person && person.is_none() {
            return Ok(None);
        }
        let slot = person.filter(|_| declared.per_person);
        let Some(service) = self.service(app, &declared)? else {
            return Ok(None);
        };
        let account = self.account(app, slot, name)?;
        let Some(mut account) = account.filter(|a| a.fits(&service, &declared)) else {
            return Ok(None);
        };
        if stale == Some(account.access.as_str())
            || account.ends(self.now().saturating_add(MARGIN_MS))
        {
            let slot = (app.to_owned(), slot.map(str::to_owned), name.to_owned());
            match self.renew(&slot, &service, &account, stale)? {
                Some(renewed) => account = renewed,
                None => return Ok(None),
            }
        }
        Ok(Some(Connection {
            url: service.url,
            auth: ConnectionAuth::Bearer {
                token: account.access,
            },
            account: Some(ConnectedAccount {
                label: account.label,
                hosts: service.hosts,
            }),
        }))
    }

    fn renew(
        self,
        slot: &Slot,
        service: &OAuthService,
        seen: &Account,
        stale: Option<&str>,
    ) -> Result<Option<Account>, HostError> {
        let running = self.0.running();
        let turn = {
            let mut renewals = held(&running.renewals);
            renewals.retain(|_, turn| turn.strong_count() > 0);
            let known = renewals.get(slot).and_then(Weak::upgrade);
            known.unwrap_or_else(|| {
                let turn = Arc::new(Mutex::new(()));
                renewals.insert(slot.clone(), Arc::downgrade(&turn));
                turn
            })
        };
        let _turn = held(&turn);
        let (app, person, name) = (slot.0.as_str(), slot.1.as_deref(), slot.2.as_str());
        // Another renewal may have ended between the reading and here.
        let account = match self.account(app, person, name)? {
            Some(account) if account.access == seen.access => account,
            other => return Ok(other),
        };
        let vault = self.0.vault().map_err(closed)?;
        let forget = || {
            vault
                .delete(app, person, &account_key(name), &account.by)
                .map(|_| None)
                .map_err(closed)
        };
        let now = self.now();
        // Its last minute still serves when the service cannot renew it.
        let serves = stale != Some(account.access.as_str()) && !account.ends(now);
        let Some(refresh) = &account.refresh else {
            return if serves { Ok(Some(account)) } else { forget() };
        };
        let reply = match running.outside().call(&service.renewal_call(refresh)) {
            Ok(reply) => reply,
            Err(_) if serves => return Ok(Some(account)),
            Err(error) => return Err(error),
        };
        // Disconnected or connected again meanwhile: what came back is no longer theirs to keep.
        let still = self.account(app, person, name)?;
        if still.as_ref().and_then(|a| a.refresh.as_ref()) != Some(refresh) {
            return Ok(still);
        }
        match read_tokens(&reply, now) {
            Ok(tokens) => {
                let next = account.renewed(tokens);
                vault
                    .renew(app, person, &account_key(name), &sealed(&next)?, &next.by)
                    .map_err(closed)?;
                Ok(Some(next))
            }
            Err(refusal) if refusal.over => forget(),
            Err(_) if serves => Ok(Some(account)),
            Err(refusal) => Err(HostError::new(
                ErrorKind::Unavailable,
                format!(
                    "The service of `{name}` did not renew the access ({}).",
                    refusal.code
                ),
            )),
        }
    }

    /// What a person sees of the accounts `app` asks them for.
    pub(crate) fn of_person(self, app: &str, person: &str) -> Vec<Value> {
        self.0
            .declared(app)
            .into_iter()
            .filter(|declared| declared.per_person)
            .map(|declared| {
                let account = self.connected(app, &declared, Some(person)).ok().flatten();
                json!({
                    "name": declared.name,
                    "type": declared.kind,
                    "why": declared.why,
                    "connected": account.is_some(),
                    "account": account.and_then(|a| a.label),
                })
            })
            .collect()
    }

    /// Starts connecting the account a person has for `app`: where to send them. `own_only`:
    /// only an account of their own; otherwise the app's too.
    ///
    /// # Errors
    /// Why there is nothing to connect, in words for the person.
    pub(crate) fn start(
        self,
        app: &str,
        name: &str,
        by: &str,
        back: Option<String>,
        own_only: bool,
    ) -> Result<String, String> {
        let declared = self.declared(app, name).filter(|d| !d.is_given_whole());
        let Some(declared) = declared.filter(|d| d.per_person || !own_only) else {
            return Err(format!("This app has no account to connect as `{name}`."));
        };
        let service = self
            .service(app, &declared)
            .map_err(|e| e.message)?
            .ok_or("An admin has to set this service up in Administration first.")?;
        let (state, verifier) = (random()?, random()?);
        let redirect = self.0.callback();
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let url = service
            .authorize_address(&declared.scopes, &redirect, &state, &challenge)
            .ok_or("The address of this service does not read.")?;
        let now = self.now();
        let mut flows = held(&self.0.running().flows);
        flows.retain(|_, flow| flow.until >= now);
        flows.insert(
            state,
            Flow {
                app: app.to_owned(),
                connector: name.to_owned(),
                by: by.to_owned(),
                person: declared.per_person.then(|| by.to_owned()),
                verifier,
                redirect,
                back,
                until: now.saturating_add(FLOW_MS),
            },
        );
        Ok(url)
    }

    /// A person comes back from a service. `by`: who is signed in now. It has to be who started,
    /// or someone could be led to connect their account for another person.
    ///
    /// # Errors
    /// Why nothing was connected, in words for the person.
    pub(crate) fn finish(
        self,
        params: &BTreeMap<String, String>,
        by: Option<&str>,
    ) -> Result<Connected, String> {
        let running = self.0.running();
        let state = params.get("state").map_or("", String::as_str);
        let flow = held(&running.flows).remove(state);
        let now = self.now();
        let flow = flow
            .filter(|flow| flow.until >= now)
            .ok_or("This took too long or was already used. Start again.")?;
        if Some(flow.by.as_str()) != by {
            return Err("Sign in as the person who started, then start again.".into());
        }
        let gone = "This connection is no longer asked for.";
        let declared = self.declared(&flow.app, &flow.connector).ok_or(gone)?;
        let service = self
            .service(&flow.app, &declared)
            .map_err(|e| e.message)?
            .ok_or(gone)?;
        let code = params
            .get("code")
            .ok_or("The service did not give the access. Nothing was connected.")?;
        let reply = running
            .outside()
            .call(&service.code_call(code, &flow.verifier, &flow.redirect))
            .map_err(|_| "The service cannot be reached. Try again in a moment.")?;
        let tokens = read_tokens(&reply, now)
            .map_err(|e| format!("The service refused to give the access ({}).", e.code))?;
        let missing = service.missing_scopes(&declared.scopes, tokens.scopes.as_deref());
        if !missing.is_empty() {
            return Err(format!(
                "The app also needs: {}. Nothing was connected.",
                missing.join(", ")
            ));
        }
        let account = Account {
            label: account_label(tokens.identity.as_deref()),
            access: tokens.access,
            refresh: tokens.refresh,
            expires: tokens.expires,
            client: service.client_id,
            scopes: declared.scopes,
            by: flow.by,
            at: crate::vault::now(),
        };
        let kept = sealed(&account).map_err(|e| e.message)?;
        let (person, key) = (flow.person.as_deref(), account_key(&flow.connector));
        self.0
            .vault()
            .and_then(|vault| vault.set(&flow.app, person, &key, &kept, &account.by))
            .map_err(|e| e.to_string())?;
        Ok(Connected { back: flow.back })
    }

    /// Forgets the account of `person` here. The service still lists the app until the person
    /// removes it.
    pub(crate) fn disconnect(
        self,
        app: &str,
        name: &str,
        person: &str,
    ) -> Result<bool, VaultError> {
        let vault = self.0.vault()?;
        vault.delete(app, Some(person), &account_key(name), person)
    }

    /// The Administration's ops on connectors and clients; the caller checked who asks.
    pub(crate) fn admin(self, op: &str, app: &str, args: &Value, by: &str) -> OpResult {
        let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
        let vault = self.0.vault().map_err(closed)?;
        match op {
            "admin.connectors.list" => {
                let declared = self.0.declared(app);
                let shown: Result<Vec<Value>, HostError> =
                    declared.iter().map(|d| self.shown(app, d)).collect();
                return Ok(json!({ "connectors": shown? }));
            }
            "admin.oauth.list" => return self.clients(&vault),
            "admin.oauth.delete" => {
                let deleted = vault.delete(OAUTH_LABEL, None, text("provider"), by);
                return Ok(json!({ "deleted": deleted.map_err(closed)? }));
            }
            "admin.oauth.set" => {
                let mut client = args.clone();
                let given = client.as_object_mut().and_then(|c| c.remove("provider"));
                let provider = given.as_ref().and_then(Value::as_str).unwrap_or_default();
                let client: OAuthClient = serde_json::from_value(client)
                    .map_err(|_| refused("This client cannot be read."))?;
                if client.tenant.is_some() && provider != "microsoft" {
                    return Err(refused("Only Microsoft has a tenant."));
                }
                let at = vault.set(OAUTH_LABEL, None, provider, &sealed(&client)?, by);
                return Ok(json!({ "updated_at": at.map_err(closed)? }));
            }
            _ => {}
        }
        let name = text("name");
        let declared = self
            .declared(app, name)
            .ok_or_else(|| refused(format!("This app declares no connector `{name}`.")))?;
        let (key, account) = (connection_key(name), account_key(name));
        match op {
            "admin.connectors.delete" => {
                let account = vault.delete(app, None, &account, by).map_err(closed)?;
                let connection = vault.delete(app, None, &key, by).map_err(closed)?;
                Ok(json!({ "deleted": account || connection }))
            }
            "admin.connectors.connect" if declared.per_person => Err(refused(
                "Each person connects their own account from the app.",
            )),
            "admin.connectors.connect" => {
                let url = self.start(app, name, by, None, false).map_err(refused)?;
                Ok(json!({ "url": url }))
            }
            _ => {
                let given = json!({ "url": args.get("url"), "auth": args.get("auth") });
                let given: Connection = serde_json::from_value(given)
                    .map_err(|_| refused("The connection cannot be read."))?;
                if let Some(why) = refusal(&declared, &given) {
                    return Err(refused(why));
                }
                // An account never follows a connector to another service.
                if self.0.connection(app, name)?.as_ref() != Some(&given) {
                    vault.delete(app, None, &account, by).map_err(closed)?;
                }
                let at = vault
                    .set(app, None, &key, &sealed(&given)?, by)
                    .map_err(closed)?;
                Ok(json!({ "updated_at": at }))
            }
        }
    }

    fn clients(self, vault: &Vault) -> OpResult {
        let mut clients = Vec::new();
        for set in vault.list(Some(OAUTH_LABEL)).map_err(closed)? {
            if let Some(client) = self.0.client(&set.name)? {
                clients.push(json!({
                    "provider": set.name,
                    "client_id": client.client_id,
                    "tenant": client.tenant,
                    "updated_at": set.updated_at,
                    "updated_by": set.updated_by,
                }));
            }
        }
        Ok(json!({ "callback_url": self.0.callback(), "clients": clients }))
    }

    /// A connector as an admin sees it: never what proves who calls.
    fn shown(self, app: &str, declared: &ConnectorDecl) -> Result<Value, HostError> {
        let whole = declared.is_given_whole();
        let kept = if declared.is_provider() {
            None
        } else {
            self.0.connection(app, &declared.name)?
        };
        let account = if whole || declared.per_person {
            None
        } else {
            self.connected(app, declared, None)?
        };
        // Of a connector each person connects, an admin sees whether they can.
        let connected = if whole {
            kept.is_some()
        } else if declared.per_person {
            self.service(app, declared)?.is_some()
        } else {
            account.is_some()
        };
        let set = if kept.is_some() {
            let key = connection_key(&declared.name);
            let all = self.0.vault().and_then(|vault| vault.list(Some(app)));
            let mut all = all.map_err(closed)?.into_iter();
            all.find(|s| s.person.is_none() && s.name == key)
        } else {
            None
        };
        let (at, by) = match (&account, &set) {
            (Some(account), _) => (Some(&account.at), Some(&account.by)),
            (None, Some(set)) => (Some(&set.updated_at), Some(&set.updated_by)),
            (None, None) => (None, None),
        };
        Ok(json!({
            "name": declared.name,
            "type": declared.kind,
            "why": declared.why,
            "mode": if declared.per_person { "delegated" } else { "application" },
            "write": declared.write,
            "connected": connected,
            "url": kept.as_ref().map(|c| &c.url),
            "auth": kept.as_ref().map(|c| c.auth.kind()),
            "account": account.as_ref().and_then(|a| a.label.as_ref()),
            "updated_at": at,
            "updated_by": by,
        }))
    }
}

/// Why an admin cannot give this connection to a connector, or `None` when they can.
fn refusal(declared: &ConnectorDecl, given: &Connection) -> Option<String> {
    if declared.is_provider() {
        return Some(format!(
            "Set up {} for the Organization, then connect an account.",
            declared.kind
        ));
    }
    let mut addresses = vec![given.url.as_str()];
    match (&given.auth, declared.is_given_whole()) {
        (ConnectionAuth::OAuth2 { .. }, true) => {
            return Some(
                "This connector takes an address and its key, not an OAuth 2.0 service.".into(),
            );
        }
        (
            ConnectionAuth::OAuth2 {
                authorize_url,
                token_url,
                ..
            },
            false,
        ) => {
            addresses.push(token_url);
            // The address people say yes at may carry a query; it is opened by their browser.
            addresses.extend(authorize_url.split('?').next());
        }
        (_, false) => {
            return Some(
                "This connector takes the addresses of an OAuth 2.0 service, and its client."
                    .into(),
            );
        }
        (auth, true) => {
            if sf_host::is_database(&declared.kind) && auth.kind() != "basic" {
                return Some("A database takes a name and a password.".into());
            }
        }
    }
    let open = private_hosts();
    let private = |host: &str| open.iter().any(|o| o.eq_ignore_ascii_case(host));
    addresses
        .into_iter()
        .find_map(|address| refused_connection(&declared.kind, address, false, private))
}

fn sealed(value: &impl Serialize) -> Result<String, HostError> {
    serde_json::to_string(value).map_err(|e| HostError::new(ErrorKind::Internal, e.to_string()))
}

/// 32 random bytes, as an address carries them.
pub(crate) fn random() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// What a lock guards stays whole even when a thread died holding it.
fn held<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The connectors of one app, as its host reads them.
struct AppConnections<P> {
    place: Arc<P>,
    app: String,
}

/// The connectors of the app `label` at `place`.
pub(crate) fn for_app<P: Place + 'static>(
    place: &Arc<P>,
    label: &str,
) -> Arc<dyn sf_host::Connections> {
    Arc::new(AppConnections {
        place: Arc::clone(place),
        app: label.to_owned(),
    })
}

impl<P: Place> sf_host::Connections for AppConnections<P> {
    fn connection(
        &self,
        name: &str,
        person: Option<&str>,
        stale: Option<&str>,
    ) -> Result<Option<Connection>, HostError> {
        Accounts(&*self.place).connection(&self.app, name, person, stale)
    }
}

/// How `.env.local` names the settings of a connector in development: `CONNECTOR_ERP`.
fn variable(connector: &str) -> String {
    format!("CONNECTOR_{}", connector.to_uppercase().replace('-', "_"))
}

/// The accounts of a developer's machine: the settings come from `.env.local`, the accounts stay
/// in a Vault of the project's development folder.
pub(crate) struct DevPlace {
    running: Running,
    state_dir: std::path::PathBuf,
    callback: String,
    /// The app's id: the only label here.
    app: String,
    /// The settings and the connectors of the version that runs.
    now: std::sync::RwLock<(BTreeMap<String, String>, Vec<ConnectorDecl>)>,
}

impl DevPlace {
    pub(crate) fn new(state_dir: &std::path::Path, app: &str, origin: &str) -> Self {
        Self {
            running: Running::default(),
            state_dir: state_dir.to_path_buf(),
            callback: format!("{origin}{CONNECTED_PATH}"),
            app: app.to_owned(),
            now: std::sync::RwLock::default(),
        }
    }

    pub(crate) fn app(&self) -> &str {
        &self.app
    }

    pub(crate) fn follow(&self, given: &BTreeMap<String, String>, connectors: &[ConnectorDecl]) {
        *self.now.write().unwrap_or_else(PoisonError::into_inner) =
            (given.clone(), connectors.to_vec());
    }

    fn setting(&self, name: &str) -> Option<String> {
        let now = self.now.read().unwrap_or_else(PoisonError::into_inner);
        now.0.get(name).filter(|value| !value.is_empty()).cloned()
    }

    /// The first setting a connector still needs before it leads somewhere.
    pub(crate) fn missing(&self, connector: &ConnectorDecl) -> Option<String> {
        let start = variable(&connector.name);
        let needed = if connector.is_provider() {
            let provider = connector.kind.to_uppercase();
            vec![
                format!("OAUTH_{provider}_CLIENT_ID"),
                format!("OAUTH_{provider}_CLIENT_SECRET"),
            ]
        } else if connector.is_given_whole() {
            vec![format!("{start}_URL")]
        } else {
            [
                "URL",
                "AUTHORIZE_URL",
                "TOKEN_URL",
                "CLIENT_ID",
                "CLIENT_SECRET",
            ]
            .map(|end| format!("{start}_{end}"))
            .to_vec()
        };
        needed.into_iter().find(|name| self.setting(name).is_none())
    }
}

impl Place for DevPlace {
    fn running(&self) -> &Running {
        &self.running
    }

    fn vault(&self) -> Result<Arc<Vault>, VaultError> {
        Vault::shared(&self.state_dir)
    }

    fn declared(&self, _app: &str) -> Vec<ConnectorDecl> {
        let now = self.now.read().unwrap_or_else(PoisonError::into_inner);
        now.1.clone()
    }

    fn callback(&self) -> String {
        self.callback.clone()
    }

    fn client(&self, provider: &str) -> Result<Option<OAuthClient>, HostError> {
        let get = |end: &str| self.setting(&format!("OAUTH_{}_{end}", provider.to_uppercase()));
        Ok(get("CLIENT_ID")
            .zip(get("CLIENT_SECRET"))
            .map(|(client_id, client_secret)| OAuthClient {
                client_id,
                client_secret,
                tenant: get("TENANT"),
            }))
    }

    /// `CONNECTOR_ERP_URL`, and how to prove who calls: `_TOKEN`, `_USERNAME` with `_PASSWORD`,
    /// `_HEADER` (`X-Api-Key: ...`), or the client of an OAuth 2.0 service. The address of a
    /// database may hold its name and password.
    fn connection(&self, _app: &str, name: &str) -> Result<Option<Connection>, HostError> {
        let start = variable(name);
        let get = |end: &str| self.setting(&format!("{start}_{end}"));
        let Some(url) = get("URL") else {
            return Ok(None);
        };
        let database = ["postgres", "mysql"].iter().any(|s| url.starts_with(s));
        let (url, login) = if database {
            sf_host::split_login(&url)
        } else {
            (url, None)
        };
        let header = get("HEADER").and_then(|header| {
            let (name, value) = header.split_once(':')?;
            Some((name.trim().to_owned(), value.trim().to_owned()))
        });
        let auth = if let Some(authorize_url) = get("AUTHORIZE_URL") {
            ConnectionAuth::OAuth2 {
                authorize_url,
                token_url: get("TOKEN_URL").unwrap_or_default(),
                client_id: get("CLIENT_ID").unwrap_or_default(),
                client_secret: get("CLIENT_SECRET").unwrap_or_default(),
                client_auth: match get("CLIENT_AUTH").as_deref() {
                    Some("basic") => sf_host::ClientAuth::Basic,
                    _ => sf_host::ClientAuth::Body,
                },
            }
        } else if let Some(token) = get("TOKEN") {
            ConnectionAuth::Bearer { token }
        } else if let Some(username) = get("USERNAME") {
            ConnectionAuth::Basic {
                username,
                password: get("PASSWORD").unwrap_or_default(),
            }
        } else if let Some((username, password)) = login {
            ConnectionAuth::Basic { username, password }
        } else if let Some((name, value)) = header {
            ConnectionAuth::Header { name, value }
        } else {
            ConnectionAuth::None
        };
        Ok(Some(Connection {
            url,
            auth,
            account: None,
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, Ordering};

    use sf_host::{OutsideReply, OutsideRequest};

    use super::*;
    use crate::sign_in::parse_form;

    const SCOPE: &str = "https://www.googleapis.com/auth/calendar";

    /// A service that gives each token to renew with once, as the strict ones do.
    #[derive(Default)]
    struct Service {
        calls: usize,
        given: usize,
        refresh: String,
        down: bool,
        scope: String,
    }

    struct Fake(Arc<Mutex<Service>>);

    impl Outside for Fake {
        fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
            let form = parse_form(std::str::from_utf8(request.body.as_ref().unwrap()).unwrap());
            std::thread::sleep(std::time::Duration::from_millis(5));
            let mut service = held(&self.0);
            service.calls += 1;
            let renews = form["grant_type"] == "refresh_token";
            let (status, body) = if service.down {
                (503, json!({}))
            } else if renews && form["refresh_token"] != service.refresh {
                (400, json!({ "error": "invalid_grant" }))
            } else {
                service.given += 1;
                service.refresh = format!("r-{}", service.given);
                let body = json!({
                    "access_token": format!("a-{}", service.given),
                    "refresh_token": service.refresh,
                    "expires_in": 3600,
                    "scope": service.scope,
                    "id_token": format!("h.{}.s", URL_SAFE_NO_PAD.encode(r#"{"email":"marie@moreau.fr"}"#)),
                });
                (200, body)
            };
            Ok(OutsideReply {
                status,
                headers: Vec::new(),
                body: body.to_string().into_bytes(),
            })
        }
    }

    struct Moreau {
        running: Running,
        dir: tempfile::TempDir,
        connector: Mutex<ConnectorDecl>,
    }

    impl Place for Moreau {
        fn running(&self) -> &Running {
            &self.running
        }
        fn vault(&self) -> Result<Arc<Vault>, VaultError> {
            Vault::shared(self.dir.path())
        }
        fn declared(&self, app: &str) -> Vec<ConnectorDecl> {
            (app == "crm")
                .then(|| held(&self.connector).clone())
                .into_iter()
                .collect()
        }
        fn callback(&self) -> String {
            "https://sign-in.moreau.fr/_sf/connect/callback".into()
        }
    }

    impl Moreau {
        fn token(&self, person: &str, stale: Option<&str>) -> Result<Option<String>, HostError> {
            let found = Accounts(self).connection("crm", "agenda", Some(person), stale)?;
            Ok(found.map(|c| match c.auth {
                ConnectionAuth::Bearer { token } => token,
                other => panic!("{}", other.kind()),
            }))
        }

        /// The address a service sends a person back to, its query read.
        fn back(url: &str) -> BTreeMap<String, String> {
            let mut query = parse_form(url.split_once('?').unwrap().1);
            query.insert("code".into(), "c".into());
            query
        }

        /// Marie goes to the service, and `by` comes back.
        fn connect(&self, by: Option<&str>) -> Result<Connected, String> {
            let back = Some("/x".to_owned());
            let url = Accounts(self).start("crm", "agenda", "marie", back, true)?;
            Accounts(self).finish(&Self::back(&url), by)
        }
    }

    type Clock = Arc<AtomicI64>;

    fn moreau(kind: &str, per_person: bool) -> (Arc<Moreau>, Arc<Mutex<Service>>, Clock) {
        let service = Arc::new(Mutex::new(Service {
            scope: format!("openid {SCOPE}"),
            ..Service::default()
        }));
        let clock: Clock = Arc::default();
        let hand = Arc::clone(&clock);
        let running = Running {
            outside: OnceLock::from(Box::new(Fake(Arc::clone(&service))) as Box<dyn Outside>),
            now: Box::new(move || hand.load(Ordering::SeqCst)),
            ..Running::default()
        };
        let place = Moreau {
            running,
            dir: tempfile::tempdir().unwrap(),
            connector: Mutex::new(ConnectorDecl {
                name: "agenda".into(),
                kind: kind.into(),
                why: "Reads it.".into(),
                write: false,
                per_person,
                scopes: vec![SCOPE.into()],
            }),
        };
        let client = json!({ "provider": "google", "client_id": "g", "client_secret": "s" });
        Accounts(&place)
            .admin("admin.oauth.set", "", &client, "eve")
            .unwrap();
        (Arc::new(place), service, clock)
    }

    const HOUR: i64 = 3_600_000;

    #[test]
    fn a_person_connects_their_account_for_themself_alone() {
        let (place, ..) = moreau("google", true);
        assert_eq!(place.token("marie", None).unwrap(), None);
        for stranger in [Some("paul"), None] {
            assert!(place.connect(stranger).is_err());
        }
        assert_eq!(
            place.connect(Some("marie")).unwrap().back.as_deref(),
            Some("/x")
        );
        assert_eq!(place.token("marie", None).unwrap().as_deref(), Some("a-1"));
        assert_eq!(place.token("paul", None).unwrap(), None);
        let mine = Accounts(&*place).of_person("crm", "marie");
        assert_eq!(mine[0]["account"], "marie@moreau.fr");
        assert!(
            Accounts(&*place)
                .disconnect("crm", "agenda", "marie")
                .unwrap()
        );
        assert_eq!(place.token("marie", None).unwrap(), None);
    }

    #[test]
    fn an_address_serves_once_for_ten_minutes_and_every_scope_is_needed() {
        let (place, service, clock) = moreau("google", true);
        let start = || Accounts(&*place).start("crm", "agenda", "marie", None, true);
        let query = Moreau::back(&start().unwrap());
        let finish = |query| Accounts(&*place).finish(query, Some("marie"));
        held(&service).scope = "email".into();
        assert!(finish(&query).unwrap_err().contains(SCOPE));
        held(&service).scope = SCOPE.into();
        assert!(finish(&query).unwrap_err().contains("already used"));
        let late = Moreau::back(&start().unwrap());
        clock.fetch_add(11 * 60_000, Ordering::SeqCst);
        assert!(finish(&late).unwrap_err().contains("too long"));
        assert_eq!(place.token("marie", None).unwrap(), None);
    }

    #[test]
    fn twenty_calls_at_once_renew_the_access_once() {
        let (place, service, clock) = moreau("google", true);
        place.connect(Some("marie")).unwrap();
        clock.fetch_add(HOUR, Ordering::SeqCst);
        let host = for_app(&place, "crm");
        std::thread::scope(|scope| {
            for _ in 0..20 {
                scope.spawn(|| {
                    let found = host.connection("agenda", Some("marie"), None).unwrap();
                    assert!(
                        matches!(found.unwrap().auth, ConnectionAuth::Bearer { token } if token == "a-2")
                    );
                });
            }
        });
        assert_eq!(held(&service).calls, 2);
        // Refused early by the service: renewed, though it had time left. One call later knows it.
        for _ in 0..2 {
            let token = place.token("marie", Some("a-2")).unwrap();
            assert_eq!(token.as_deref(), Some("a-3"));
        }
        assert_eq!(held(&service).calls, 3);
    }

    #[test]
    fn a_service_that_is_down_loses_no_account_and_a_refusal_does() {
        let (place, service, clock) = moreau("google", true);
        place.connect(Some("marie")).unwrap();
        held(&service).down = true;
        clock.fetch_add(HOUR - 30_000, Ordering::SeqCst);
        assert_eq!(place.token("marie", None).unwrap().as_deref(), Some("a-1"));
        clock.fetch_add(60_000, Ordering::SeqCst);
        let error = place.token("marie", None).unwrap_err();
        assert!(error.message.contains("http_503"), "{}", error.message);
        held(&service).down = false;
        assert_eq!(place.token("marie", None).unwrap().as_deref(), Some("a-2"));
        held(&service).refresh = "another".into();
        clock.fetch_add(HOUR, Ordering::SeqCst);
        assert_eq!(place.token("marie", None).unwrap(), None);
        let calls = held(&service).calls;
        assert_eq!(place.token("marie", None).unwrap(), None);
        assert_eq!(held(&service).calls, calls);
    }

    #[test]
    fn another_client_or_a_new_scope_asks_for_the_account_again() {
        let (place, ..) = moreau("google", true);
        place.connect(Some("marie")).unwrap();
        held(&place.connector).scopes.push("more".into());
        assert_eq!(place.token("marie", None).unwrap(), None);
        held(&place.connector).scopes.clear();
        assert!(place.token("marie", None).unwrap().is_some());
        let client = json!({ "provider": "google", "client_id": "h", "client_secret": "s" });
        let admin = |op, args| Accounts(&*place).admin(op, "crm", &args, "eve");
        admin("admin.oauth.set", client).unwrap();
        assert_eq!(place.token("marie", None).unwrap(), None);
        let clients = admin("admin.oauth.list", json!({})).unwrap();
        assert_eq!(clients["clients"][0]["client_id"], "h");
        assert!(!clients.to_string().contains("secret"));
    }

    #[test]
    fn an_admin_gives_a_service_of_their_own_whose_addresses_are_checked() {
        let (place, ..) = moreau("oauth2", false);
        let admin = |op, args: &Value| Accounts(&*place).admin(op, "crm", args, "eve");
        let auth = |authorize: &str, token: &str| {
            json!({
                "kind": "oauth2", "authorize_url": authorize, "token_url": token,
                "client_id": "o", "client_secret": "s", "client_auth": "body",
            })
        };
        let set = |url: &str, auth: Value| {
            let args = json!({ "app": "crm", "name": "agenda", "url": url, "auth": auth });
            admin("admin.connectors.set", &args)
        };
        let (api, authorize, token) = (
            "https://api.example.com",
            "https://id.example.com/authorize?audience=api",
            "https://id.example.com/token",
        );
        assert!(set("https://10.0.0.8", auth(authorize, token)).is_err());
        assert!(set(api, auth(authorize, "http://id.example.com/token")).is_err());
        assert!(set(api, auth("https://printer.local/", token)).is_err());
        assert!(set(api, json!({ "kind": "none" })).is_err());
        set(api, auth(authorize, token)).unwrap();

        let one = json!({ "app": "crm", "name": "agenda" });
        let started = admin("admin.connectors.connect", &one).unwrap();
        let query = Moreau::back(started["url"].as_str().unwrap());
        assert_eq!(query["audience"], "api");
        let done = Accounts(&*place).finish(&query, Some("eve")).unwrap();
        assert_eq!(done, Connected { back: None });
        let list = || admin("admin.connectors.list", &one).unwrap();
        let shown = list();
        let shown = &shown["connectors"][0];
        assert_eq!(shown["connected"], true);
        assert_eq!(shown["account"], "marie@moreau.fr");
        assert!(!shown.to_string().contains("a-1"));
        // Led elsewhere, it forgets the account.
        set("https://other.example.com", auth(authorize, token)).unwrap();
        assert_eq!(list()["connectors"][0]["connected"], false);
    }
}
