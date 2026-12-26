//! Runs the computes of an app (`compute()`) in the boxes of `sf-compute`: its files go in, its
//! results come out once the job ended well. An installed app has its jobs under gVisor; in
//! development, they run with the Docker of the machine.

use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use serde_json::Value;
use sf_compute::{Boxes, Ended, Job, Size, Tools};
use sf_core::host::{ErrorKind, HostError};
use sf_host::{Compute, Host, Integrity, LeasedCompute};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::dev::{DevEvent, Sink};

/// How often what is due is looked for.
const TICK: Duration = Duration::from_millis(500);
/// Jobs of one app side by side, at most.
const PARALLEL: usize = 4;
/// The last lines of a failed script that the server's own log shows.
const LOG_LINES: usize = 12;
/// The largest `output.json`: beyond, a job leaves a file.
const OUTPUT_BYTES: u64 = sf_core::host::limits::STEP_VALUE_BYTES as u64;

/// The processors of this machine, in halves, shared by the jobs of every app.
static HALVES: LazyLock<(Arc<Semaphore>, u32)> = LazyLock::new(|| {
    let cpus = std::thread::available_parallelism().map_or(1, std::num::NonZero::get);
    let halves = u32::try_from(cpus * 2).unwrap_or(2);
    (Arc::new(Semaphore::new(halves as usize)), halves)
});

/// The boxes of the app whose data is in `data`.
fn boxes_of(data: &Path, integrity: Integrity) -> Boxes {
    Boxes::new(data, integrity != Integrity::Development)
}

/// Whether this machine runs what an app asks for, before it is installed.
///
/// # Errors
/// What is missing, in words.
pub(crate) async fn check(data: &Path, integrity: Integrity) -> Result<(), String> {
    boxes_of(data, integrity)
        .check()
        .await
        .map_err(|missing| missing.to_string())
}

/// Does what the workflows of an app ask for, until it is dropped: what is in hand then starts
/// again with the next one.
pub(crate) async fn computes_loop(host: Arc<Host>, sink: Sink) {
    if host.computes().is_empty() {
        return;
    }
    let warn = |message: String| sink(DevEvent::Warning { message });
    let boxes = Arc::new(boxes_of(host.computes_in(), host.integrity()));
    let folder = host.computes_in().join("compute");
    // What the last server left.
    boxes.sweep().await;
    let _cleared = std::fs::remove_dir_all(&folder);
    if let Err(error) = tokio::task::block_in_place(|| host.reclaim_computes()) {
        warn(error.to_string());
    }
    // Ready before the first job, when it can be.
    for compute in host.computes().values() {
        if let Some(tools) = Tools::parse(&compute.tools)
            && let Err(missing) = boxes.prepare(tools).await
        {
            warn(missing.to_string());
            break;
        }
    }
    let mut told = String::new();
    let mut in_hand = JoinSet::new();
    loop {
        tokio::time::sleep(TICK).await;
        while in_hand.try_join_next().is_some() {}
        let room = PARALLEL.saturating_sub(in_hand.len());
        if room == 0 {
            continue;
        }
        let leased = match tokio::task::block_in_place(|| host.lease_computes(room)) {
            Ok(leased) => leased,
            // The same trouble at each tick is told once.
            Err(error) => {
                if told != error.message {
                    warn(error.to_string());
                    told = error.message;
                }
                continue;
            }
        };
        for one in leased {
            let work = OneJob {
                host: Arc::clone(&host),
                boxes: Arc::clone(&boxes),
                folder: folder.clone(),
                sink: Arc::clone(&sink),
            };
            in_hand.spawn(async move { work.run(&one).await });
        }
    }
}

struct OneJob {
    host: Arc<Host>,
    boxes: Arc<Boxes>,
    folder: PathBuf,
    sink: Sink,
}

/// How a try ended, for the host.
enum Try {
    Over,
    Failed { why: String, log: String },
    Broken(String),
}

impl OneJob {
    async fn run(&self, one: &LeasedCompute) {
        let ended = self.attempt(one).await;
        let kept = tokio::task::block_in_place(|| match &ended {
            Try::Over => Ok(None),
            Try::Failed { why, log } => self.host.fail_compute(one, why, log).map(|()| None),
            Try::Broken(why) => self.host.retry_compute(one, why),
        });
        let error = match (ended, kept) {
            (Try::Over, Ok(_)) => None,
            (Try::Broken(why), Ok(Some(wait))) => Some(format!("{why} (tried again in {wait} s)")),
            (Try::Failed { why, log }, Ok(_)) => Some(with_end(why, &log)),
            (Try::Broken(why), Ok(_)) => Some(why),
            (_, Err(error)) => Some(error.to_string()),
        };
        (self.sink)(DevEvent::Fired {
            source: "compute",
            name: one.name.clone(),
            run_id: one.run.clone(),
            ok: error.is_none(),
            error,
        });
    }

