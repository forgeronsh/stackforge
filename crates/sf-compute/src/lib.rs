//! The boxes where the heavy work of an app runs (`compute()`): one container per job, made for it
//! and thrown away after it. A job has no Internet, no way to the app nor to its data: it finds its
//! files in its folder, `/work`, and what it leaves there is all that comes out. On a server the
//! container runs under gVisor (`runsc`), a kernel of its own between the job and the machine's; a
//! developer's own code, on their machine, runs with the Docker they have.
//!
//! A job cut off leaves nothing: whoever asked for it takes the files only once it ended well.

mod files;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use sha2::{Digest as _, Sha256};
use tokio::io::AsyncReadExt as _;
use tokio::process::Command;
use tokio::sync::Mutex;
use tokio::time::Instant;

pub use files::{OutputError, open_output};

/// The gVisor runtime, as Docker knows it.
pub const RUNTIME: &str = "runsc";
/// The last bytes a job wrote on its error output, kept to say why it failed.
const LOG_BYTES: usize = 8 * 1024;
/// How often a job is looked at: whether it is still wanted, and what it takes on the disk.
const LOOK: Duration = Duration::from_millis(500);
/// How long the box may take to be built, its packages downloaded.
const BUILD_TIME: Duration = Duration::from_mins(20);
/// How long a short command of Docker may take.
const ASK_TIME: Duration = Duration::from_secs(20);
const LABEL: &str = "sh.forgeron.stackforge.compute";

/// What a job finds in its box.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tools {
    /// Python, with numpy, pandas, scipy and openpyxl.
    Python,
}

impl Tools {
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        (name == "python").then_some(Self::Python)
    }

    fn name(self) -> &'static str {
        match self {
            Self::Python => "python",
        }
    }

    /// The files the box is built from.
    fn recipe(self) -> [(&'static str, &'static str); 2] {
        match self {
            Self::Python => [
                ("Dockerfile", include_str!("../python/Dockerfile")),
                (
                    "requirements.txt",
                    include_str!("../python/requirements.txt"),
                ),
            ],
        }
    }

    /// The image, named after what it is built from: another recipe is another image.
    fn image(self) -> String {
        let mut digest = Sha256::new();
        for (name, text) in self.recipe() {
            digest.update(name);
            digest.update([0]);
            digest.update(text);
            digest.update([0]);
        }
        let digest: String = digest
            .finalize()
            .iter()
            .take(8)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        format!("stackforge-compute-{}:{digest}", self.name())
    }
}

/// How much of the machine a job may take, the same as in the cloud.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    Small,
    Medium,
    Large,
}

impl Size {
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "small" => Some(Self::Small),
            "medium" => Some(Self::Medium),
            "large" => Some(Self::Large),
            _ => None,
        }
    }

    /// Processors, in halves.
    #[must_use]
    pub fn half_cpus(self) -> u32 {
        match self {
            Self::Small => 1,
            Self::Medium => 4,
            Self::Large => 8,
        }
    }

    fn memory_gib(self) -> u64 {
        match self {
            Self::Small => 4,
            Self::Medium => 8,
            Self::Large => 12,
        }
    }

    /// What its folder may hold.
    #[must_use]
    pub fn disk_bytes(self) -> u64 {
        1_000_000_000
            * match self {
                Self::Small => 8,
                Self::Medium => 16,
                Self::Large => 20,
            }
    }
}

/// Why no job runs on this machine, with what to do about it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Missing {
    #[error(
        "compute() needs Docker, which does not answer on this machine: {0}. Install it (https://docs.docker.com/engine/install/), start it, and let this account use it"
    )]
    Docker(String),
    #[error(
        "compute() needs gVisor on a server, so that a job never talks to the machine's own kernel: install it (https://gvisor.dev/docs/user_guide/install/), run `runsc install`, then restart Docker"
    )]
    Runtime,
    #[error(
        "compute() needs Docker at an address the apps of this server cannot reach, and `{0}` is a socket that any of them could open, with the whole machine behind it: have Docker listen on 127.0.0.1 with TLS, and set DOCKER_HOST, DOCKER_TLS_VERIFY and DOCKER_CERT_PATH for the server (docs/self-host.md)"
    )]
    Socket(String),
    #[error("the `{0}` box of compute() could not be built: {1}")]
    Box(&'static str, String),
}

