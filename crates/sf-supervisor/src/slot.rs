//! One app of a server: its process started on the first request, stopped once idle, killed by
//! the watchdog when its event loop stops turning. Requests that come while it starts wait for
//! it (as Knative's activator or Fly's proxy hold them), and each request holds a [`Lease`] that
//! keeps the app awake until its response is over.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::task::JoinHandle;

use crate::{AppProcess, Launch, StartError, Stream, ping};

/// When an app starts, sleeps and is killed.
#[derive(Debug, Clone)]
pub struct Policy {
    /// Stop the process after this long without a request or a job; `None` keeps it running.
    pub idle_stop: Option<Duration>,
    /// How long a start may take before the request fails.
    pub start_timeout: Duration,
    /// How often the watchdog probes a running app (and the idle check runs).
    pub ping_every: Duration,
    /// How long a probe waits for the launcher's answer.
    pub ping_timeout: Duration,
    /// Probes missed in a row before the watchdog kills the process.
    pub misses: u32,
    /// How long a stopping app gets after SIGTERM before it is killed.
    pub stop_grace: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            idle_stop: Some(Duration::from_secs(15 * 60)),
            start_timeout: Duration::from_secs(15),
            ping_every: Duration::from_secs(5),
            ping_timeout: Duration::from_secs(2),
            misses: 3,
            stop_grace: Duration::from_secs(5),
        }
    }
}

/// Why a process stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopReason {
    /// No request nor job for `idle_stop`.
    Idle,
    /// The watchdog's probes went unanswered: the process was killed.
    Watchdog,
    /// It exited by itself, with this status.
    Exited(String),
    /// The server is stopping.
    Shutdown,
}

/// What happened to the app, for the server's events.
#[derive(Debug, Clone)]
pub enum SlotEvent {
    Starting,
    Ready { pid: Option<u32>, ms: f64 },
    StartFailed { error: String },
    Stopped { reason: StopReason },
    Log { stream: Stream, line: String },
}

/// The counters of an app, for the metrics.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SlotMetrics {
    pub running: bool,
    pub pid: Option<u32>,
    pub starts: u64,
    pub start_failures: u64,
    pub idle_stops: u64,
    pub watchdog_kills: u64,
    pub exits: u64,
    /// Requests and job wake-ups served.
    pub leases: u64,
    pub in_flight: usize,
    /// How long the last start took, in milliseconds.
    pub last_start_ms: u64,
}

#[derive(Default)]
struct Counters {
    running: AtomicBool,
    pid: AtomicU32,
    starts: AtomicU64,
    start_failures: AtomicU64,
    idle_stops: AtomicU64,
    watchdog_kills: AtomicU64,
    exits: AtomicU64,
    leases: AtomicU64,
    last_start_ms: AtomicU64,
}

struct State {
    process: Option<AppProcess>,
    /// Bumped at each start, so that the watchdog never kills a process it did not probe.
    generation: u64,
    /// Another version takes over, or the server ends: nothing starts here any more.
    retired: bool,
}

type OnEvent = Arc<dyn Fn(SlotEvent) + Send + Sync>;

/// An app that starts on demand.
pub struct Slot {
    launch: Launch,
    socket: PathBuf,
    policy: Policy,
    state: tokio::sync::Mutex<State>,
    in_flight: AtomicUsize,
    last_used: Mutex<Instant>,
    counters: Counters,
    on_event: OnEvent,
}

/// Holds the app awake; dropped when the request or the job is over.
pub struct Lease {
    slot: Arc<Slot>,
}

impl Lease {
    /// The app's socket.
    #[must_use]
    pub fn socket(&self) -> &Path {
        &self.slot.socket
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.slot.touch();
        self.slot.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Slot {
    /// An app that listens on `socket` once `launch` started it. Nothing starts yet.
    pub fn new(
        launch: Launch,
        socket: PathBuf,
        policy: Policy,
        on_event: impl Fn(SlotEvent) + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            launch,
            socket,
            policy,
            state: tokio::sync::Mutex::new(State {
                process: None,
                generation: 0,
                retired: false,
            }),
            in_flight: AtomicUsize::new(0),
            last_used: Mutex::new(Instant::now()),
            counters: Counters::default(),
            on_event: Arc::new(on_event),
        })
    }

    fn touch(&self) {
        if let Ok(mut last) = self.last_used.lock() {
            *last = Instant::now();
        }
    }

    fn idle_for(&self) -> Duration {
        self.last_used
            .lock()
            .map(|last| last.elapsed())
            .unwrap_or_default()
    }

    /// The app's socket once it accepts connections: started now when it sleeps, the caller
    /// waiting meanwhile (and any other caller with it).
    ///
    /// # Errors
    /// When the process cannot start or is not ready within `start_timeout`.
    pub async fn acquire(self: &Arc<Self>) -> Result<Lease, StartError> {
        let mut state = self.state.lock().await;
        if state.retired {
            return Err(StartError::Retired);
        }
        self.reap_exited(&mut state);
        if state.process.is_none() {
            let process = self.start().await?;
            state.process = Some(process);
            state.generation += 1;
        }
        // Counted under the lock: the idle check never stops an app a request just took.
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        self.counters.leases.fetch_add(1, Ordering::Relaxed);
        self.touch();
        drop(state);
        Ok(Lease {
            slot: Arc::clone(self),
        })
    }