    async fn attempt(&self, one: &LeasedCompute) -> Try {
        let failed = |why: String| Try::Failed {
            why,
            log: String::new(),
        };
        let Some(compute) = self.host.computes().get(&one.name) else {
            return failed("this version of the app no longer has this compute".to_owned());
        };
        let (Some(tools), Some(size)) = (Tools::parse(&compute.tools), Size::parse(&compute.size))
        else {
            return failed(format!("this server has no `{}` box", compute.tools));
        };
        // A machine smaller than the job runs it alone.
        let (halves, all) = &*HALVES;
        let Ok(_turn) = halves.acquire_many(size.half_cpus().min(*all)).await else {
            return Try::Broken("the server stops".to_owned());
        };
        let folder = match Folder::new(&self.folder, one) {
            Ok(folder) => folder,
            Err(error) => return Try::Broken(error.to_string()),
        };
        if let Err(error) = tokio::task::block_in_place(|| self.fill(&folder.0, one)) {
            return of_host(error);
        }
        let from = Instant::now();
        let job = Job {
            tools,
            size,
            timeout: Duration::from_secs(compute.timeout_seconds),
            work: &folder.0,
            script: &compute.script,
        };
        let wanted = || tokio::task::block_in_place(|| self.host.wants_compute(one));
        let ended = self.boxes.run(&job, wanted).await;
        let seconds = from.elapsed().as_secs() + 1;
        tokio::task::block_in_place(|| {
            self.host
                .compute_took(i64::try_from(seconds).unwrap_or(i64::MAX));
            match ended {
                Ended::Done => self.take(&folder.0, one, compute),
                Ended::Failed { why, log } => Try::Failed { why, log },
                Ended::Unwanted => Try::Over,
                Ended::Broken(why) => Try::Broken(why),
            }
        })
    }

    /// Puts in the folder what the job starts with.
    fn fill(&self, folder: &Path, one: &LeasedCompute) -> Result<(), HostError> {
        for (name, key) in &one.files {
            self.host.copy_file_to(key, &folder.join(name))?;
        }
        std::fs::write(folder.join("input.json"), one.input.to_string())
            .map_err(|e| HostError::new(ErrorKind::Internal, e.to_string()))
    }

    /// Takes from the folder what the job left.
    fn take(&self, folder: &Path, one: &LeasedCompute, compute: &Compute) -> Try {
        let failed = |why: String| Try::Failed {
            why,
            log: String::new(),
        };
        let output = match output_of(folder) {
            Ok(output) => output,
            Err(why) => return failed(why),
        };
        let mut left = Vec::new();
        for name in &compute.outputs {
            match sf_compute::open_output(folder, name) {
                Ok((file, _)) => left.push((name.clone(), file)),
                Err(error) => return failed(error.to_string()),
            }
        }
        match self.host.end_compute(one, &output, left) {
            Ok(()) => Try::Over,
            Err(error) => of_host(error),
        }
    }
}