/// One job, whose folder is ready: `work` holds its files.
#[derive(Debug, Clone)]
pub struct Job<'a> {
    pub tools: Tools,
    pub size: Size,
    pub timeout: Duration,
    /// The folder the job reads and writes, `/work` for it.
    pub work: &'a Path,
    /// The script of the app, read-only for the job.
    pub script: &'a Path,
}

/// How a job ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ended {
    /// It ended well.
    Done,
    /// It ended badly, by itself or because it took too much: another try would do the same.
    Failed { why: String, log: String },
    /// Nobody wants it any more: it was stopped.
    Unwanted,
    /// The machine failed it, not its code: another try may pass.
    Broken(String),
}

/// The boxes of one server.
pub struct Boxes {
    docker: PathBuf,
    /// Under gVisor; a developer's machine does without.
    isolated: bool,
    /// Tells the jobs of this server from those of another on the same machine.
    server: String,
    /// The boxes known to be there; held while one is built.
    built: Mutex<BTreeMap<Tools, String>>,
}

impl Boxes {
    /// The boxes of the server whose data is in `state`. `isolated`: each job under gVisor.
    #[must_use]
    pub fn new(state: &Path, isolated: bool) -> Self {
        let state = state.canonicalize().unwrap_or_else(|_| state.to_owned());
        let server: String = Sha256::digest(state.as_os_str().as_encoded_bytes())
            .iter()
            .take(8)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Self {
            docker: PathBuf::from("docker"),
            isolated,
            server,
            built: Mutex::default(),
        }
    }

    /// Whether this machine can run jobs.
    ///
    /// # Errors
    /// What is missing.
    pub async fn check(&self) -> Result<(), Missing> {
        if self.isolated {
            // The apps run under the server's account, held to Unix sockets: one of Docker's that
            // the server opens is open to them too, and whoever speaks to Docker is root.
            let address = self
                .ask(&[
                    "context",
                    "inspect",
                    "--format",
                    "{{.Endpoints.docker.Host}}",
                ])
                .await
                .map_err(Missing::Docker)?;
            if on_a_socket(&address) {
                return Err(Missing::Socket(address));
            }
        }
        let runtimes = self
            .ask(&[
                "info",
                "--format",
                "{{range $name, $_ := .Runtimes}}{{$name}} {{end}}",
            ])
            .await
            .map_err(Missing::Docker)?;
        if self.isolated && !runtimes.split_whitespace().any(|name| name == RUNTIME) {
            return Err(Missing::Runtime);
        }
        Ok(())
    }

    /// Builds the box of these tools when this machine does not have it: a few minutes, once.
    ///
    /// # Errors
    /// What is missing, or why it could not be built.
    pub async fn prepare(&self, tools: Tools) -> Result<String, Missing> {
        let mut built = self.built.lock().await;
        if let Some(image) = built.get(&tools) {
            return Ok(image.clone());
        }
        self.check().await?;
        let image = tools.image();
        if self
            .ask(&["image", "inspect", "--format", "{{.Id}}", &image])
            .await
            .is_err()
        {
            self.build(tools, &image)
                .await
                .map_err(|why| Missing::Box(tools.name(), why))?;
        }
        built.insert(tools, image.clone());
        Ok(image)
    }

    async fn build(&self, tools: Tools, image: &str) -> Result<(), String> {
        let folder = files::Scratch::new().map_err(|e| e.to_string())?;
        for (name, text) in tools.recipe() {
            std::fs::write(folder.path().join(name), text).map_err(|e| e.to_string())?;
        }
        let mut command = Command::new(&self.docker);
        command
            .args(["build", "--quiet", "--tag", image])
            .arg(folder.path());
        said(command, BUILD_TIME).await.map(|_| ())
    }

