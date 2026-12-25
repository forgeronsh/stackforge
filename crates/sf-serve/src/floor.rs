//! The installed apps of a server, which come and go while it runs: adding one makes it known at
//! once to the front door, the MCP address, the Administration, the metrics and the
//! certificates; removing one takes it from all of them.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use sf_front::{ByLabel, Front};
use tokio::sync::{Mutex, Notify};

use crate::dev::{DevError, DevEvent};
use crate::install::{self, Ground, LiveApp};
use crate::mcp::McpApp;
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

    /// The app at `label`, made when there is none; whether it was made.
    pub(crate) async fn open(&self, label: &str) -> Result<(Arc<LiveApp>, bool), ServeError> {
        let _turn = self.turn.lock().await;
        if let Some(app) = self.installed.get(label) {
            return Ok((app, false));
        }
        check_label(label)?;
        let spec = AppConfig {
            name: label.to_owned(),
            bundle_dir: PathBuf::new(),
            secrets: std::collections::BTreeMap::new(),
            always_on: self.always_on.contains(label),
        };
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

    /// Takes an app off the server and sets its folder aside, where nothing reads it.
    pub(crate) async fn remove(&self, label: &str) -> std::io::Result<PathBuf> {
        let _turn = self.turn.lock().await;
        self.forget(label).await;
        let removed = self.ground.state_dir.join("removed");
        crate::private::folder(&removed)?;
        let kept = removed.join(format!("{label}-{}", crate::sign_in::now()));
        std::fs::rename(self.home(label), &kept)?;
        Ok(kept)
    }
}
