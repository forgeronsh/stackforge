//! `stackforge simulate`: what happens to an app, made to happen to the one `stackforge dev` runs
//! in another terminal. The app does not know: its code does not change.

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_term::Term;

use crate::cli::{SimulateCommand, SimulateFailArgs};
use crate::failure::Failure;
use crate::jobs::{ask_dev, items, text};

pub fn run(term: &Term, command: &SimulateCommand) -> Result<Exit, Failure> {
    match command {
        SimulateCommand::Fail(args) => fail(term, args),
    }
}

/// A failure in words: `kv.get fails (timeout), 2 calls of `main``.
fn describe(fault: &Value) -> String {
    let times = match fault.get("times").and_then(Value::as_u64) {
        None => String::new(),
        Some(1) => ", once".to_owned(),
        Some(n) => format!(", {n} times"),
    };
    let on = fault
        .get("on")
        .and_then(Value::as_str)
        .map_or_else(String::new, |name| format!(" on `{name}`"));
    format!(
        "`{}`{on} fails ({}){times}",
        text(fault, "call"),
        text(fault, "error")
    )
}

fn fail(term: &Term, args: &SimulateFailArgs) -> Result<Exit, Failure> {
    let dir = args.dir.as_deref();
    if args.clear {
        let ended = ask_dev(dir, "/faults/clear", &json!({}))?;
        term.line("Every call goes through again.");
        return Ok(term.end(Exit::Done, ended));
    }
    let Some(call) = &args.call else {
        let list = ask_dev(dir, "/faults", &json!({}))?;
        let faults = items(&list, "faults");
        if faults.is_empty() {
            term.line("No failure is simulated.");
        }
        for fault in faults {
            let hits = fault.get("hits").and_then(Value::as_u64).unwrap_or(0);
            term.line(&format!("{}, {hits} so far", describe(fault)));
        }
        return Ok(term.end(Exit::Done, list));
    };
    let added = ask_dev(
        dir,
        "/faults/add",
        &json!({
            "call": call,
            "error": args.error,
            "times": args.times,
            "after": args.after,
            "on": args.on,
            "retry_after": args.retry_after,
            "answer_lost": args.answer_lost,
        }),
    )?;
    term.line(&format!(
        "{} from now on. To end it: stackforge simulate fail --clear",
        describe(&added)
    ));
    Ok(term.end(Exit::Done, added))
}