    /// Runs a job to its end. `wanted` is asked now and then: `false` stops it.
    pub async fn run(&self, job: &Job<'_>, wanted: impl Fn() -> bool) -> Ended {
        let image = match self.prepare(job.tools).await {
            Ok(image) => image,
            Err(missing) => return Ended::Broken(missing.to_string()),
        };
        let name = match files::random_name() {
            Ok(name) => format!("stackforge-compute-{name}"),
            Err(error) => return Ended::Broken(error.to_string()),
        };
        let mut command = Command::new(&self.docker);
        command
            .args(self.arguments(job, &image, &name))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => return Ended::Broken(error.to_string()),
        };
        // Dropped before the end (the server stops), the container goes all the same.
        let mut guard = Guard {
            docker: &self.docker,
            name: Some(name.clone()),
        };
        let log = child.stderr.take().map(|from| tokio::spawn(tail(from)));
        let by = Instant::now() + job.timeout;
        let mut stopped = None;
        let status = loop {
            tokio::select! {
                status = child.wait() => break status,
                () = tokio::time::sleep(LOOK), if stopped.is_none() => {}
            }
            if stopped.is_some() {
                continue;
            }
            stopped = if !wanted() {
                Some(Ended::Unwanted)
            } else if Instant::now() >= by {
                Some(failed(format!(
                    "it took more than its {} seconds",
                    job.timeout.as_secs()
                )))
            } else if files::size_of(job.work) > job.size.disk_bytes() {
                Some(failed(format!(
                    "its files take more than {} GB",
                    job.size.disk_bytes() / 1_000_000_000
                )))
            } else {
                None
            };
            if stopped.is_some() {
                let _gone = self.ask(&["rm", "--force", &name]).await;
            }
        };
        let log = match log {
            Some(log) => log.await.unwrap_or_default(),
            None => String::new(),
        };
        // `--rm` cleans up after a container that ended.
        guard.name = None;
        match stopped {
            Some(Ended::Failed { why, .. }) => return Ended::Failed { why, log },
            Some(ended) => return ended,
            None => {}
        }
        match status.map(|status| status.code()) {
            Ok(Some(0)) => Ended::Done,
            // Docker's own refusals; a script may end with one of these codes too.
            Ok(Some(125..=127)) if let Some(why) = refusal(&log) => Ended::Broken(why.to_owned()),
            Ok(Some(137)) => Ended::Failed {
                why: format!(
                    "it was killed: a {} GB job most often takes too much memory",
                    job.size.memory_gib()
                ),
                log,
            },
            Ok(Some(code)) => Ended::Failed {
                why: match last_line(&log) {
                    "" => format!("it ended with the code {code}"),
                    line => line.to_owned(),
                },
                log,
            },
            Ok(None) => Ended::Broken("Docker was stopped during it".to_owned()),
            Err(error) => Ended::Broken(error.to_string()),
        }
    }

    /// `docker run` for a job: everything it may not do is here.
    fn arguments(&self, job: &Job<'_>, image: &str, name: &str) -> Vec<OsString> {
        let user = format!(
            "{}:{}",
            rustix::process::getuid().as_raw(),
            rustix::process::getgid().as_raw()
        );
        let memory = format!("{}g", job.size.memory_gib());
        let half = job.size.half_cpus();
        let mut arguments: Vec<OsString> = [
            "run",
            "--rm",
            "--init",
            "--name",
            name,
            "--label",
            &format!("{LABEL}={}", self.server),
            "--pull=never",
            "--network=none",
            "--read-only",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--pids-limit=512",
            "--log-driver=none",
            "--ipc=none",
            "--tmpfs=/tmp:rw,nosuid,nodev,size=512m",
            // The folder is of the server's account, which reads what the job leaves in it.
            "--user",
            &user,
            "--memory",
            &memory,
            "--memory-swap",
            &memory,
            "--cpus",
            &format!("{}.{}", half / 2, half % 2 * 5),
            "--ulimit",
            &format!("fsize={}", job.size.disk_bytes()),
        ]
        .iter()
        .map(OsString::from)
        .collect();
        if self.isolated {
            arguments.push(format!("--runtime={RUNTIME}").into());
        }
        arguments.push("--mount".into());
        arguments.push(mount(job.work, "/work", false));
        arguments.push("--mount".into());
        arguments.push(mount(job.script, "/script.py", true));
        arguments.push("--workdir=/work".into());
        arguments.push(image.into());
        match job.tools {
            Tools::Python => arguments.extend(["python".into(), "/script.py".into()]),
        }
        arguments
    }

    /// Stops what the last server left running: its jobs start again.
    pub async fn sweep(&self) {
        let label = format!("label={LABEL}={}", self.server);
        let Ok(left) = self
            .ask(&["ps", "--all", "--quiet", "--filter", &label])
            .await
        else {
            return;
        };
        for id in left.split_whitespace() {
            let _gone = self.ask(&["rm", "--force", id]).await;
        }
    }

    async fn ask(&self, arguments: &[&str]) -> Result<String, String> {
        let mut command = Command::new(&self.docker);
        command.args(arguments);
        said(command, ASK_TIME).await
    }
}

/// Whether Docker is spoken to through a file of this machine: what an app can open.
fn on_a_socket(address: &str) -> bool {
    !["tcp://", "ssh://", "http://", "https://"]
        .iter()
        .any(|scheme| address.starts_with(scheme))
}