/// What the job wrote in `output.json`; null without one.
fn output_of(folder: &Path) -> Result<Value, String> {
    use std::io::Read as _;
    let (file, size) = match sf_compute::open_output(folder, "output.json") {
        Ok(found) => found,
        Err(sf_compute::OutputError::Absent(_)) => return Ok(Value::Null),
        Err(error) => return Err(error.to_string()),
    };
    if size > OUTPUT_BYTES {
        return Err(format!(
            "`output.json` holds at most {OUTPUT_BYTES} bytes: leave the rest in a file of `outputs`"
        ));
    }
    let mut text = String::new();
    file.take(OUTPUT_BYTES)
        .read_to_string(&mut text)
        .map_err(|e| format!("`output.json` cannot be read: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("`output.json` is not JSON: {e}"))
}

/// Why a script failed, with the last lines it wrote: where in it, for the developer who reads
/// this server's log. The workflow has all of the log.
fn with_end(why: String, log: &str) -> String {
    let lines: Vec<&str> = log.lines().filter(|line| !line.trim().is_empty()).collect();
    let end = lines.get(lines.len().saturating_sub(LOG_LINES)..);
    match end {
        // One line says no more than `why`, which is made from it.
        Some(end) if end.len() > 1 => format!("{why}\n{}", end.join("\n")),
        _ => why,
    }
}

/// What the app asked wrongly fails the compute; what the machine failed is tried again.
fn of_host(error: HostError) -> Try {
    match error.kind {
        ErrorKind::Internal | ErrorKind::Unavailable => Try::Broken(error.message),
        _ => Try::Failed {
            why: error.message,
            log: String::new(),
        },
    }
}

/// The folder of one try, gone with it.
struct Folder(PathBuf);

impl Folder {
    fn new(under: &Path, one: &LeasedCompute) -> std::io::Result<Self> {
        use sha2::Digest as _;
        let id = sha2::Sha256::digest(format!("{}\n{}\n{}", one.run, one.step, one.attempt));
        let name: String = id.iter().take(16).map(|b| format!("{b:02x}")).collect();
        std::fs::create_dir_all(under)?;
        let path = under.canonicalize()?.join(name);
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _gone = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::json;
    use sf_core::host::ResourceKind;
    use sf_host::{Clock, People, Resource, Setup, Storage, TicketBook};

    use super::*;

    #[test]
    fn a_failure_shows_the_end_of_what_the_script_wrote() {
        assert_eq!(
            with_end("ValueError: no".to_owned(), "ValueError: no\n"),
            "ValueError: no"
        );
        assert_eq!(
            with_end("ValueError: no".to_owned(), "line 3\n\nValueError: no\n"),
            "ValueError: no\nline 3\nValueError: no"
        );
        let long = "x\n".repeat(LOG_LINES * 2);
        assert_eq!(
            with_end("no".to_owned(), &long).lines().count(),
            LOG_LINES + 1
        );
    }

    fn host(folder: &Path) -> Host {
        let setup = Setup {
            app_id: "lea.sales".into(),
            app_version: "0.1.0".into(),
            host_version: "test".into(),
            resources: vec![
                Resource::new(ResourceKind::Database, "main"),
                Resource::new(ResourceKind::Job, "forecast"),
            ],
            agreements: Vec::new(),
            secrets: BTreeMap::new(),
            grants: vec!["jobs.background".into(), "compute.run".into()],
            people: People::Local,
            integrity: Integrity::Development,
            clock: Clock::Fixed("2026-12-25T09:00:00Z".into()),
            network: Vec::new(),
            vault: None,
        };
        let tickets = Arc::new(TicketBook::new());
        let mut host = Host::open(setup, &Storage::Folder(folder.into()), tickets, None)
            .unwrap()
            .0;
        std::fs::write(
            folder.join("twice.py"),
            "import json\nn = json.load(open('input.json'))['n']\nif n < 0: raise ValueError('n is negative')\njson.dump({'n': n * 2}, open('output.json', 'w'))",
        )
        .unwrap();
        let compute: Compute = serde_json::from_value(json!({
            "tools": "python", "script": folder.join("twice.py"), "size": "small",
            "timeoutSeconds": 60, "outputs": [],
        }))
        .unwrap();
        host.serve_computes([("sales.twice".to_owned(), compute)].into(), folder);
        host
    }

    /// Starts a run that waits for the compute, and gives the step's value once it is woken.
    async fn twice(host: &Host, run: &str, n: i64) -> Value {
        let batch = |work: Value| {
            let args = json!({ "statements": [], "work": work });
            host.call(
                &json!({ "op": "database.batch", "resource": "main", "args": args }),
                true,
            )
            .unwrap()
        };
        batch(
            json!({ "start": [{ "id": run, "kind": "workflow", "name": "forecast", "input": {} }] }),
        );
        let leased = host.lease_runs().unwrap().remove(0);
        batch(json!({
            "run": { "id": run, "attempt": leased.attempt },
            "waits": [{ "step": "twice", "compute": { "name": "sales.twice", "input": { "n": n }, "files": {}, "save": {},
            } }],
            "park": true,
        }));
        for _ in 0..60 {
            tokio::time::sleep(TICK).await;
            if let Some(woken) = host.lease_runs().unwrap().pop() {
                return woken.steps[0]["value"].clone();
            }
        }
        panic!("the compute did not end");
    }

    /// `cargo test -p sf-serve -- --ignored`: it builds the box from the Internet the first time.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs Docker"]
    async fn the_loop_answers_the_runs_that_wait() {
        let folder = tempfile::tempdir().unwrap();
        let host = Arc::new(host(folder.path()));
        let (told, mut heard) = tokio::sync::mpsc::unbounded_channel();
        let sink: Sink = Arc::new(move |event| match event {
            DevEvent::Fired { error, .. } => drop(told.send(error)),
            DevEvent::Warning { message } => drop(told.send(Some(message))),
            _ => {}
        });
        let serving = tokio::spawn(computes_loop(Arc::clone(&host), sink));

        assert_eq!(
            twice(&host, "wf_1", 21).await,
            json!({ "status": "done", "output": { "n": 42 }, "files": {} })
        );
        assert_eq!(heard.recv().await, Some(None));
        let failed = twice(&host, "wf_2", -1).await;
        assert_eq!(failed["status"], "failed");
        assert_eq!(failed["error"], "ValueError: n is negative");
        let error = heard.recv().await.flatten().unwrap();
        assert!(error.contains("line 3"), "{error}");
        // Nothing stays of a job.
        assert_eq!(
            std::fs::read_dir(folder.path().join("compute"))
                .unwrap()
                .count(),
            0
        );
        serving.abort();
    }
}
