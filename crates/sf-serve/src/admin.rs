//! The server side of the Administration ops (`admin.*`, P2-14): the members, the teams, who gets
//! which role in each app, the versions of the installed apps and the audit of every app. The
//! host of an app granted the system permission checked that permission, the integrity and the
//! person of the ticket; here, that person's own rights decide (the platform permissions of
//! their teams), then the server acts.
//!
//! An app is named by its label, the first word of its address (`notes` for notes.<domain>):
//! the members store keys access by it, and the audit lives in `apps/<label>/data`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde_json::{Value, json};
use sf_contract::revocations::Revocation;
use sf_core::access::app::{AppAccess, Grant};
use sf_core::access::platform::admin_op_permission;
use sf_core::access::subject::{ADMIN_TEAM, Subject};
use sf_core::host::{ErrorKind, HostError, OpResult};
use sf_front::ByLabel;
use sf_install::{Refusal, Release, Rollback, revocations};
use sf_members::{MemberError, SettingChange};

use crate::accounts::Accounts;
use crate::install::LiveApp;
use crate::manifest::SecretDecl;
use crate::sign_in::Org;
use crate::trust::{ServerTrust, Setting};

/// One app the server runs: where its code and its host's state are.
#[derive(Debug, Clone)]
pub(crate) struct AdminApp {
    pub label: String,
    /// The bundle folder of an app that is not installed from sealed bundles.
    pub bundle_dir: PathBuf,
}

/// What every host of the server shares: the Organization and its apps.
pub(crate) struct OrgAdmin {
    org: Arc<Org>,
    state_dir: PathBuf,
    apps: Vec<AdminApp>,
    /// The installed apps, which come and go while the server runs.
    installed: ByLabel<Arc<LiveApp>>,
    /// What the server trusts, when its apps are installed from sealed bundles.
    trust: OnceLock<Arc<ServerTrust>>,
}

