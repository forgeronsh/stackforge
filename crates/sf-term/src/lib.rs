//! Terminal output: header, frozen lines, spinner, prompts.
//!
//! One [`Term`] per command. It knows who reads (page CLI v2, "CI, JSON et agents"):
//! a person at a terminal gets colors, a spinner and lines that freeze into ✓ or ✗; a pipe or a
//! CI gets the same lines without color or spinner; `--json` gets one JSON event per line on
//! stdout (`start`, `phase`, `diagnostic`, `log`, `end`). Every human line goes to stdout; the
//! terminal stays the person's: 16 ANSI colors plus the brand orange, no emoji, no banner.

pub mod prompt;

use std::io::{IsTerminal, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;

/// Who reads the output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mode {
    /// A person, or a pipe when `interactive` is false.
    Human { color: bool, interactive: bool },
    /// `--json`: events on stdout, one per line.
    Json,
}

impl Mode {
    /// The mode for this process: `--json` wins; color is off with `--no-color`, `NO_COLOR`,
    /// `TERM=dumb` or when stdout is not a terminal.
    #[must_use]
    pub fn detect(json: bool, no_color: bool) -> Self {
        if json {
            return Self::Json;
        }
        let tty = std::io::stdout().is_terminal();
        let env_off = std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty())
            || std::env::var("TERM").is_ok_and(|t| t == "dumb");
        Self::Human {
            color: tty && !no_color && !env_off,
            interactive: tty,
        }
    }
}

/// Colors by meaning. Off, they return the text unchanged: symbols and words carry the meaning.
#[derive(Clone, Copy, Debug)]
pub struct Paint(pub bool);

impl Paint {
    fn wrap(self, code: &str, text: &str) -> String {
        if self.0 {
            format!("\x1b[{code}m{text}\x1b[0m")
        } else {
            text.to_owned()
        }
    }
    #[must_use]
    pub fn green(self, t: &str) -> String {
        self.wrap("32", t)
    }
    #[must_use]
    pub fn red(self, t: &str) -> String {
        self.wrap("31", t)
    }
    #[must_use]
    pub fn yellow(self, t: &str) -> String {
        self.wrap("33", t)
    }
    #[must_use]
    pub fn cyan(self, t: &str) -> String {
        self.wrap("36", t)
    }
    #[must_use]
    pub fn dim(self, t: &str) -> String {
        self.wrap("90", t)
    }
    #[must_use]
    pub fn bold(self, t: &str) -> String {
        self.wrap("1", t)
    }
    /// The brand orange: the command mark and what to type next.
    #[must_use]
    pub fn orange(self, t: &str) -> String {
        self.wrap("38;5;208", t)
    }
}

/// Pads with spaces to `width` characters, keeping at least one space.
#[must_use]
pub fn pad(text: &str, width: usize) -> String {
    let len = text.chars().count();
    format!("{text}{}", " ".repeat(width.saturating_sub(len).max(1)))
}

const STEP_WIDTH: usize = 13;
const DETAIL_WIDTH: usize = 42;
const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/// The output of one command.
pub struct Term {
    mode: Mode,
    started: Instant,
    out: Arc<Mutex<std::io::Stdout>>,
}

impl Term {
    #[must_use]
    pub fn new(mode: Mode) -> Self {
        Self {
            mode,
            started: Instant::now(),
            out: Arc::new(Mutex::new(std::io::stdout())),
        }
    }

    #[must_use]
    pub const fn mode(&self) -> Mode {
        self.mode
    }

    #[must_use]
    pub const fn is_json(&self) -> bool {
        matches!(self.mode, Mode::Json)
    }

    #[must_use]
    pub const fn is_interactive(&self) -> bool {
        matches!(
            self.mode,
            Mode::Human {
                interactive: true,
                ..
            }
        )
    }

    #[must_use]
    pub const fn paint(&self) -> Paint {
        match self.mode {
            Mode::Human { color, .. } => Paint(color),
            Mode::Json => Paint(false),
        }
    }

    /// How long since the command started.
    #[must_use]
    pub fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    fn write(&self, text: &str) {
        if let Ok(mut out) = self.out.lock() {
            // A closed stdout (a pipe that went away) is not an error worth stopping for.
            let _written = out.write_all(text.as_bytes());
            let _flushed = out.flush();
        }
    }

    /// One JSON event (only in `--json`).
    pub fn event(&self, value: &Value) {
        if self.is_json() {
            self.write(&format!("{value}\n"));
        }
    }

    /// A line for a person (not in `--json`).
    pub fn line(&self, text: &str) {
        if !self.is_json() {
            self.write(&format!("{text}\n"));
        }
    }

    /// The header: the orange mark, the command, then in grey what it works on.
    pub fn header(&self, command: &str, meta: &str, fields: Value) {
        let p = self.paint();
        self.line(&format!(
            "{} {}{}\n",
            p.orange("◆"),
            p.bold(&format!("stackforge {command}")),
            if meta.is_empty() {
                String::new()
            } else {
                format!("  {}", p.dim(meta))
            }
        ));
        let mut start =
            json!({ "event": "start", "command": command, "version": sf_core::version() });
        if let (Some(map), Value::Object(extra)) = (start.as_object_mut(), fields) {
            map.extend(extra);
        }
        self.event(&start);
    }

