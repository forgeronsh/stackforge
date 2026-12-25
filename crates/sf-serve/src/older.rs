//! The versions of an installed app that came before the live one, for the workflows they started:
//! a run that rests while the app is updated goes on with the new code when it takes the same path
//! to where the run stands, else with the code that had it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::Value;
use sf_front::Lease;
use sf_host::LeasedRun;
use sf_supervisor::slot::{Policy as SlotPolicy, Slot, SlotEvent};
use tokio::task::JoinHandle as Task;

use crate::app::{self, Fence};
use crate::manifest::AppBundle;

/// How long the process of an older version stays without work.
const IDLE: Duration = Duration::from_secs(30);

/// The processes of older versions, by digest; `None` once they are stopped for good.
pub(crate) type Slots = Option<BTreeMap<String, (Arc<Slot>, Task<()>)>>;

/// Refuses a version, by digest, that may not run any more, in words.
pub(crate) type StillGood = Box<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// What starts a version kept beside the live one, on the same host.
pub(crate) struct Older {
    /// The version that serves, by digest.
    pub live: String,
    /// Where the versions are unpacked, each in the folder of its digest.
    pub releases: PathBuf,
    pub fence: Fence,
    pub js_runtime: PathBuf,
    pub launcher: PathBuf,
    pub host_socket: PathBuf,
    pub token: String,
    /// Where people reach the app.
    pub origin: Option<String>,
    pub policy: SlotPolicy,
    pub on_event: Arc<dyn Fn(SlotEvent) + Send + Sync>,
    /// Why a version, by digest, may not run any more: it was revoked since, or it expired.
    pub still_good: StillGood,
    pub slots: Mutex<Slots>,
}

/// The folder of a version among the others: a digest names it, nothing else does.
fn folder_of(releases: &Path, digest: &str) -> Option<PathBuf> {
    let key = digest.strip_prefix("sha256:")?;
    let named = key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit());
    let folder = releases.join(key);
    (named && folder.is_dir()).then_some(folder)
}

impl Older {
    fn slot(&self, digest: &str) -> Result<Arc<Slot>, String> {
        (self.still_good)(digest)?;
        let mut slots = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
        let slots = slots.as_mut().ok_or("the app is being switched")?;
        if let Some((slot, _)) = slots.get(digest) {
            return Ok(Arc::clone(slot));
        }
        let folder = folder_of(&self.releases, digest).ok_or_else(|| {
            format!("this run needs the version {digest} of the app, which is no longer here")
        })?;
        let bundle = AppBundle::read(&folder).map_err(|e| e.to_string())?;
        let sockets = self.host_socket.parent().unwrap_or(Path::new("/"));
        let (_, socket) = app::app_sockets(sockets, "older").map_err(|e| e.to_string())?;
        let launch = app::launch(
            &self.fence,
            &self.js_runtime,
            &self.launcher,
            (&folder, &bundle.entry),
            (&self.host_socket, &socket),
            self.token.clone(),
            self.origin.clone(),
        )
        .map_err(|e| e.to_string())?;
        let mut policy = self.policy.clone();
        policy.idle_stop = Some(policy.idle_stop.map_or(IDLE, |idle| idle.min(IDLE)));
        let on_event = Arc::clone(&self.on_event);
        let slot = Slot::new(launch, socket, policy, move |event| on_event(event));
        let monitor = slot.spawn_monitor();
        slots.insert(digest.to_owned(), (Arc::clone(&slot), monitor));
        Ok(slot)
    }

    /// The process of the version `digest`, started if it is not.
    ///
    /// # Errors
    /// Why it cannot run, in words.
    pub(crate) async fn acquire(&self, digest: &str) -> Result<Lease, String> {
        let slot = self.slot(digest)?;
        let lease = slot.acquire().await.map_err(|e| e.to_string())?;
        Ok(Lease {
            socket: lease.socket().to_path_buf(),
            guard: Some(Box::new(lease)),
        })
    }

    /// Stops them all: the version that serves changes, or the server stops.
    pub(crate) async fn stop(&self, within: Duration) {
        let slots = self
            .slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        for (slot, monitor) in slots.unwrap_or_default().into_values() {
            slot.retire(within).await;
            monitor.abort();
        }
    }
}

/// Whether a version of the app follows the path a run took with another one, from its answer to
/// `run.replay`. `packages/host-core/src/work.ts` says the same.
pub(crate) fn follows(run: &LeasedRun, reply: &Value) -> bool {
    let empty = |field: &str| {
        reply
            .get(field)
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
    };
    if reply.get("state").and_then(Value::as_str) != Some("replayed") || !empty("unknown") {
        return false;
    }
    // Not at rest: it failed, and the new code may be what repairs it.
    let Some(rested) = &run.rested else {
        return true;
    };
    let names = |waits: &[Value]| {
        let mut names: Vec<(String, String)> = waits
            .iter()
            .map(|wait| {
                let text = |field| wait.get(field).and_then(Value::as_str).unwrap_or_default();
                (text("kind").to_owned(), text("name").to_owned())
            })
            .collect();
        names.sort();
        names
    };
    reply
        .get("next")
        .and_then(Value::as_array)
        .is_some_and(|next| names(next) == names(rested))
}

/// The steps a run had when it rested: without what came since.
pub(crate) fn steps_at_rest(run: &LeasedRun) -> Vec<Value> {
    let rested = run.rested.as_deref().unwrap_or_default();
    run.steps
        .iter()
        .filter(|step| {
            !rested
                .iter()
                .any(|wait| wait.get("name") == step.get("name"))
        })
        .cloned()
        .collect()
}