impl OrgAdmin {
    pub(crate) fn new(
        org: Arc<Org>,
        state_dir: &Path,
        apps: Vec<AdminApp>,
        installed: ByLabel<Arc<LiveApp>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            org,
            state_dir: state_dir.to_path_buf(),
            apps,
            installed,
            trust: OnceLock::new(),
        })
    }

    /// What the server trusts, once its admin socket is about to answer.
    pub(crate) fn set_trust(&self, trust: Arc<ServerTrust>) {
        let _set = self.trust.set(trust);
    }

    fn trust(&self) -> Result<&Arc<ServerTrust>, HostError> {
        self.trust
            .get()
            .ok_or_else(|| refused("This server does not install its apps from sealed bundles."))
    }

    /// The hook of one app's host: the app itself cannot be switched from its own call.
    pub(crate) fn for_app(self: &Arc<Self>, label: &str) -> Arc<dyn sf_host::Admin> {
        Arc::new(AdminFor {
            shared: Arc::clone(self),
            caller: label.to_owned(),
        })
    }

    fn installed(&self, label: &str) -> Option<Arc<LiveApp>> {
        self.installed.get(label)
    }

    /// Every app of the server: the fixed ones, then the installed ones.
    fn apps(&self) -> Vec<AdminApp> {
        let installed = self.installed.all();
        let mut apps = self.apps.clone();
        apps.extend(installed.into_iter().map(|(label, live)| AdminApp {
            label,
            bundle_dir: live.live_dir(),
        }));
        apps
    }

    fn app(&self, label: &str) -> Result<AdminApp, HostError> {
        self.apps()
            .into_iter()
            .find(|a| a.label == label)
            .ok_or_else(|| refused(format!("No app `{label}` on this server.")))
    }

    /// The manifest of the version that serves.
    fn manifest(&self, app: &AdminApp) -> Value {
        std::fs::read_to_string(app.bundle_dir.join("manifest.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(Value::Null)
    }
}

struct AdminFor {
    shared: Arc<OrgAdmin>,
    caller: String,
}

impl sf_host::Admin for AdminFor {
    fn call(&self, op: &str, args: &Value, by: &str) -> OpResult {
        let admin = &self.shared;
        let needed = admin_op_permission(op)
            .ok_or_else(|| HostError::new(ErrorKind::UnknownOp, "Not an Administration op."))?;
        let held = admin
            .org
            .members()
            .platform_permissions(by)
            .map_err(store)?;
        if !held.contains(&needed) {
            return Err(HostError::new(
                ErrorKind::PermissionDenied,
                format!("You need the permission `{needed}` for this."),
            ));
        }
        let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
        match op {
            "admin.members.list" => members_list(admin),
            "admin.members.invite" => invite(admin, args, by),
            "admin.members.set_disabled" => {
                let person = text("person");
                let disabled = args.get("disabled").and_then(Value::as_bool) == Some(true);
                if disabled && person == by {
                    return Err(refused("You cannot turn yourself off."));
                }
                if disabled && last_admin(admin, person)? {
                    return Err(refused("The Organization needs at least one admin."));
                }
                admin
                    .org
                    .members()
                    .set_disabled(person, disabled)
                    .map_err(member)?;
                Ok(json!({}))
            }
            "admin.members.cancel_invitation" => {
                let waiting = waiting_invitation(admin, text("invitation"))?;
                let members = admin.org.members();
                members.revoke_invitation(&waiting.id).map_err(store)?;
                Ok(json!({}))
            }
            "admin.members.renew_invitation" => renew_invitation(admin, text("invitation"), by),
            "admin.members.sign_out" => {
                let person = text("person");
                let members = admin.org.members();
                if members.person(person).map_err(store)?.is_none() {
                    return Err(refused(format!("No person {person}.")));
                }
                members.revoke_sessions_of(person).map_err(store)?;
                Ok(json!({}))
            }
            "admin.sign_in.get" => sign_in(admin),
            "admin.sign_in.set" => {
                if args.get("forgeron").and_then(Value::as_bool) == Some(true) {
                    return Err(refused(
                        "Sign in with Forgeron opens an Organization on Forgeron Cloud: a local server has none.",
                    ));
                }
                sign_in(admin)
            }
            "admin.assistants.list" => assistants(admin),
            "admin.assistants.disconnect" => {
                let id = text("connection");
                let members = admin.org.members();
                let open = members.mcp_connections(None).map_err(store)?;
                if !open.iter().any(|c| c.id == id) {
                    return Err(refused("This assistant is no longer connected."));
                }
                members.revoke_mcp_connection(id).map_err(store)?;
                Ok(json!({}))
            }
            "admin.teams.list" => teams_list(admin),
            "admin.teams.delete" => {
                let members = admin.org.members();
                members.delete_team(text("id")).map_err(member)?;
                Ok(json!({}))
            }
            "admin.teams.put" => {
                admin
                    .org
                    .members()
                    .put_team(text("id"), text("name"))
                    .map_err(member)?;
                Ok(json!({}))
            }
            "admin.teams.set_member" => {
                let (team, person) = (text("team"), text("person"));
                let members = admin.org.members();
                if args.get("member").and_then(Value::as_bool) == Some(true) {
                    members.may_give_teams(by, &[team]).map_err(member)?;
                    members.add_to_team(team, person).map_err(member)?;
                } else {
                    drop(members);
                    if team == ADMIN_TEAM && last_admin(admin, person)? {
                        return Err(refused("The Organization needs at least one admin."));
                    }
                    admin
                        .org
                        .members()
                        .remove_from_team(team, person)
                        .map_err(member)?;
                }
                Ok(json!({}))
            }
            "admin.apps.list" => apps_list(admin),
            "admin.apps.set_access" => set_access(admin, args),
            "admin.apps.versions" => versions(admin, text("app")),
            "admin.apps.approve" | "admin.apps.decline" | "admin.apps.rollback" => {
                let label = text("app");
                if label == self.caller {
                    return Err(refused(
                        "An app cannot switch its own version: it updates itself.",
                    ));
                }
                switch(admin, op, label, args, by)
            }
            "admin.marketplace.list"
            | "admin.marketplace.install"
            | "admin.marketplace.request"
            | "admin.marketplace.dismiss" => Err(refused(
                "The Marketplace lives in an Organization on Forgeron Cloud: a local server has none.",
            )),
            "admin.audit.search" => audit_search(admin, args),
            "admin.logs.search" | "admin.logs.run" | "admin.metrics.get" | "admin.errors.list" => {
                telemetry_read(admin, op, text("app"), args)
            }
            "admin.quotas.get" => {
                Ok(json!({ "quotas": sf_host::read_quotas(&data_of(admin, text("app"))?)? }))
            }
            "admin.quotas.set" => quota_set(admin, args),
            "admin.embeds.get" => {
                Ok(json!({ "sites": sf_host::read_embeds(&data_of(admin, text("app"))?)? }))
            }
            "admin.embeds.set" => {
                let sites = args.get("sites").and_then(Value::as_array);
                let sites: Vec<String> = sites
                    .into_iter()
                    .flatten()
                    .filter_map(|site| site.as_str().map(str::to_owned))
                    .collect();
                let data = data_of(admin, text("app"))?;
                Ok(json!({ "sites": sf_host::set_embeds(&data, &sites)? }))
            }
            "admin.mail.blocked" | "admin.mail.unblock" => blocked_mail(admin, op, args),
            "admin.settings.list" => {
                crate::settings::read(&admin.org.members(), text("app")).map_err(member)
            }
            "admin.settings.set" | "admin.settings.delete" | "admin.settings.order" => {
                setting_change(admin, op, args, by)
            }
            "admin.secrets.list" => secrets_list(admin, text("app")),
            "admin.secrets.set" | "admin.secrets.delete" => {
                secret_change(admin, op, text("app"), text("name"), args, by)
            }
            "admin.connectors.list"
            | "admin.connectors.set"
            | "admin.connectors.connect"
            | "admin.connectors.delete"
            | "admin.oauth.list"
            | "admin.oauth.set"
            | "admin.oauth.delete" => {
                let app = text("app");
                if op.starts_with("admin.connectors.") && !admin.org.apps().contains_key(app) {
                    return Err(refused(format!("No app `{app}` on this server.")));
                }
                Accounts(&*admin.org).admin(op, app, args, by)
            }
            "admin.agents.list" | "admin.agents.create" | "admin.agents.delete" => Err(refused(
                "This host has no agents: it reaches the network it is in by itself.",
            )),
            "admin.trust.get" => Ok(trust_json(admin)),
            "admin.trust.set" => {
                let trust = admin.trust()?;
                for (key, setting) in [
                    ("only_trusted", Setting::OnlyTrusted),
                    ("official_builds_only", Setting::OfficialBuildsOnly),
                ] {
                    if let Some(on) = args.get(key).and_then(Value::as_bool) {
                        trust
                            .set(setting, on, by, now())
                            .map_err(|r| install_refusal(&r))?;
                    }
                }
                if let Some(isolation) = args.get("isolation") {
                    let on = isolation.get("on").and_then(Value::as_bool) == Some(true);
                    let allow = isolation.get("allow").and_then(Value::as_array);
                    let allow = allow
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    trust
                        .isolate(on, allow, by, now())
                        .map_err(|r| install_refusal(&r))?;
                }
                Ok(trust_json(admin))
            }
            "admin.ai.get" => book(admin)?.view(),
            "admin.ai.set" => book(admin)?.set(args, by),
            "admin.ai.usage" => book(admin)?.usage(args.get("month").and_then(Value::as_str)),
            "admin.trust.check" => Ok(trust_check(admin)),
            _ => Err(HostError::new(
                ErrorKind::UnknownOp,
                "Not an Administration op.",
            )),
        }
    }
}

/// Gives, takes away or orders the values of a setting or a flag.
fn setting_change(admin: &OrgAdmin, op: &str, args: &Value, by: &str) -> OpResult {
    let mut change = args.as_object().cloned().unwrap_or_default();
    let app = change.remove("app").unwrap_or_default();
    let kind = match op {
        "admin.settings.set" => "set",
        "admin.settings.delete" => "unset",
        _ => "order",
    };
    change.insert("do".into(), kind.into());
    let change: SettingChange = serde_json::from_value(Value::Object(change))
        .map_err(|e| refused(format!("This change is not valid: {e}.")))?;
    let app = app.as_str().unwrap_or_default();
    let changed =
        crate::settings::change(&admin.org.members(), app, &change, by).map_err(member)?;
    Ok(match change {
        SettingChange::Unset { .. } => json!({ "deleted": changed }),
        _ => json!({}),
    })
}

/// What the Organization's AI is and costs.
fn book(admin: &OrgAdmin) -> Result<Arc<sf_ai::AiBook>, HostError> {
    crate::ai::shared(&admin.state_dir)
        .map_err(|e| HostError::new(ErrorKind::Internal, format!("The AI settings failed: {e}")))
}

fn vault_error(error: crate::vault::VaultError) -> HostError {
    HostError::new(ErrorKind::Internal, format!("The Vault failed: {error}"))
}

/// The app secrets an app declares (`resources.secrets`), from the version that serves.
fn declared_secrets(admin: &OrgAdmin, label: &str) -> Result<Vec<SecretDecl>, HostError> {
    let info = admin
        .org
        .apps()
        .remove(label)
        .ok_or_else(|| refused(format!("No app `{label}` on this server.")))?;
    Ok(info.secrets.into_iter().filter(|s| !s.per_person).collect())
}

/// Each app secret: whether it is set, when and by whom; never its value.
fn secrets_list(admin: &OrgAdmin, label: &str) -> OpResult {
    let declared = declared_secrets(admin, label)?;
    let set = admin
        .org
        .vault()
        .and_then(|v| v.list(Some(label)))
        .map_err(vault_error)?;
    let secrets: Vec<Value> = declared
        .iter()
        .map(|d| {
            let info = set.iter().find(|s| s.person.is_none() && s.name == d.name);
            json!({
                "name": d.name,
                "why": d.why,
                "set": info.is_some(),
                "updated_at": info.map(|i| i.updated_at.clone()),
                "updated_by": info.map(|i| i.updated_by.clone()),
            })
        })
        .collect();
    Ok(json!({ "secrets": secrets }))
}

/// Sets or removes the value of a declared app secret, as the admin `by`.
fn secret_change(
    admin: &OrgAdmin,
    op: &str,
    label: &str,
    name: &str,
    args: &Value,
    by: &str,
) -> OpResult {
    if !declared_secrets(admin, label)?
        .iter()
        .any(|d| d.name == name)
    {
        return Err(refused(format!(
            "The app `{label}` declares no secret `{name}`."
        )));
    }
    let vault = admin.org.vault().map_err(vault_error)?;
    if op == "admin.secrets.delete" {
        let deleted = vault.delete(label, None, name, by).map_err(vault_error)?;
        return Ok(json!({ "deleted": deleted }));
    }
    let value = args
        .get("value")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let updated_at = vault
        .set(label, None, name, value, by)
        .map_err(vault_error)?;
    Ok(json!({ "updated_at": updated_at }))
}

/// The folder where the host of an app keeps its data.
fn data_of(admin: &OrgAdmin, label: &str) -> Result<std::path::PathBuf, HostError> {
    let app = admin.app(label)?;
    Ok(admin.state_dir.join("apps").join(&app.label).join("data"))
}

/// Limits an app of this server; its host follows at once, as it reads the limit at each use.
fn quota_set(admin: &OrgAdmin, args: &Value) -> OpResult {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
    let (label, name) = (text("app"), text("name"));
    let manifest = admin.manifest(&admin.app(label)?);
    let id = manifest.get("id").and_then(Value::as_str);
    if id.is_some_and(sf_host::is_unlimited) {
        return Err(refused("This app administers the others: it has no limit."));
    }
    let data = data_of(admin, label)?;
    sf_host::set_quota(&data, name, args.get("limit").and_then(Value::as_i64))?;
    let quotas = sf_host::read_quotas(&data)?;
    let set = quotas
        .into_iter()
        .find(|q| q.get("name") == args.get("name"));
    Ok(set.unwrap_or(Value::Null))
}

/// The addresses the apps no longer write to; without a mail provider, there is none.
fn blocked_mail(admin: &OrgAdmin, op: &str, args: &Value) -> OpResult {
    let failed = |e: crate::smtp::MailError| HostError::new(ErrorKind::Internal, e.to_string());
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
    let queue = admin.org.mail_queue();
    if op == "admin.mail.unblock" {
        let unblocked = queue.map(|q| q.unblock(text("email"))).transpose();
        return Ok(json!({ "unblocked": unblocked.map_err(failed)?.unwrap_or(false) }));
    }
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(100);
    let limit = usize::try_from(limit).unwrap_or(100);
    let found = queue.map(|q| q.blocked(text("search"), limit.saturating_add(1)));
    let mut found = found.transpose().map_err(failed)?.unwrap_or_default();
    let more = found.len() > limit;
    found.truncate(limit);
    let addresses: Vec<Value> = found
        .into_iter()
        .map(|a| {
            json!({
                "email": a.email,
                "why": a.why,
                "reason": a.reason,
                "app": a.app,
                "at": rfc3339(a.at),
            })
        })
        .collect();
    Ok(json!({ "addresses": addresses, "more": more }))
}

/// What an app did, read from the folder of its host: it answers for an app that sleeps too.
fn telemetry_read(admin: &OrgAdmin, op: &str, label: &str, args: &Value) -> OpResult {
    let data = data_of(admin, label)?;
    sf_host::Telemetry::read_folder(&data)
        .and_then(|telemetry| telemetry.answer(op, args))
        .map_err(|e| HostError::new(ErrorKind::Internal, format!("The log failed: {e}")))
}

fn refused(message: impl Into<String>) -> HostError {
    HostError::new(ErrorKind::PreconditionFailed, message)
}

fn store(error: MemberError) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The members store failed: {error}"),
    )
}