fn failed(why: String) -> Ended {
    Ended::Failed {
        why,
        log: String::new(),
    }
}

/// A folder of the machine in the box. As CSV, which is how Docker reads it.
fn mount(from: &Path, to: &str, readonly: bool) -> OsString {
    let mut mount = OsString::from("type=bind,\"source=");
    mount.push(from.to_string_lossy().replace('"', "\"\""));
    mount.push(format!("\",target={to}"));
    if readonly {
        mount.push(",readonly");
    }
    mount
}

/// What a command answers, or why it failed.
async fn said(mut command: Command, within: Duration) -> Result<String, String> {
    command.stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(within, command.output())
        .await
        .map_err(|_| format!("no answer after {} seconds", within.as_secs()))?
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    Err(last_line(&String::from_utf8_lossy(&output.stderr)).to_owned())
}

fn last_line(text: &str) -> &str {
    text.lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
}

/// Why `docker run` started nothing, in its own words.
fn refusal(log: &str) -> Option<&str> {
    log.lines()
        .find_map(|line| line.strip_prefix("docker: "))
        .map(str::trim)
}

/// Reads all of it and keeps the end.
async fn tail(mut from: impl tokio::io::AsyncRead + Unpin) -> String {
    let mut kept: Vec<u8> = Vec::new();
    let mut piece = [0; 4096];
    while let Ok(count @ 1..) = from.read(&mut piece).await {
        kept.extend(piece.iter().take(count));
        let extra = kept.len().saturating_sub(LOG_BYTES);
        kept.drain(..extra);
    }
    String::from_utf8_lossy(&kept).trim().to_owned()
}

/// Removes the container of a job dropped before its end.
struct Guard<'a> {
    docker: &'a Path,
    name: Option<String>,
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        if let Some(name) = self.name.take() {
            let mut remove = std::process::Command::new(self.docker);
            remove
                .args(["rm", "--force", &name])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            // Nobody waits for it, but a process nobody waits for stays in the table.
            std::thread::spawn(move || remove.status());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job<'a>(work: &'a Path, script: &'a Path) -> Job<'a> {
        Job {
            tools: Tools::Python,
            size: Size::Small,
            timeout: Duration::from_mins(1),
            work,
            script,
        }
    }

    #[test]
    fn a_job_has_no_internet_no_rights_and_its_own_kernel_on_a_server() {
        let work = Path::new("/state/a, \"b\"");
        let of = |isolated| {
            Boxes::new(Path::new("/state"), isolated)
                .arguments(&job(work, Path::new("/app/s.py")), "box", "one")
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        let server = of(true);
        for wall in [
            "--network=none",
            "--read-only",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--runtime=runsc",
            "type=bind,\"source=/app/s.py\",target=/script.py,readonly",
            "type=bind,\"source=/state/a, \"\"b\"\"\",target=/work",
        ] {
            assert!(server.iter().any(|a| a == wall), "{wall}: {server:?}");
        }
        assert!(!of(false).iter().any(|a| a.starts_with("--runtime")));
        let cpus = server.iter().position(|a| a == "--cpus").unwrap();
        assert_eq!(server[cpus + 1], "0.5");
    }

    #[test]
    fn a_box_is_named_after_its_recipe() {
        let image = Tools::Python.image();
        let (name, digest) = image.split_once(':').unwrap();
        assert_eq!(name, "stackforge-compute-python");
        assert_eq!(digest.len(), 16);
    }

    #[tokio::test]
    async fn only_the_end_of_a_long_log_is_kept() {
        let text = format!("{}\nthe end\n", "x".repeat(20_000));
        let kept = tail(text.as_bytes()).await;
        assert!(kept.len() <= LOG_BYTES && kept.ends_with("the end"));
        assert_eq!(last_line("a\nb\n \n"), "b");
    }

    #[test]
    fn docker_says_why_it_started_nothing() {
        let said = "docker: Error response from daemon: no such path\n\nRun 'docker run --help' for more information";
        assert_eq!(
            refusal(said),
            Some("Error response from daemon: no such path")
        );
        assert_eq!(refusal("ValueError: no"), None);
    }

    #[test]
    fn a_socket_of_docker_is_not_an_address() {
        assert!(on_a_socket("unix:///var/run/docker.sock"));
        assert!(!on_a_socket("tcp://127.0.0.1:2376"));
    }
}
