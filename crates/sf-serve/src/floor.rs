//! The installed apps of a server, which come and go while it runs: adding one makes it known at
//! once to the front door, the MCP address, the Administration, the metrics and the
//! certificates; removing one takes it from all of them.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::access::ADMIN_TEAM;
use sf_front::{ByLabel, Front};
use tokio::sync::{Mutex, Notify};

use crate::dev::{DevError, DevEvent};
use crate::install::{self, Ground, LiveApp};
use crate::mcp::McpApp;
use crate::removed::{self, Removed};
use crate::serve::{AppConfig, AppSlot, ServeError, ServeEvent, check_label};
use crate::sign_in::Org;

/// Who shares the server's apps.
#[derive(Clone, Default)]
pub(crate) struct Known {
    pub fronts: ByLabel<Arc<Front>>,
    pub mcp: ByLabel<McpApp>,
    pub slots: ByLabel<AppSlot>,
    pub installed: ByLabel<Arc<LiveApp>>,
    /// Told when an address comes: its certificate is asked for.
    pub changed: Arc<Notify>,
}

/// Why a removed app was not put back.
#[derive(Debug, thiserror::Error)]
pub(crate) enum PutBackError {
    #[error("another app has its address: remove that one first")]
    Taken,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Boot(Box<DevError>),
}

pub(crate) struct Floor {
    ground: Ground,
    known: Known,
    pub installed: ByLabel<Arc<LiveApp>>,
    /// The apps that never sleep, by label.
    always_on: BTreeSet<String>,
    /// One app comes or goes at a time.
    turn: Mutex<()>,
}

impl Floor {
    pub(crate) fn new(ground: Ground, known: Known, always_on: BTreeSet<String>) -> Self {
        Self {
            ground,
            installed: known.installed.clone(),
            known,
            always_on,
            turn: Mutex::new(()),
        }
    }

    pub(crate) fn org(&self) -> Option<Arc<Org>> {
        self.ground.org.clone()
    }

    fn home(&self, label: &str) -> PathBuf {
        self.ground.state_dir.join("apps").join(label)
    }

    /// The labels installed before, read from the state folder.
    pub(crate) fn found(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(self.ground.state_dir.join("apps")) else {
            return Vec::new();
        };
        let mut labels: Vec<String> = entries
            .filter_map(Result::ok)
            .filter(|e| e.path().join("install").join("state.json").is_file())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        labels.sort();
        labels
    }

    /// The app of `spec`, booted and known to every part of the server.
    pub(crate) fn boot(&self, spec: &AppConfig) -> Result<Arc<LiveApp>, DevError> {
        let (live, front) = install::boot(&self.ground, spec)?;
        let label = spec.name.as_str();
        let current = Arc::clone(&live);
        self.known.mcp.insert(
            label,
            McpApp {
                front: Arc::clone(&front),
                host: Arc::new(move || current.current_host()),
            },
        );
        self.known
            .slots
            .insert(label, AppSlot::Installed(Arc::clone(&live)));
        self.known.installed.insert(label, Arc::clone(&live));
        self.known.fronts.insert(label, front);
        Ok(live)
    }

    fn spec(&self, label: &str) -> AppConfig {
        AppConfig {
            name: label.to_owned(),
            bundle_dir: PathBuf::new(),
            secrets: std::collections::BTreeMap::new(),
            always_on: self.always_on.contains(label),
        }
    }

    /// The app at `label`, made when there is none; whether it was made.
    pub(crate) async fn open(&self, label: &str) -> Result<(Arc<LiveApp>, bool), ServeError> {
        let _turn = self.turn.lock().await;
        if let Some(app) = self.installed.get(label) {
            return Ok((app, false));
        }
        check_label(label)?;
        let spec = self.spec(label);
        let live =
            tokio::task::block_in_place(|| self.boot(&spec)).map_err(|source| ServeError::App {
                app: label.to_owned(),
                source: Box::new(source),
            })?;
        Ok((live, true))
    }

    /// An app may have a new version: its addresses are worth a certificate.
    pub(crate) fn settled(&self) {
        self.known.changed.notify_one();
    }