fn member(error: MemberError) -> HostError {
    match error {
        MemberError::Store(_) | MemberError::Random(_) => store(error),
        MemberError::Escalation(_) => {
            HostError::new(ErrorKind::PermissionDenied, error.to_string())
        }
        MemberError::Refused(message) => refused(message),
        other => refused(capitalized(&other.to_string())),
    }
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        format!("{}{}.", first.to_uppercase(), chars.as_str())
    })
}

fn install_refusal(refusal: &Refusal) -> HostError {
    let mut message = format!("{} {}", refusal.code, refusal.message);
    for line in &refusal.details {
        message.push_str("\n- ");
        message.push_str(line);
    }
    refused(message)
}

fn now() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from(std::time::SystemTime::now())
}

fn epoch_now() -> i64 {
    now().timestamp()
}

fn rfc3339(seconds: i64) -> String {
    chrono::DateTime::from_timestamp(seconds, 0)
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}

/// Whether `person` is the only active member of the admin team.
fn last_admin(admin: &OrgAdmin, person: &str) -> Result<bool, HostError> {
    let people = admin.org.members().people().map_err(store)?;
    let admins: Vec<&str> = people
        .iter()
        .filter(|p| !p.disabled && p.teams.iter().any(|t| t == ADMIN_TEAM))
        .map(|p| p.id.as_str())
        .collect();
    Ok(admins == [person])
}

fn invitation_json(i: &sf_members::PendingInvitation) -> Value {
    json!({
        "id": i.id,
        "email": i.email,
        "teams": i.teams,
        "invited_by": i.invited_by,
        "expires_at": rfc3339(i.expires),
    })
}

fn members_list(admin: &OrgAdmin) -> OpResult {
    let members = admin.org.members();
    let seen = members.last_seen().map_err(store)?;
    let people: Vec<Value> = members
        .people()
        .map_err(store)?
        .into_iter()
        .map(|p| {
            let mut teams = p.teams;
            teams.sort();
            json!({
                "id": p.id,
                "email": p.email,
                "name": p.name,
                "kind": if p.kind == "guest" { "guest" } else { "member" },
                "teams": teams,
                "disabled": p.disabled,
                "last_seen_at": seen.get(&p.id).copied().map(rfc3339),
                "linked": false,
                "passkeys": 0,
            })
        })
        .collect();
    let invitations: Vec<Value> = members
        .invitations(epoch_now())
        .map_err(store)?
        .iter()
        .map(invitation_json)
        .collect();
    Ok(json!({ "people": people, "invitations": invitations }))
}

fn waiting_invitation(
    admin: &OrgAdmin,
    id: &str,
) -> Result<sf_members::PendingInvitation, HostError> {
    let waiting = admin
        .org
        .members()
        .invitations(epoch_now())
        .map_err(store)?;
    waiting
        .into_iter()
        .find(|i| i.id == id)
        .ok_or_else(|| refused("This invitation no longer waits for an answer."))
}

/// Mails a new link in place of a waiting invitation's; a team deleted since is left out.
fn renew_invitation(admin: &OrgAdmin, id: &str, by: &str) -> OpResult {
    let waiting = waiting_invitation(admin, id)?;
    let known = admin.org.members().teams().map_err(store)?;
    let teams: Vec<&String> = waiting
        .teams
        .iter()
        .filter(|t| known.iter().any(|(id, _)| id == *t))
        .collect();
    invite(
        admin,
        &json!({ "email": waiting.email, "teams": teams }),
        by,
    )
}

