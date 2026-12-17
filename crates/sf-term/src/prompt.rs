//! Questions in the Clack style (┌ │ ◇ └), one at a time, through cliclack. Only for a person at
//! a terminal: without one, the caller takes the answer from a flag or stops with SF0005.

use std::fmt::Display;
use std::io;

/// Opens the frame: `┌  stackforge create`.
///
/// # Errors
/// When the terminal cannot be written.
pub fn intro(title: impl Display) -> io::Result<()> {
    cliclack::intro(title)
}

/// Closes the frame with the last line.
///
/// # Errors
/// When the terminal cannot be written.
pub fn outro(message: impl Display) -> io::Result<()> {
    cliclack::outro(message)
}

/// Closes the frame after a failure or a cancel.
///
/// # Errors
/// When the terminal cannot be written.
pub fn outro_cancel(message: impl Display) -> io::Result<()> {
    cliclack::outro_cancel(message)
}

/// A finished step inside the frame: `◇  CRM template copied · 41 files`.
///
/// # Errors
/// When the terminal cannot be written.
pub fn done(message: impl Display) -> io::Result<()> {
    cliclack::log::success(message)
}

/// A free text answer, checked by `check` before it is accepted.
///
/// # Errors
/// When the person cancels (Ctrl+C, Esc) or the terminal fails.
pub fn text(
    question: &str,
    placeholder: &str,
    default: Option<&str>,
    check: impl Fn(&str) -> Result<(), String> + 'static,
) -> io::Result<String> {
    let mut input = cliclack::input(question).placeholder(placeholder);
    if let Some(default) = default {
        input = input.default_input(default);
    }
    input
        .validate(move |value: &String| check(value.trim()))
        .interact()
}

/// One choice among labelled options; returns the value of the chosen one.
///
/// # Errors
/// When the person cancels or the terminal fails.
pub fn select<T: Clone + Eq>(question: &str, options: &[(T, String, String)]) -> io::Result<T> {
    let mut select = cliclack::select(question);
    for (value, label, hint) in options {
        select = select.item(value.clone(), label, hint);
    }
    select.interact()
}

/// A spinner inside the frame, for a step that takes time.
pub struct Spinner(cliclack::ProgressBar);

impl Spinner {
    #[must_use]
    pub fn start(message: &str) -> Self {
        let bar = cliclack::spinner();
        bar.start(message);
        Self(bar)
    }

    pub fn stop(self, message: impl Display) {
        self.0.stop(message);
    }

    pub fn fail(self, message: impl Display) {
        self.0.error(message);
    }
}
