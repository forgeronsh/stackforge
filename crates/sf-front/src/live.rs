//! Reloading the pages in dev: the Local Runtime counts its reloads in a [`watch`] channel; each
//! page opened in dev listens on `/__stackforge/dev/reload` (server-sent events) and reloads
//! itself when the count changes. Only the Local Runtime sets it ([`crate::Front::live_reload`]).

use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::http::{HeaderValue, Response, header};
use bytes::Bytes;
use http_body::Frame;
use tokio::sync::{mpsc, watch};

/// Where a page in dev listens.
pub const RELOAD_PATH: &str = "/__stackforge/dev/reload";

/// What the front puts before `</body>` of the HTML it serves in dev.
pub const RELOAD_SCRIPT: &str = "(()=>{const s=new EventSource(\"/__stackforge/dev/reload\");let v;s.onmessage=(e)=>{if(v!==undefined&&e.data!==v)location.reload();v=e.data;};})();";

/// The event stream: the current count at once, then every new one.
pub fn events(mut reloads: watch::Receiver<u64>) -> Response<Body> {
    let (tx, rx) = mpsc::channel::<Bytes>(4);
    tokio::spawn(async move {
        loop {
            let count = *reloads.borrow_and_update();
            if tx
                .send(Bytes::from(format!("data: {count}\n\n")))
                .await
                .is_err()
            {
                return;
            }
            tokio::select! {
                changed = reloads.changed() => if changed.is_err() { return },
                () = tx.closed() => return,
            }
        }
    });
    let mut response = Response::new(Body::new(Events(rx)));
    let h = response.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

struct Events(mpsc::Receiver<Bytes>);

impl http_body::Body for Events {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.0.poll_recv(cx).map(|b| b.map(|b| Ok(Frame::data(b))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[tokio::test]
    async fn sends_the_count_then_each_reload() {
        let (tx, rx) = watch::channel(0_u64);
        let mut body = events(rx).into_body();
        let first = body.frame().await.unwrap().unwrap().into_data().unwrap();
        assert_eq!(first.as_ref(), b"data: 0\n\n");
        tx.send_replace(1);
        let next = body.frame().await.unwrap().unwrap().into_data().unwrap();
        assert_eq!(next.as_ref(), b"data: 1\n\n");
    }
}
