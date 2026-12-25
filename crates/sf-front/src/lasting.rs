//! An answer that may outlive its ticket: the stream of a `route()`. While it is being sent, the
//! session is read again every few minutes and the ticket extended; it stops when the person
//! signed out, or lost an access level they had when they asked.

use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::request::Parts;
use bytes::Bytes;
use http_body::Frame;
use sf_core::host::{Actor, TicketIssuer};
use tokio::time::Interval;

use crate::{Admission, Front};

/// How often the session is read again: well before a ticket ends.
pub(crate) const AGAIN_EVERY: Duration = Duration::from_secs(4 * 60);

/// Whether the person of a request may still have its answer.
pub(crate) type Allowed = Box<dyn Fn() -> bool + Send + Sync>;

/// Asks the gate again what it said of `asked`, let in as `actor` with `header`.
pub(crate) fn still_allowed(
    front: &Arc<Front>,
    asked: &Request,
    actor: &Actor,
    header: Option<&str>,
) -> Allowed {
    let (front, actor, had) = (Arc::clone(front), actor.clone(), levels(header));
    let mut kept = Request::new(());
    *kept.method_mut() = asked.method().clone();
    *kept.uri_mut() = asked.uri().clone();
    *kept.headers_mut() = asked.headers().clone();
    let (parts, ()) = kept.into_parts();
    Box::new(move || {
        let Some(gate) = &front.gate else {
            return true;
        };
        let request = Request::from_parts(Parts::clone(&parts), Body::empty());
        match gate.admit(&request) {
            Admission::Pass {
                actor: now,
                header: about,
            } => {
                let has = levels(about.as_deref());
                now == actor && had.iter().all(|level| has.contains(level))
            }
            _ => false,
        }
    })
}

/// The access levels an `x-stackforge-actor` names.
fn levels(header: Option<&str>) -> Vec<String> {
    header
        .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok())
        .and_then(|actor| serde_json::from_value(actor.get("levels")?.clone()).ok())
        .unwrap_or_default()
}

/// The body of such an answer.
pub(crate) struct Lasting<B> {
    pub body: B,
    pub allowed: Allowed,
    pub again: Interval,
    pub tickets: Arc<dyn TicketIssuer>,
    pub ticket: Option<String>,
}

impl<B> http_body::Body for Lasting<B>
where
    B: http_body::Body<Data = Bytes> + Unpin,
    B::Error: Into<axum::BoxError>,
{
    type Data = Bytes;
    type Error = axum::BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        while self.again.poll_tick(cx).is_ready() {
            if !(self.allowed)() {
                // An error, not an end: a file cut short must not look whole.
                return Poll::Ready(Some(Err("The session of this request ended.".into())));
            }
            if let Some(ticket) = &self.ticket {
                self.tickets.extend(ticket);
            }
        }
        Pin::new(&mut self.body).poll_frame(cx).map_err(Into::into)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};

    use http_body_util::BodyExt;

    use super::*;

    #[derive(Default)]
    struct Extended(Mutex<Vec<String>>);
    impl TicketIssuer for Extended {
        fn issue_after(&self, _actor: Actor, _hops: u32) -> Option<String> {
            None
        }
        fn revoke(&self, _ticket: &str) {}
        fn extend(&self, ticket: &str) {
            self.0.lock().unwrap().push(ticket.to_owned());
        }
    }

    /// Never says anything, as a stream that waits.
    struct Silent;
    impl http_body::Body for Silent {
        type Data = Bytes;
        type Error = std::convert::Infallible;
        fn poll_frame(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
            Poll::Pending
        }
    }

    #[tokio::test]
    async fn extends_the_ticket_until_the_person_may_no_more() {
        let tickets = Arc::new(Extended::default());
        let allowed = Arc::new(AtomicBool::new(true));
        let asks = Arc::clone(&allowed);
        let every = Duration::from_millis(10);
        let mut body = Lasting {
            body: Silent,
            allowed: Box::new(move || asks.load(Ordering::Relaxed)),
            again: tokio::time::interval_at(tokio::time::Instant::now() + every, every),
            tickets: Arc::clone(&tickets) as Arc<dyn TicketIssuer>,
            ticket: Some("sft1.x".to_owned()),
        };
        let waited = tokio::time::timeout(Duration::from_millis(200), body.frame()).await;
        assert!(waited.is_err(), "it goes on");
        assert!(tickets.0.lock().unwrap().len() >= 2);
        allowed.store(false, Ordering::Relaxed);
        assert!(body.frame().await.unwrap().is_err(), "it stops");
    }

    #[test]
    fn reads_the_levels_of_an_actor() {
        let header = r#"{"kind":"user","id":"per_1","levels":["read","write"]}"#;
        assert_eq!(levels(Some(header)), ["read", "write"]);
        assert!(levels(None).is_empty());
    }
}