/// The ways to sign in besides a passkey and a mailed code: a server has no Forgeron account.
fn sign_in(admin: &OrgAdmin) -> OpResult {
    let company = admin.org.members().company().map_err(store)?;
    let company = company.map(|c| json!({ "name": c.name, "required": c.required }));
    Ok(json!({ "forgeron": null, "company": company }))
}

fn assistants(admin: &OrgAdmin) -> OpResult {
    let open = admin.org.members().mcp_connections(None).map_err(store)?;
    let connections: Vec<Value> = open
        .into_iter()
        .map(|c| {
            json!({
                "id": c.id,
                "person": c.person,
                "client": c.client_name,
                "created_at": rfc3339(c.created),
                "last_used_at": rfc3339(c.used),
            })
        })
        .collect();
    Ok(json!({ "connections": connections }))
}

fn invite(admin: &OrgAdmin, args: &Value, by: &str) -> OpResult {
    let email = args
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let teams: Vec<&str> = args
        .get("teams")
        .and_then(Value::as_array)
        .map(|t| t.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    admin
        .org
        .members()
        .may_give_teams(by, &teams)
        .map_err(member)?;
    // The link goes to the address only: the admin never sees the token.
    let _link = admin.org.invite(email, &teams, Some(by)).map_err(member)?;
    let normalized = sf_core::access::invitation::normalize_email(email);
    let pending = admin
        .org
        .members()
        .invitations(epoch_now())
        .map_err(store)?;
    let invitation = pending
        .iter()
        .rev()
        .find(|i| i.email == normalized)
        .ok_or_else(|| HostError::new(ErrorKind::Internal, "The invitation vanished."))?;
    Ok(json!({ "invitation": invitation_json(invitation) }))
}

fn teams_list(admin: &OrgAdmin) -> OpResult {
    let members = admin.org.members();
    let people = members.people().map_err(store)?;
    let teams: Vec<Value> = members
        .teams()
        .map_err(store)?
        .into_iter()
        .map(|(id, name)| {
            let in_team: Vec<&str> = people
                .iter()
                .filter(|p| p.teams.contains(&id))
                .map(|p| p.id.as_str())
                .collect();
            json!({ "id": id, "name": name, "people": in_team })
        })
        .collect();
    Ok(json!({ "teams": teams }))
}

fn apps_list(admin: &OrgAdmin) -> OpResult {
    let mut apps = Vec::new();
    for app in &admin.apps() {
        let manifest = admin.manifest(app);
        let text = |pointer: &str| {
            manifest
                .pointer(pointer)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let declared = manifest.get("access").cloned().unwrap_or(Value::Null);
        let access = AppAccess::from_manifest(&declared);
        let profiles: Vec<Value> = access
            .profiles
            .iter()
            .map(|(name, p)| {
                let label = declared
                    .pointer(&format!("/profiles/{name}/label"))
                    .and_then(Value::as_str)
                    .unwrap_or(name);
                json!({ "name": name, "label": label, "levels": p.grants, "default": p.default })
            })
            .collect();
        let grants = admin
            .org
            .members()
            .app_grants(&app.label)
            .map_err(store)?
            .unwrap_or_else(|| access.default_grants());
        let ends = admin
            .org
            .members()
            .app_grant_ends(&app.label)
            .map_err(store)?;
        let lines: Vec<Value> = grants
            .iter()
            .map(|(subject, grant)| {
                let subject = subject.to_string();
                let mut line = json!({ "subject": subject, "grant": grant.to_json() });
                if let (Some(end), Some(fields)) = (ends.get(&subject), line.as_object_mut()) {
                    fields.insert("until".to_owned(), Value::from(rfc3339(*end)));
                }
                line
            })
            .collect();
        let live = admin.installed(&app.label);
        let waiting = live
            .as_ref()
            .is_some_and(|live| live.versions().0.pending.is_some());
        let name = Some(text("/app/name"))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| app.label.clone());
        apps.push(json!({
            "id": app.label,
            "app_id": text("/app/id"),
            "name": name,
            "version": text("/app/version"),
            "levels": access.all_levels(),
            "profiles": profiles,
            "access": lines,
            "installed": live.is_some(),
            "waiting": waiting,
        }));
    }
    Ok(json!({ "apps": apps }))
}

fn set_access(admin: &OrgAdmin, args: &Value) -> OpResult {
    let label = args.get("app").and_then(Value::as_str).unwrap_or_default();
    let app = admin.app(label)?;
    let text = args
        .get("subject")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let subject = Subject::parse(text).ok_or_else(|| {
        refused(format!(
            "`{text}` is not `everyone`, `team:<id>` nor `person:<id>`."
        ))
    })?;
    let grant = args
        .get("grant")
        .and_then(Grant::from_json)
        .ok_or_else(|| refused("The grant is not one of all, profile, custom, none."))?;
    let declared = admin
        .manifest(&app)
        .get("access")
        .cloned()
        .unwrap_or(Value::Null);
    let access = AppAccess::from_manifest(&declared);
    match &grant {
        Grant::Profile(name) if !access.profiles.iter().any(|(n, _)| n == name) => {
            return Err(refused(format!("{label} has no role `{name}`.")));
        }
        Grant::Custom(levels) => {
            let known = access.all_levels();
            if let Some(level) = levels.iter().find(|l| !known.contains(l)) {
                return Err(refused(format!("{label} has no level `{level}`.")));
            }
        }
        _ => {}
    }
    if let Subject::Team(team) = &subject {
        let teams = admin.org.members().teams().map_err(store)?;
        if !teams.iter().any(|(id, _)| id == team) {
            return Err(refused(format!("No team `{team}`.")));
        }
    }
    if let Subject::Person(person) = &subject {
        let known = admin.org.members().person(person).map_err(store)?;
        if known.is_none() {
            return Err(refused(format!("No person {person}.")));
        }
    }
    let until = args
        .get("until")
        .and_then(Value::as_str)
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.timestamp());
    if until.is_some_and(|end| end <= epoch_now()) {
        return Err(refused("The access would end in the past."));
    }
    let members = admin.org.members();
    // The grants of an app are written at its first install; before, the defaults stand.
    if members.app_grants(label).map_err(store)?.is_none() {
        members.install_app(label, &access).map_err(store)?;
    }
    members
        .set_app_grant_until(label, &subject, &grant, until)
        .map_err(store)?;
    Ok(json!({}))
}

/// What the admins ask of every version (`admin.trust.*`).
fn trust_json(admin: &OrgAdmin) -> Value {
    let policy = admin.trust.get().map(|t| t.policy());
    json!({
        "only_trusted": policy.as_ref().is_some_and(|p| p.only_trusted),
        "official_builds_only": policy.as_ref().is_some_and(|p| p.official_builds_only),
        "isolation": {
            "on": policy.as_ref().is_some_and(|p| p.isolation.is_some()),
            "allow": policy.and_then(|p| p.isolation).unwrap_or_default(),
        },
    })
}

