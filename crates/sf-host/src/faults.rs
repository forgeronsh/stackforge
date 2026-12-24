//! Failures a developer asks for (`stackforge simulate fail`): a call of the app fails as it would
//! in production, after the host's own checks. Only the runtime of `stackforge dev` gives a host
//! a [`Faults`]; the same rules serve the tests of an app (`packages/testing`, `faults.ts`).

use std::sync::{Mutex, MutexGuard, PoisonError};

use sf_core::host::{ErrorKind, HostError, OPS, OpResult};

/// Calls the host answers before any work: there is nothing in them to fail.
const UNFAILING: &[&str] = &["host.hello", "telemetry.write", "audit.record"];

/// One failure asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fault {
    /// A call (`email.send`), or a family of them (`kv.*`).
    pub op: String,
    pub error: ErrorKind,
    /// How many calls fail; `None`: every one.
    pub times: Option<u64>,
    /// How many calls go through first.
    pub after: u64,
    /// Only the calls about this resource, or this host name for `http.fetch`.
    pub on: Option<String>,
    /// Seconds the host says to wait.
    pub retry_after: Option<u64>,
    /// The host does the work, and the app does not get its answer.
    pub answer_lost: bool,
}

impl Fault {
    fn covers(&self, op: &str, target: Option<&str>) -> bool {
        covers(&self.op, op) && (self.on.is_none() || self.on.as_deref() == target)
    }

    fn answer(&self, op: &str, target: Option<&str>) -> HostError {
        let about = target.map_or_else(String::new, |t| format!(" on `{t}`"));
        let mut error = HostError::new(
            self.error,
            format!("Simulated: `{op}`{about} fails ({}).", self.error.as_str()),
        );
        error.retry_after = self.retry_after;
        error
    }
}

fn covers(asked: &str, op: &str) -> bool {
    match asked.strip_suffix('*') {
        Some(family) => family.ends_with('.') && op.starts_with(family),
        None => asked == op,
    }
}

/// The calls that can fail.
fn failing() -> impl Iterator<Item = &'static str> {
    OPS.iter()
        .map(|(op, _)| *op)
        .filter(|op| !UNFAILING.contains(op))
}

/// No call of host-api/1 has the name asked for.
#[derive(Debug, thiserror::Error)]
#[error("no call `{op}` can fail; the calls: {}", failing().collect::<Vec<_>>().join(", "))]
pub struct UnknownCall {
    op: String,
}

struct Rule {
    fault: Fault,
    seen: u64,
    hits: u64,
}

/// The failures in force on a host, kept from one version of the app to the next.
#[derive(Default)]
pub struct Faults(Mutex<Vec<Rule>>);

impl Faults {
    fn rules(&self) -> MutexGuard<'_, Vec<Rule>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts a failure.
    ///
    /// # Errors
    /// When no call has that name.
    pub fn add(&self, fault: Fault) -> Result<(), UnknownCall> {
        if !failing().any(|op| covers(&fault.op, op)) {
            return Err(UnknownCall { op: fault.op });
        }
        self.rules().push(Rule {
            fault,
            seen: 0,
            hits: 0,
        });
        Ok(())
    }

    /// Ends every failure: how many there were.
    pub fn clear(&self) -> usize {
        std::mem::take(&mut *self.rules()).len()
    }

    /// The failures that still have calls to fail, and how many each one made fail.
    #[must_use]
    pub fn list(&self) -> Vec<(Fault, u64)> {
        self.rules()
            .iter()
            .filter(|r| r.fault.times.is_none_or(|times| r.hits < times))
            .map(|r| (r.fault.clone(), r.hits))
            .collect()
    }

    /// The first failure in force that covers the call.
    fn take(&self, op: &str, target: Option<&str>) -> Option<Fault> {
        self.rules().iter_mut().find_map(|rule| {
            if !rule.fault.covers(op, target) {
                return None;
            }
            rule.seen += 1;
            if rule.seen <= rule.fault.after || rule.fault.times.is_some_and(|t| rule.hits >= t) {
                return None;
            }
            rule.hits += 1;
            Some(rule.fault.clone())
        })
    }

    /// Runs the work of a call that passed the checks, or fails in its place.
    ///
    /// # Errors
    /// The refusal of the work, or the simulated one.
    pub(crate) fn around(
        &self,
        op: &str,
        target: Option<&str>,
        work: impl FnOnce() -> OpResult,
    ) -> OpResult {
        let Some(fault) = self.take(op, target) else {
            return work();
        };
        if fault.answer_lost {
            work()?;
        }
        Err(fault.answer(op, target))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn fault(op: &str) -> Fault {
        Fault {
            op: op.into(),
            error: ErrorKind::Timeout,
            times: None,
            after: 0,
            on: None,
            retry_after: None,
            answer_lost: false,
        }
    }

    #[test]
    fn a_failure_covers_what_it_names() {
        let faults = Faults::default();
        assert!(faults.add(fault("mail.send")).is_err());
        assert!(faults.add(fault("kv*")).is_err());
        assert!(faults.add(fault("host.hello")).is_err());
        faults
            .add(Fault {
                times: Some(1),
                after: 1,
                on: Some("main".into()),
                ..fault("kv.*")
            })
            .unwrap();
        let call = |op: &str, target: &str| faults.around(op, Some(target), || Ok(json!(1)));
        assert!(call("kv.get", "other").is_ok());
        assert!(call("blob.get", "main").is_ok());
        assert!(call("kv.get", "main").is_ok(), "the first goes through");
        let error = call("kv.put", "main").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Timeout);
        assert_eq!(
            error.message,
            "Simulated: `kv.put` on `main` fails (timeout)."
        );
        assert!(call("kv.get", "main").is_ok(), "once only");
        assert!(faults.list().is_empty());
        assert_eq!(faults.clear(), 1);
    }

    #[test]
    fn the_answer_can_be_lost_after_the_work() {
        let faults = Faults::default();
        faults
            .add(Fault {
                answer_lost: true,
                retry_after: Some(3),
                ..fault("email.send")
            })
            .unwrap();
        let mut done = false;
        let error = faults
            .around("email.send", None, || {
                done = true;
                Ok(json!({}))
            })
            .unwrap_err();
        assert!(done);
        assert_eq!(error.retry_after, Some(3));
        assert_eq!(faults.list()[0].1, 1);
    }
}