    async fn forget(&self, label: &str) {
        let live = self.known.installed.remove(label);
        let _gone = (
            self.known.fronts.remove(label),
            self.known.mcp.remove(label),
            self.known.slots.remove(label),
        );
        self.ground.bridges.remove(label);
        if let Some(org) = &self.ground.org {
            org.forget_app(label);
        }
        if let Some(live) = live {
            live.stop(std::time::Duration::from_secs(3)).await;
            tokio::task::block_in_place(|| live.forget_pause());
        }
    }

    /// Undoes [`Floor::open`] for an app whose first version was refused.
    pub(crate) async fn discard(&self, label: &str) {
        let _turn = self.turn.lock().await;
        self.forget(label).await;
        let home = self.home(label);
        if let Err(error) = std::fs::remove_dir_all(&home) {
            (self.ground.sink)(ServeEvent::App {
                app: label.to_owned(),
                event: DevEvent::Warning {
                    message: format!("cannot remove {}: {error}", home.display()),
                },
            });
        }
    }

    /// The apps removed that can still be put back.
    pub(crate) fn removed(&self) -> std::io::Result<Vec<Removed>> {
        removed::list(&self.ground.state_dir)
    }

    /// Takes an app off the server and sets its folder aside, where nothing reads it, for `days`
    /// days; `0` erases it now. Of an app already removed, changes how long it waits. `None` when
    /// there is no such app.
    pub(crate) async fn remove(
        &self,
        label: &str,
        days: Option<u16>,
    ) -> std::io::Result<Option<Removed>> {
        let _turn = self.turn.lock().await;
        let state = &self.ground.state_dir;
        let one = if self.installed.get(label).is_some() {
            self.forget(label).await;
            Some(removed::set_aside(state, label, &self.home(label), days)?)
        } else {
            let mut last = self.removed()?.into_iter().rfind(|r| r.app == label);
            if let (Some(one), Some(days)) = (&mut last, days) {
                removed::keep(one, days)?;
            }
            last
        };
        if let (Some(one), Some(0)) = (&one, days) {
            self.erase(one)?;
        }
        Ok(one)
    }

    /// Puts the app last removed from `label` back, as it was; `None` when there is none.
    pub(crate) async fn put_back(&self, label: &str) -> Result<Option<Removed>, PutBackError> {
        let _turn = self.turn.lock().await;
        let Some(one) = self.removed()?.into_iter().rfind(|r| r.app == label) else {
            return Ok(None);
        };
        let home = self.home(label);
        if home.exists() {
            return Err(PutBackError::Taken);
        }
        removed::put_back(&one, &home)?;
        let spec = self.spec(label);
        if let Err(source) = tokio::task::block_in_place(|| self.boot(&spec)) {
            self.forget(label).await;
            std::fs::rename(&home, &one.folder)?;
            return Err(PutBackError::Boot(Box::new(source)));
        }
        self.settled();
        Ok(Some(one))
    }

    /// What each app answers about a person, by label, and those that could not, with why. A
    /// removed one is not asked.
    async fn ask_apps(&self, person: &str, ask: &str) -> std::io::Result<(Value, Vec<Value>)> {
        let mut unable: Vec<Value> = Vec::new();
        for one in self.removed()? {
            let why = "it is removed, and its data waits: put it back or erase it";
            unable.push(json!({ "app": one.app, "why": why }));
        }
        let mut apps = serde_json::Map::new();
        for label in self.found() {
            let answer = match self.installed.get(&label) {
                Some(app) => app.ask_person(person, ask).await,
                None => Err("it does not run".to_owned()),
            };
            match answer {
                Ok(answer) => {
                    apps.insert(label, answer);
                }
                Err(why) => unable.push(json!({ "app": label, "why": why })),
            }
        }
        Ok((Value::Object(apps), unable))
    }