    /// Starts a step: a spinner line for a person at a terminal, nothing elsewhere until it ends.
    #[must_use]
    pub fn step(&self, name: &str, running: &str) -> Step {
        let spinner = if self.is_interactive() {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = Arc::clone(&stop);
            let out = Arc::clone(&self.out);
            let p = self.paint();
            let text = format!("{}{}", pad(name, STEP_WIDTH), p.dim(running));
            let handle = std::thread::spawn(move || {
                let mut frame = 0usize;
                while !flag.load(Ordering::Relaxed) {
                    if let Ok(mut out) = out.lock() {
                        let mark = FRAMES.get(frame % FRAMES.len()).copied().unwrap_or("·");
                        let _w = write!(out, "\r\x1b[2K  {} {text}", p.orange(mark));
                        let _f = out.flush();
                    }
                    frame += 1;
                    std::thread::sleep(Duration::from_millis(80));
                }
            });
            Some((stop, handle))
        } else {
            None
        };
        Step {
            name: name.to_owned(),
            started: Instant::now(),
            spinner,
        }
    }

    fn freeze(&self, step: Step, status: Status, detail: &str) {
        let Step {
            name,
            started,
            spinner,
        } = step;
        if let Some((stop, handle)) = spinner {
            stop.store(true, Ordering::Relaxed);
            let _joined: Result<(), _> = handle.join();
            self.write("\r\x1b[2K");
        }
        let elapsed = started.elapsed();
        let p = self.paint();
        let (mark, text) = match status {
            Status::Ok => (p.green("✓"), p.dim(&pad(detail, DETAIL_WIDTH))),
            Status::Warn => (p.yellow("▲"), p.yellow(&pad(detail, DETAIL_WIDTH))),
            Status::Fail => (p.red("✗"), p.red(&pad(detail, DETAIL_WIDTH))),
        };
        self.line(&format!(
            "  {mark} {}{text}{}",
            pad(&name, STEP_WIDTH),
            p.dim(&sf_core::time::human(elapsed))
        ));
        self.event(&json!({
            "event": "phase",
            "name": name.to_lowercase(),
            "status": status.word(),
            "detail": detail,
            "ms": u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
        }));
    }

    pub fn ok(&self, step: Step, detail: &str) {
        self.freeze(step, Status::Ok, detail);
    }

    pub fn warn(&self, step: Step, detail: &str) {
        self.freeze(step, Status::Warn, detail);
    }

    pub fn fail(&self, step: Step, detail: &str) {
        self.freeze(step, Status::Fail, detail);
    }

    /// A diagnostic: rendered the Rust way for a person, the C6 fields in `--json`.
    pub fn diagnostic(&self, finding: &Finding, source: Option<&str>) {
        if self.is_json() {
            let mut event = json!({ "event": "diagnostic" });
            if let (Some(map), Ok(Value::Object(fields))) =
                (event.as_object_mut(), serde_json::to_value(finding))
            {
                map.extend(fields);
            }
            self.event(&event);
        } else {
            self.write(&sf_diagnostics::render(finding, source, self.paint().0));
        }
    }

    /// A line of a running command (dev's live log), with the time of day.
    pub fn log(&self, text: &str, fields: Value) {
        let now = jiff::ZonedDateTime::now().strftime("%H:%M:%S").to_string();
        self.line(&format!("  {}  {text}", self.paint().dim(&now)));
        let mut event = json!({ "event": "log" });
        if let (Some(map), Value::Object(extra)) = (event.as_object_mut(), fields) {
            map.extend(extra);
        }
        self.event(&event);
    }

    /// An address to open: `➜ App  http://…`.
    pub fn link(&self, label: &str, url: &str) {
        let p = self.paint();
        self.line(&format!(
            "  {} {}{}",
            p.orange("➜"),
            pad(label, 16),
            p.cyan(url)
        ));
    }

    /// The command to type next, in orange.
    pub fn next(&self, command: &str, why: &str) {
        let p = self.paint();
        let why = if why.is_empty() {
            String::new()
        } else {
            format!(" {}", p.dim(why))
        };
        self.line(&format!("  {} {}{why}", p.dim("Next:"), p.orange(command)));
    }

    /// Ends the command: the `end` event in `--json`, the exit code for the process.
    #[must_use]
    pub fn end(&self, exit: Exit, fields: Value) -> Exit {
        let mut event = json!({
            "event": "end",
            "status": exit.status(),
            "exit": exit.code(),
            "ms": u64::try_from(self.elapsed().as_millis()).unwrap_or(u64::MAX),
        });
        if let (Some(map), Value::Object(extra)) = (event.as_object_mut(), fields) {
            map.extend(extra);
        }
        self.event(&event);
        exit
    }
}

#[derive(Clone, Copy)]
enum Status {
    Ok,
    Warn,
    Fail,
}

impl Status {
    const fn word(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Warn => "warn",
            Self::Fail => "fail",
        }
    }
}

/// A step in progress; [`Term::ok`], [`Term::warn`] or [`Term::fail`] freeze it.
pub struct Step {
    name: String,
    started: Instant,
    spinner: Option<(Arc<AtomicBool>, JoinHandle<()>)>,
}

#[cfg(test)]
mod tests {
    use super::{Paint, pad};

    #[test]
    fn pads_to_columns_and_keeps_a_space() {
        assert_eq!(pad("Analyze", 10), "Analyze   ");
        assert_eq!(pad("Permissions-long", 10), "Permissions-long ");
    }

    #[test]
    fn paint_off_leaves_words() {
        assert_eq!(Paint(false).red("✗"), "✗");
        assert_eq!(Paint(true).green("ok"), "\x1b[32mok\x1b[0m");
    }
}
