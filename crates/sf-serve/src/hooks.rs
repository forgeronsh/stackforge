//! What other services post to an app (`/_sf/hooks/<name>`): the front hands it to the app's
//! host, which checks the signature and keeps it as a run before anything of the app wakes.

use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::extract::Request;
use axum::http::{Response, StatusCode, header};
use sf_front::{BoxFuture, OwnRight};
use sf_host::{Delivery, Host, WEBHOOK_BYTES};

/// Receives the webhooks of the host that serves now.
pub(crate) struct HostHooks {
    host: Box<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
}

impl HostHooks {
    pub(crate) fn new(host: impl Fn() -> Option<Arc<Host>> + Send + Sync + 'static) -> Self {
        Self {
            host: Box::new(host),
        }
    }
}

fn answer(status: u16, text: String) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        // It can repeat what the caller wrote (`validationToken`).
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(text))
        .unwrap_or_default()
}

impl OwnRight for HostHooks {
    fn answer(&self, name: String, request: Request) -> BoxFuture<'_, Response<Body>> {
        Box::pin(async move {
            let Some(host) = (self.host)() else {
                let status = StatusCode::SERVICE_UNAVAILABLE.as_u16();
                return answer(status, "The app is not running.".into());
            };
            let (parts, body) = request.into_parts();
            let Ok(body) = to_bytes(body, WEBHOOK_BYTES).await else {
                let status = StatusCode::PAYLOAD_TOO_LARGE.as_u16();
                return answer(
                    status,
                    format!("A webhook holds at most {WEBHOOK_BYTES} bytes."),
                );
            };
            let delivery = Delivery {
                method: parts.method.to_string(),
                query: parts.uri.query().unwrap_or_default().to_owned(),
                headers: parts
                    .headers
                    .iter()
                    .filter_map(|(name, value)| {
                        Some((name.to_string(), value.to_str().ok()?.to_owned()))
                    })
                    .collect(),
                body: body.to_vec(),
            };
            let answered = tokio::task::block_in_place(|| host.webhook(&name, &delivery));
            answer(answered.status, answered.text)
        })
    }
}