    /// The copy of all that is held of a person, by id or address; `None` when unknown.
    pub(crate) async fn export_person(&self, who: &str) -> std::io::Result<Option<Value>> {
        let Some((org, person)) = self.who(who)? else {
            return Ok(None);
        };
        let (apps, unable) = self.ask_apps(&person.id, "export").await?;
        let copy = org.members().person_copy(&person.id);
        let copy = copy.map_err(std::io::Error::other)?;
        Ok(Some(
            json!({ "person": copy, "apps": apps, "unable": unable }),
        ))
    }

    /// Erases a person for good, by id or address: in each app, then in the Organization. They are
    /// shut out first. While an app was unable to, the Organization keeps who they are, so that it
    /// can be asked again; `force` goes on without it. `plan`: says what that would do, and does
    /// nothing. `Err` inside: why it is refused.
    pub(crate) async fn erase_person(
        &self,
        who: &str,
        plan: bool,
        force: bool,
    ) -> std::io::Result<Option<Result<Value, String>>> {
        let _turn = self.turn.lock().await;
        let Some((org, person)) = self.who(who)? else {
            return Ok(None);
        };
        let id = person.id.as_str();
        let failed = std::io::Error::other::<sf_members::MemberError>;
        let admins: Vec<String> = org
            .members()
            .people()
            .map_err(failed)?
            .into_iter()
            .filter(|p| !p.disabled && p.teams.iter().any(|t| t == ADMIN_TEAM))
            .map(|p| p.id)
            .collect();
        if admins == [id] {
            return Ok(Some(Err(format!(
                "{} is the only admin: name another one first.",
                person.email
            ))));
        }
        if !plan {
            org.members().set_disabled(id, true).map_err(failed)?;
        }
        let ask = if plan { "plan" } else { "erase" };
        let (apps, unable) = self.ask_apps(id, ask).await?;
        let erased = !plan && (unable.is_empty() || force);
        if erased {
            let state = &self.ground.state_dir;
            removed::person_erased(state, id)?;
            org.vault()
                .and_then(|vault| vault.forget_person(id))
                .map_err(std::io::Error::other)?;
            crate::smtp::unblock(state, &person.email).map_err(std::io::Error::other)?;
            org.members().forget_person(id).map_err(failed)?;
        }
        Ok(Some(Ok(json!({
            "person": { "id": person.id, "email": person.email, "name": person.name },
            "apps": apps, "unable": unable, "erased": erased,
        }))))
    }

    /// The person of an id or an address; `None` when unknown, or when the server has no members.
    fn who(&self, who: &str) -> std::io::Result<Option<(Arc<Org>, sf_members::PersonRow)>> {
        let Some(org) = self.org() else {
            return Ok(None);
        };
        let found = org.members().find_person(who);
        let found = found.map_err(std::io::Error::other)?;
        Ok(found.map(|person| (org, person)))
    }

    /// Erases a removed app for good, with who had access to it and its secrets, unless its
    /// address has an app again, or an older one that waits.
    fn erase(&self, one: &Removed) -> std::io::Result<()> {
        removed::erase(&self.ground.state_dir, one)?;
        if self.home(&one.app).exists() || self.removed()?.iter().any(|r| r.app == one.app) {
            return Ok(());
        }
        if let Some(org) = &self.ground.org {
            org.members()
                .forget_app(&one.app)
                .map_err(std::io::Error::other)?;
            org.vault()
                .and_then(|vault| vault.forget_app(&one.app))
                .map_err(std::io::Error::other)?;
        }
        Ok(())
    }

    /// Each hour: the removed apps whose time is over go. One that fails is tried again.
    pub(crate) async fn erase_removed(self: Arc<Self>) {
        loop {
            {
                let _turn = self.turn.lock().await;
                let now = crate::sign_in::now();
                let due = |r: &Removed| r.until.is_some_and(|until| until <= now);
                let all = tokio::task::block_in_place(|| self.removed()).unwrap_or_default();
                for one in all.into_iter().filter(due) {
                    if let Err(error) = tokio::task::block_in_place(|| self.erase(&one)) {
                        (self.ground.sink)(ServeEvent::App {
                            app: one.app,
                            event: DevEvent::Warning {
                                message: format!("cannot erase {}: {error}", one.folder.display()),
                            },
                        });
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
    }
}