/// Every installed version against the revocation list this server holds.
fn trust_check(admin: &OrgAdmin) -> Value {
    let list = admin.trust.get().and_then(|t| t.list());
    let entries = list.as_ref().map_or(&[][..], |l| l.entries.as_slice());
    let mut versions = Vec::new();
    for app in &admin.apps() {
        let Some(live) = admin.installed(&app.label) else {
            continue;
        };
        let (state, _) = live.versions();
        let mut add = |r: &Release, at: &str| {
            versions.push(json!({
                "app": app.label,
                "version": r.version,
                "digest": r.digest,
                "state": at,
                "revoked": revoked_json(r, entries),
            }));
        };
        if let Some(current) = &state.current {
            add(current, "live");
        }
        for kept in &state.kept {
            add(kept, "kept");
        }
        if let Some(waiting) = &state.pending {
            add(&waiting.release, "waiting");
        }
    }
    json!({
        "sequence": list.as_ref().map_or(0, |l| l.sequence.get()),
        "issued_at": list.as_ref().map(|l| l.issued_at),
        "next_update": list.as_ref().map(|l| l.next_update),
        "stale": list.as_ref().is_some_and(|l| revocations::stale(l, now())),
        "versions": versions,
    })
}

/// What was revoked under a version, and why.
fn revoked_json(r: &Release, revoked: &[Revocation]) -> Option<Value> {
    revocations::revocation_of(r, revoked).map(
        |e| json!({ "kind": e.kind, "subject": e.subject, "reason": e.reason, "at": e.revoked_at }),
    )
}

/// A version as an admin sees it now: its level, and what was revoked under it since.
fn version_json(r: &Release, revoked: &[Revocation]) -> Value {
    let keys = revoked.iter().map(revocations::key_of).collect();
    let (level, note) = revocations::shown_level(r, &keys, now());
    let gone = revoked_json(r, revoked);
    let mut out = json!({
        "version": r.version,
        "digest": r.digest,
        "received_at": r.received_at,
        "live_since": r.live_since,
        "sealed_by": r.sealed_by,
        "distribution": r.distribution.as_str(),
        "trust_level": level.as_str(),
    });
    if let Some(fields) = out.as_object_mut() {
        fields.extend(note.map(|n| ("trust_note".to_owned(), json!(n))));
        fields.extend(gone.map(|g| ("revoked".to_owned(), g)));
    }
    out
}