    async fn start(&self) -> Result<AppProcess, StartError> {
        (self.on_event)(SlotEvent::Starting);
        let started = Instant::now();
        let _removed = std::fs::remove_file(&self.socket);
        let on_event = Arc::clone(&self.on_event);
        let result = async {
            let mut process = AppProcess::start(&self.launch, move |stream, line| {
                on_event(SlotEvent::Log { stream, line });
            })?;
            if let Err(error) = process
                .wait_ready(&self.socket, self.policy.start_timeout)
                .await
            {
                process.stop(Duration::from_millis(200)).await;
                return Err(error);
            }
            Ok(process)
        }
        .await;
        match result {
            Ok(process) => {
                let ms = started.elapsed().as_secs_f64() * 1000.0;
                let pid = process.pid();
                self.counters.starts.fetch_add(1, Ordering::Relaxed);
                self.counters.running.store(true, Ordering::Relaxed);
                self.counters.pid.store(pid.unwrap_or(0), Ordering::Relaxed);
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "a start time in milliseconds fits"
                )]
                self.counters
                    .last_start_ms
                    .store(ms.round() as u64, Ordering::Relaxed);
                (self.on_event)(SlotEvent::Ready { pid, ms });
                Ok(process)
            }
            Err(error) => {
                self.counters.start_failures.fetch_add(1, Ordering::Relaxed);
                (self.on_event)(SlotEvent::StartFailed {
                    error: error.to_string(),
                });
                Err(error)
            }
        }
    }

    /// Forgets a process that exited by itself.
    fn reap_exited(&self, state: &mut State) {
        let status = state.process.as_mut().and_then(AppProcess::exited);
        if let Some(status) = status {
            state.process = None;
            self.mark_stopped();
            self.counters.exits.fetch_add(1, Ordering::Relaxed);
            (self.on_event)(SlotEvent::Stopped {
                reason: StopReason::Exited(status),
            });
        }
    }

    fn mark_stopped(&self) {
        self.counters.running.store(false, Ordering::Relaxed);
        self.counters.pid.store(0, Ordering::Relaxed);
        let _removed = std::fs::remove_file(&self.socket);
    }

    /// Stops the process, if one runs.
    pub async fn stop(&self, reason: StopReason) {
        let mut state = self.state.lock().await;
        self.stop_locked(&mut state, reason).await;
    }

    /// Stops the process for good: nothing new is taken, and what is in progress gets `within` to
    /// end.
    pub async fn retire(&self, within: Duration) {
        self.state.lock().await.retired = true;
        let until = Instant::now() + within;
        while self.in_flight.load(Ordering::SeqCst) > 0 && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        self.stop(StopReason::Shutdown).await;
    }

    async fn stop_locked(&self, state: &mut State, reason: StopReason) {
        let Some(process) = state.process.take() else {
            return;
        };
        let grace = if reason == StopReason::Watchdog {
            // A blocked event loop never runs its SIGTERM handler.
            Duration::ZERO
        } else {
            self.policy.stop_grace
        };
        process.stop(grace).await;
        self.mark_stopped();
        match reason {
            StopReason::Idle => self.counters.idle_stops.fetch_add(1, Ordering::Relaxed),
            StopReason::Watchdog => self.counters.watchdog_kills.fetch_add(1, Ordering::Relaxed),
            StopReason::Exited(_) => self.counters.exits.fetch_add(1, Ordering::Relaxed),
            StopReason::Shutdown => 0,
        };
        (self.on_event)(SlotEvent::Stopped { reason });
    }

    /// The idle check and the watchdog, every `ping_every`, until the task is aborted.
    pub fn spawn_monitor(self: &Arc<Self>) -> JoinHandle<()> {
        let slot = Arc::clone(self);
        tokio::spawn(async move {
            let mut missed = 0_u32;
            let mut probed = 0_u64;
            loop {
                tokio::time::sleep(slot.policy.ping_every).await;
                let generation = {
                    let mut state = slot.state.lock().await;
                    slot.reap_exited(&mut state);
                    if state.process.is_none() {
                        missed = 0;
                        continue;
                    }
                    let idle = slot.policy.idle_stop.is_some_and(|after| {
                        slot.in_flight.load(Ordering::SeqCst) == 0 && slot.idle_for() >= after
                    });
                    if idle {
                        slot.stop_locked(&mut state, StopReason::Idle).await;
                        missed = 0;
                        continue;
                    }
                    state.generation
                };
                if generation != probed {
                    probed = generation;
                    missed = 0;
                }
                // Probed without the lock: requests keep flowing while the launcher answers.
                if ping(&slot.socket, slot.policy.ping_timeout).await {
                    missed = 0;
                    continue;
                }
                missed += 1;
                if missed >= slot.policy.misses {
                    let mut state = slot.state.lock().await;
                    if state.generation == generation {
                        slot.stop_locked(&mut state, StopReason::Watchdog).await;
                    }
                    missed = 0;
                }
            }
        })
    }

    /// The app's counters now.
    #[must_use]
    pub fn metrics(&self) -> SlotMetrics {
        let c = &self.counters;
        let pid = c.pid.load(Ordering::Relaxed);
        SlotMetrics {
            running: c.running.load(Ordering::Relaxed),
            pid: (pid != 0).then_some(pid),
            starts: c.starts.load(Ordering::Relaxed),
            start_failures: c.start_failures.load(Ordering::Relaxed),
            idle_stops: c.idle_stops.load(Ordering::Relaxed),
            watchdog_kills: c.watchdog_kills.load(Ordering::Relaxed),
            exits: c.exits.load(Ordering::Relaxed),
            leases: c.leases.load(Ordering::Relaxed),
            in_flight: self.in_flight.load(Ordering::SeqCst),
            last_start_ms: c.last_start_ms.load(Ordering::Relaxed),
        }
    }
}