fn targets(permission: &Value) -> BTreeSet<String> {
    permission
        .get("targets")
        .and_then(Value::as_array)
        .map(|t| {
            t.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Each permission `next` asks for, against `live`: new, widened (more targets) or the same.
pub(crate) fn permission_changes(
    live: &BTreeMap<String, Value>,
    next: &BTreeMap<String, Value>,
) -> Vec<Value> {
    next.iter()
        .map(|(name, p)| {
            let change = match live.get(name) {
                None => "new",
                Some(before) if !targets(p).is_subset(&targets(before)) => "widened",
                Some(_) => "same",
            };
            json!({
                "permission": name,
                "level": p.get("level").and_then(Value::as_str),
                "why": p.get("why").and_then(Value::as_str),
                "change": change,
            })
        })
        .collect()
}

fn versions(admin: &OrgAdmin, label: &str) -> OpResult {
    admin.app(label)?;
    let live = admin
        .installed(label)
        .ok_or_else(|| refused(format!("{label} is not installed from sealed bundles.")))?;
    let (state, history) = live.versions();
    let revoked = admin.trust.get().map(|t| t.revoked()).unwrap_or_default();
    let version_json = |r: &Release| version_json(r, &revoked);
    let empty = BTreeMap::new();
    let current = state.current.as_ref().map_or(&empty, |r| &r.permissions);
    let waiting = state.pending.as_ref().map(|p| {
        json!({
            "version": version_json(&p.release),
            "added": p.added,
            "permissions": permission_changes(current, &p.release.permissions),
        })
    });
    Ok(json!({
        "live": state.current.as_ref().map(version_json),
        "kept": state.kept.iter().map(version_json).collect::<Vec<_>>(),
        "waiting": waiting,
        "history": history,
    }))
}

fn switch(admin: &OrgAdmin, op: &str, label: &str, args: &Value, by: &str) -> OpResult {
    admin.app(label)?;
    let live = admin
        .installed(label)
        .ok_or_else(|| refused(format!("{label} is not installed from sealed bundles.")))?;
    let now = now();
    let by = by.to_owned();
    let policy = admin.trust()?.policy();
    let result = match op {
        "admin.apps.approve" => live.act(|installer, runtime| {
            let outcome = installer.approve(&by, &policy, runtime, now)?;
            Ok(json!({ "version": live_version(&outcome, installer) }))
        }),
        "admin.apps.decline" => live.act(|installer, _| {
            installer.decline(&by, now)?;
            Ok(json!({}))
        }),
        _ => {
            let to = args.get("to").and_then(Value::as_str).unwrap_or_default();
            let restore = if args.get("restore").and_then(Value::as_str) == Some("before-migration")
            {
                Rollback::BeforeMigration
            } else {
                Rollback::CodeOnly
            };
            live.act(|installer, runtime| {
                let outcome = installer.rollback(to, restore, &policy, runtime, now)?;
                Ok(json!({ "version": live_version(&outcome, installer) }))
            })
        }
    };
    result.map_err(|r| install_refusal(&r))
}

fn live_version(outcome: &sf_install::Outcome, installer: &sf_install::Installer) -> String {
    match outcome {
        sf_install::Outcome::Live { release, .. } => release.version.clone(),
        _ => installer
            .state()
            .current
            .as_ref()
            .map(|r| r.version.clone())
            .unwrap_or_default(),
    }
}

/// The events before `before`, the newest first. Times are compared as times: one without
/// milliseconds (`09:00:05Z`) comes after `09:00:05.900Z` as text. `newestFirst` of host-core.
fn newest_first(events: Vec<Value>, before: Option<&str>) -> Vec<Value> {
    let read = |at: &str| chrono::DateTime::parse_from_rfc3339(at).ok();
    let until = before.and_then(read);
    let mut timed: Vec<_> = events
        .into_iter()
        .map(|e| (e.get("at").and_then(Value::as_str).and_then(read), e))
        .filter(|(at, _)| before.is_none() || (at.is_some() && *at < until))
        .collect();
    let seq = |e: &Value| e.get("seq").and_then(Value::as_u64).unwrap_or_default();
    timed.sort_by_key(|(at, e)| std::cmp::Reverse((*at, seq(e))));
    timed.into_iter().map(|(_, e)| e).collect()
}

fn audit_search(admin: &OrgAdmin, args: &Value) -> OpResult {
    let app = args.get("app").and_then(Value::as_str);
    if let Some(label) = app {
        admin.app(label)?;
    }
    let person = args.get("person").and_then(Value::as_str);
    let decision = args.get("decision").and_then(Value::as_str);
    let before = args.get("before").and_then(Value::as_str);
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .and_then(|l| usize::try_from(l).ok())
        .unwrap_or(100);
    let mut events: Vec<Value> = Vec::new();
    for entry in admin
        .apps()
        .iter()
        .filter(|a| app.is_none_or(|l| l == a.label))
    {
        let dir = admin.state_dir.join("apps").join(&entry.label).join("data");
        let found = sf_host::read_audit_folder(&dir).map_err(|e| {
            HostError::new(
                ErrorKind::Internal,
                format!("The audit of {} cannot be read: {e}", entry.label),
            )
        })?;
        events.extend(found.into_iter().map(|e| e.0).filter(|e| {
            person.is_none_or(|p| e.pointer("/actor/id").and_then(Value::as_str) == Some(p))
                && decision.is_none_or(|d| e.get("decision").and_then(Value::as_str) == Some(d))
        }));
    }
    let mut events = newest_first(events, before);
    let more = events.len() > limit;
    events.truncate(limit);
    Ok(json!({ "events": events, "more": more }))
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::sign_in::SignInConfig;

    struct Fixture {
        dir: PathBuf,
        admin: Arc<dyn sf_host::Admin>,
        org: Arc<Org>,
        camille: String,
        jules: String,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _clean = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// An Organization with Notes (not installed), Camille an admin and Jules a member.
    fn fixture(name: &str) -> Fixture {
        let dir = std::env::temp_dir().join(format!("sf-admin-{name}-{}", std::process::id()));
        let _clean = std::fs::remove_dir_all(&dir);
        let notes = dir.join("notes");
        std::fs::create_dir_all(&notes).unwrap();
        let manifest = json!({
            "app": { "id": "forgeron.notes", "name": "Notes", "version": "1.0.0" },
            "access": { "profiles": {
                "reader": { "label": "Reader", "grants": ["read"] },
                "writer": { "label": "Writer", "grants": ["read", "write"], "default": true },
                "manager": { "label": "Manager", "grants": ["read", "write", "delete", "admin"] }
            } }
        });
        std::fs::write(notes.join("manifest.json"), manifest.to_string()).unwrap();
        let access = AppAccess::from_manifest(&manifest["access"]);
        let org = Arc::new(
            Org::open(
                &dir,
                "moreau.test",
                SignInConfig::default(),
                [(
                    "notes".to_owned(),
                    crate::sign_in::AppInfo {
                        access,
                        name: "Notes".to_owned(),
                        summary: None,
                        icon: None,
                        secrets: vec![crate::manifest::SecretDecl {
                            name: "NOTES_KEY".to_owned(),
                            per_person: false,
                            why: "Reads the notes service.".to_owned(),
                            label: None,
                            help: None,
                            kind: None,
                        }],
                        leaving: Vec::new(),
                        settings: Some(json!({
                            "settings": { "page.size": { "module": "notes", "label": "Notes a page", "scope": "team", "schema": { "type": "number", "default": 20 }, "required": false } },
                            "flags": {}
                        })),
                        connectors: vec![crate::manifest::ConnectorDecl {
                            name: "erp".to_owned(),
                            kind: "http".to_owned(),
                            why: "Reads the orders.".to_owned(),
                            write: false,
                            per_person: false,
                            scopes: Vec::new(),
                        }],
                    },
                )]
                .into(),
                |_| {},
            )
            .unwrap(),
        );
        let (camille, jules) = {
            let members = org.members();
            let camille = members
                .add_person("camille@moreau.fr", Some("Camille"), false, 0)
                .unwrap();
            members.add_to_team(ADMIN_TEAM, &camille).unwrap();
            let jules = members
                .add_person("jules@moreau.fr", Some("Jules"), false, 0)
                .unwrap();
            (camille, jules)
        };
        let shared = OrgAdmin::new(
            Arc::clone(&org),
            &dir,
            vec![AdminApp {
                label: "notes".into(),
                bundle_dir: notes,
            }],
            ByLabel::default(),
        );
        Fixture {
            admin: shared.for_app("admin"),
            dir,
            org,
            camille,
            jules,
        }
    }

    #[test]
    fn an_admin_sets_a_secret_sees_it_set_and_never_reads_it_back() {
        let f = fixture("secrets");
        let before = f
            .admin
            .call("admin.secrets.list", &json!({ "app": "notes" }), &f.camille)
            .unwrap();
        assert_eq!(before["secrets"][0]["name"], "NOTES_KEY");
        assert_eq!(before["secrets"][0]["set"], false);
        f.admin
            .call(
                "admin.secrets.set",
                &json!({ "app": "notes", "name": "NOTES_KEY", "value": "k-123" }),
                &f.camille,
            )
            .unwrap();
        let after = f
            .admin
            .call("admin.secrets.list", &json!({ "app": "notes" }), &f.camille)
            .unwrap();
        assert_eq!(after["secrets"][0]["set"], true);
        assert_eq!(after["secrets"][0]["updated_by"], f.camille.as_str());
        assert!(!after.to_string().contains("k-123"));
        // The host reads it through the Vault.
        let vault = f.org.vault().unwrap();
        assert_eq!(
            vault.get("notes", None, "NOTES_KEY").unwrap().as_deref(),
            Some("k-123")
        );
        // Only a declared secret, and only with `apps.secrets`.
        let unknown = f
            .admin
            .call(
                "admin.secrets.set",
                &json!({ "app": "notes", "name": "OTHER", "value": "x" }),
                &f.camille,
            )
            .unwrap_err();
        assert_eq!(unknown.kind, ErrorKind::PreconditionFailed);
        let member = f
            .admin
            .call(
                "admin.secrets.delete",
                &json!({ "app": "notes", "name": "NOTES_KEY" }),
                &f.jules,
            )
            .unwrap_err();
        assert_eq!(member.kind, ErrorKind::PermissionDenied);
        let deleted = f
            .admin
            .call(
                "admin.secrets.delete",
                &json!({ "app": "notes", "name": "NOTES_KEY" }),
                &f.camille,
            )
            .unwrap();
        assert_eq!(deleted["deleted"], true);
    }

    #[test]
    fn an_admin_gives_a_setting_and_takes_it_back() {
        let f = fixture("settings");
        let call = |op: &str, args: Value, by: &str| f.admin.call(op, &args, by);
        let set = json!({ "app": "notes", "name": "page.size", "to": "everyone", "value": 50 });
        assert_eq!(
            call("admin.settings.set", set.clone(), &f.camille).unwrap(),
            json!({})
        );
        let list = json!({ "app": "notes" });
        let found = call("admin.settings.list", list, &f.camille).unwrap();
        assert_eq!(found["settings"][0]["values"][0]["value"], 50);
        assert_eq!(
            found["settings"][0]["values"][0]["updated_by"],
            f.camille.as_str()
        );

        let member = call("admin.settings.set", set, &f.jules).unwrap_err();
        assert_eq!(member.kind, ErrorKind::PermissionDenied);
        let other = json!({ "app": "notes", "name": "other", "to": "everyone", "value": 1 });
        let unknown = call("admin.settings.set", other, &f.camille).unwrap_err();
        assert_eq!(unknown.kind, ErrorKind::PreconditionFailed);

        let back = json!({ "app": "notes", "name": "page.size", "to": "everyone" });
        for deleted in [true, false] {
            let made = call("admin.settings.delete", back.clone(), &f.camille).unwrap();
            assert_eq!(made, json!({ "deleted": deleted }));
        }
    }

    #[test]
    fn an_admin_connects_an_app_and_the_proof_is_never_read_back() {
        let f = fixture("connectors");
        let call = |op: &str, args: Value, by: &str| f.admin.call(op, &args, by);
        let app = json!({ "app": "notes" });
        let set = |url: &str, name: &str| json!({ "app": "notes", "name": name, "url": url, "auth": { "kind": "bearer", "token": "t-123" } });
        let before = call("admin.connectors.list", app.clone(), &f.camille).unwrap();
        assert_eq!(before["connectors"][0]["connected"], false);

        let url = "https://erp.example.com/api";
        call("admin.connectors.set", set(url, "erp"), &f.camille).unwrap();
        let after = call("admin.connectors.list", app, &f.camille).unwrap();
        let erp = &after["connectors"][0];
        assert_eq!(
            (erp["url"].as_str(), erp["auth"].as_str()),
            (Some(url), Some("bearer"))
        );
        assert_eq!(erp["updated_by"], f.camille.as_str());
        assert!(!after.to_string().contains("t-123"));

        // Only a declared connector, outside the network, and with `apps.secrets`.
        for (url, name) in [
            (url, "crm"),
            ("https://10.0.0.8", "erp"),
            ("http://erp.example.com", "erp"),
        ] {
            let refused = call("admin.connectors.set", set(url, name), &f.camille).unwrap_err();
            assert_eq!(refused.kind, ErrorKind::PreconditionFailed, "{url}");
        }
        let member = call("admin.connectors.set", set(url, "erp"), &f.jules).unwrap_err();
        assert_eq!(member.kind, ErrorKind::PermissionDenied);

        let one = json!({ "app": "notes", "name": "erp" });
        let deleted = call("admin.connectors.delete", one, &f.camille).unwrap();
        assert_eq!(deleted["deleted"], true);
    }

    #[test]
    fn an_admin_invites_makes_a_team_and_gives_it_a_role_in_notes() {
        let f = fixture("roles");
        let invited = f
            .admin
            .call(
                "admin.members.invite",
                &json!({ "email": "Lea@Moreau.fr", "teams": [] }),
                &f.camille,
            )
            .unwrap();
        assert_eq!(invited["invitation"]["email"], "lea@moreau.fr");
        assert_eq!(invited["invitation"]["invited_by"], f.camille.as_str());
        let listed = f
            .admin
            .call("admin.members.list", &json!({}), &f.camille)
            .unwrap();
        assert_eq!(listed["invitations"].as_array().unwrap().len(), 1);
        assert_eq!(listed["people"].as_array().unwrap().len(), 2);

        f.admin
            .call(
                "admin.teams.put",
                &json!({ "id": "sales", "name": "Sales" }),
                &f.camille,
            )
            .unwrap();
        f.admin
            .call(
                "admin.teams.set_member",
                &json!({ "team": "sales", "person": f.jules, "member": true }),
                &f.camille,
            )
            .unwrap();
        f.admin
            .call(
                "admin.apps.set_access",
                &json!({ "app": "notes", "subject": "team:sales", "grant": { "kind": "profile", "profile": "manager" } }),
                &f.camille,
            )
            .unwrap();
        let access = AppAccess::from_manifest(&json!({ "profiles": {
            "reader": { "grants": ["read"] },
            "writer": { "grants": ["read", "write"], "default": true },
            "manager": { "grants": ["read", "write", "delete", "admin"] }
        } }));
        let levels = f.org.members().levels(&f.jules, "notes", &access).unwrap();
        assert!(levels.contains(&"admin".to_owned()), "{levels:?}");

        let apps = f
            .admin
            .call("admin.apps.list", &json!({}), &f.camille)
            .unwrap();
        let notes = &apps["apps"][0];
        assert_eq!(notes["app_id"], "forgeron.notes");
        assert_eq!(notes["name"], "Notes");
        assert_eq!(notes["installed"], false);
        assert_eq!(notes["profiles"][0]["label"], "Manager");
        assert!(
            notes["access"]
                .as_array()
                .unwrap()
                .contains(&json!({ "subject": "team:sales", "grant": { "kind": "profile", "profile": "manager" } })),
            "the sales team holds the manager profile of Notes"
        );
    }

    #[test]
    fn an_admin_takes_back_an_invitation_and_deletes_a_team() {
        let f = fixture("take-back");
        let call = |op: &str, args: Value| f.admin.call(op, &args, &f.camille);
        call("admin.teams.put", json!({ "id": "sales", "name": "Sales" })).unwrap();
        call(
            "admin.apps.set_access",
            json!({ "app": "notes", "subject": "team:sales", "grant": { "kind": "all" } }),
        )
        .unwrap();
        let invited = call(
            "admin.members.invite",
            json!({ "email": "lea@moreau.fr", "teams": ["sales"] }),
        )
        .unwrap();
        for built_in in ["admin", "developer"] {
            assert!(call("admin.teams.delete", json!({ "id": built_in })).is_err());
        }
        call("admin.teams.delete", json!({ "id": "sales" })).unwrap();
        let apps = call("admin.apps.list", json!({})).unwrap();
        assert!(
            !apps.to_string().contains("team:sales"),
            "the deleted team opens nothing"
        );

        // The renewed invitation leaves the deleted team out, and the first one is gone.
        let first = json!({ "invitation": invited["invitation"]["id"] });
        let renewed = call("admin.members.renew_invitation", first.clone()).unwrap();
        assert_eq!(renewed["invitation"]["teams"], json!([]));
        assert!(call("admin.members.cancel_invitation", first).is_err());
        let second = json!({ "invitation": renewed["invitation"]["id"] });
        call("admin.members.cancel_invitation", second).unwrap();
        let listed = call("admin.members.list", json!({})).unwrap();
        assert_eq!(listed["invitations"], json!([]));
        assert_eq!(listed["people"][0]["last_seen_at"], Value::Null);
    }

    #[test]
    fn one_person_gets_a_role_until_a_time() {
        let f = fixture("one-person");
        let subject = format!("person:{}", f.jules);
        let give = |subject: &str, until: &str| {
            f.admin.call(
                "admin.apps.set_access",
                &json!({ "app": "notes", "subject": subject, "until": until, "grant": { "kind": "profile", "profile": "manager" } }),
                &f.camille,
            )
        };
        give(&subject, "2999-01-01T00:00:00Z").unwrap();
        let apps = f
            .admin
            .call("admin.apps.list", &json!({}), &f.camille)
            .unwrap();
        assert!(
            apps["apps"][0]["access"]
                .as_array()
                .unwrap()
                .iter()
                .any(|line| line["subject"] == subject.as_str()
                    && line["until"] == "2999-01-01T00:00:00Z"),
            "Jules has the role until the time it was given for"
        );
        assert!(give(&subject, "2020-01-01T00:00:00Z").is_err());
        assert!(give("person:per_nobody", "2999-01-01T00:00:00Z").is_err());
    }

    #[test]
    fn a_member_without_the_rights_is_refused() {
        let f = fixture("rights");
        let error = f
            .admin
            .call("admin.members.list", &json!({}), &f.jules)
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::PermissionDenied);
        assert!(error.message.contains("members.read"), "{}", error.message);
    }

    #[test]
    fn a_role_the_app_does_not_declare_is_refused() {
        let f = fixture("unknown-role");
        let error = f
            .admin
            .call(
                "admin.apps.set_access",
                &json!({ "app": "notes", "subject": "everyone", "grant": { "kind": "profile", "profile": "owner" } }),
                &f.camille,
            )
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::PreconditionFailed);
    }

    #[test]
    fn the_last_admin_stays() {
        let f = fixture("last-admin");
        let off = f.admin.call(
            "admin.teams.set_member",
            &json!({ "team": "admin", "person": f.camille, "member": false }),
            &f.camille,
        );
        assert_eq!(off.unwrap_err().kind, ErrorKind::PreconditionFailed);
        let disabled = f.admin.call(
            "admin.members.set_disabled",
            &json!({ "person": f.camille, "disabled": true }),
            &f.camille,
        );
        assert_eq!(disabled.unwrap_err().kind, ErrorKind::PreconditionFailed);
        f.admin
            .call(
                "admin.members.set_disabled",
                &json!({ "person": f.jules, "disabled": true }),
                &f.camille,
            )
            .unwrap();
    }

    #[test]
    fn a_person_puts_others_only_in_teams_whose_permissions_they_hold() {
        let f = fixture("escalation");
        {
            let members = f.org.members();
            members.put_team("hr", "HR").unwrap();
            members
                .set_team_permissions(&f.camille, "hr", &["members.write", "teams.write"])
                .unwrap();
            members.add_to_team("hr", &f.jules).unwrap();
        }
        let join = |team: &str| {
            f.admin.call(
                "admin.teams.set_member",
                &json!({ "team": team, "person": f.jules, "member": true }),
                &f.jules,
            )
        };
        assert_eq!(join("admin").unwrap_err().kind, ErrorKind::PermissionDenied);
        join("hr").unwrap();
        let invite = |team: &str| {
            f.admin.call(
                "admin.members.invite",
                &json!({ "email": "zoe@moreau.fr", "teams": [team] }),
                &f.jules,
            )
        };
        assert_eq!(
            invite("admin").unwrap_err().kind,
            ErrorKind::PermissionDenied
        );
        invite("hr").unwrap();
    }

    #[test]
    fn a_not_installed_app_has_no_versions() {
        let f = fixture("versions");
        let error = f
            .admin
            .call(
                "admin.apps.versions",
                &json!({ "app": "notes" }),
                &f.camille,
            )
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::PreconditionFailed);
    }

    #[test]
    fn a_time_without_milliseconds_is_where_it_belongs() {
        let events: Vec<Value> = ["05Z", "05.400Z", "05.400Z", "06Z"]
            .iter()
            .zip(1..)
            .map(|(s, seq)| json!({ "seq": seq, "at": format!("2026-12-25T08:23:{s}") }))
            .collect();
        let seqs = |before| -> Vec<u64> {
            let found = newest_first(events.clone(), before);
            found.iter().map(|e| e["seq"].as_u64().unwrap()).collect()
        };
        assert_eq!(seqs(None), [4, 3, 2, 1]);
        assert_eq!(seqs(Some("2026-12-25T08:23:05.400Z")), [1]);
    }

    #[test]
    fn the_audit_of_every_app_filters_by_person_app_and_decision() {
        let f = fixture("audit");
        let data = f.dir.join("apps").join("notes").join("data");
        let tickets = Arc::new(sf_host::TicketBook::with([
            (
                "tkt_c".to_owned(),
                sf_core::host::Actor::User(f.camille.clone()),
            ),
            (
                "tkt_j".to_owned(),
                sf_core::host::Actor::User(f.jules.clone()),
            ),
        ]));
        let setup = sf_host::Setup {
            app_id: "forgeron.notes".into(),
            app_version: "1.0.0".into(),
            host_version: "test".into(),
            resources: Vec::new(),
            agreements: Vec::new(),
            secrets: BTreeMap::new(),
            vault: None,
            grants: vec!["directory.members.read".into()],
            people: sf_host::People::Local,
            integrity: sf_host::Integrity::Development,
            network: Vec::new(),
            clock: sf_host::Clock::System,
        };
        let (host, _) =
            sf_host::Host::open(setup, &sf_host::Storage::Folder(data), tickets, None).unwrap();
        for ticket in ["tkt_c", "tkt_j", "tkt_j"] {
            let call = json!({ "op": "people.get", "resource": null, "args": { "ids": ["x"] }, "ctx": { "request_id": "req_1", "ticket": ticket } });
            host.call(&call, true).unwrap();
        }
        let call = json!({ "op": "email.send", "resource": null, "args": { "to": [{ "email": "a@b.c" }], "subject": "s", "text": "t" }, "ctx": { "request_id": "req_2", "ticket": "tkt_j" } });
        host.call(&call, true).unwrap_err();
        let search = |args: Value| {
            f.admin
                .call("admin.audit.search", &args, &f.camille)
                .unwrap()
        };
        let all = search(json!({ "app": "notes" }));
        assert_eq!(all["events"].as_array().unwrap().len(), 4);
        let of_jules = search(json!({ "person": f.jules }));
        assert_eq!(of_jules["events"].as_array().unwrap().len(), 3);
        let denied = search(json!({ "person": f.jules, "decision": "deny" }));
        assert_eq!(denied["events"][0]["op"], "email.send");
        let page = search(json!({ "limit": 1 }));
        assert_eq!(page["more"], true);
        assert_eq!(page["events"][0]["seq"], 3, "newest first");
    }

    #[test]
    fn a_waiting_version_shows_what_is_new_and_what_is_widened() {
        let live: BTreeMap<String, Value> = [
            ("mcp.expose".to_owned(), json!({ "level": "sensitive" })),
            (
                "network.fetch".to_owned(),
                json!({ "level": "sensitive", "targets": ["a.fr"] }),
            ),
        ]
        .into();
        let next: BTreeMap<String, Value> = [
            (
                "email.send".to_owned(),
                json!({ "level": "sensitive", "why": "Mail a note" }),
            ),
            ("mcp.expose".to_owned(), json!({ "level": "sensitive" })),
            (
                "network.fetch".to_owned(),
                json!({ "level": "sensitive", "targets": ["a.fr", "b.fr"] }),
            ),
        ]
        .into();
        let changes = permission_changes(&live, &next);
        let change = |n: usize| changes[n]["change"].as_str().unwrap().to_owned();
        assert_eq!(changes[0]["permission"], "email.send");
        assert_eq!(change(0), "new");
        assert_eq!(changes[0]["why"], "Mail a note");
        assert_eq!(change(1), "same");
        assert_eq!(change(2), "widened");
    }

    #[test]
    fn a_refusal_keeps_its_code_and_details() {
        let mut refusal = Refusal::new("SF7009", "No version is waiting for an approval.");
        refusal.details.push("one".into());
        let error = install_refusal(&refusal);
        assert_eq!(error.kind, ErrorKind::PreconditionFailed);
        assert!(
            error.message.starts_with("SF7009 No version"),
            "{}",
            error.message
        );
        assert!(error.message.ends_with("- one"));
    }
}
