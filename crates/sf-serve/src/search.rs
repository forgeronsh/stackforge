//! The search across the apps of a server, behind `POST /_sf/search` on each app's address: the
//! query each app publishes as `search` in its bridges runs as the person, in every app they may
//! open at once, and each answer leaves as it comes, a JSON line per app. The contract is
//! `packages/contracts/src/search`; Forgeron Cloud answers the same.

use std::collections::BTreeMap;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use http_body::Frame;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sf_members::SessionInfo;
use tokio::sync::mpsc;

use crate::bridges::{BridgeApp, Call, ServerBridges};
use crate::hub::{REQUEST_HEADER, bad, not_from_a_page, reply};
use crate::sign_in::Org;

pub(crate) const SEARCH_PATH: &str = "/_sf/search";
const OPERATION: &str = "search";
const MAJOR: u64 = 1;

const TEXT: usize = 200;
const HITS: usize = 20;
const APP_TIME: Duration = Duration::from_secs(4);
const ANSWER_BYTES: usize = 256 * 1024;
const TITLE: usize = 200;
const EXCERPT: usize = 400;
const DETAIL: usize = 60;
const PATH: usize = 1000;
/// The request: the text, four bytes a character at most, and room around it.
const FORM_BYTES: usize = 4096;

/// Whether the front hands this request whole to [`answer`].
pub(crate) fn takes(request: &Request) -> bool {
    request.method() == Method::POST && request.uri().path() == SEARCH_PATH
}

#[derive(Deserialize)]
struct Asked {
    text: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Hit {
    title: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    excerpt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approximate: Option<bool>,
    /// The page's whole address: the server's, whatever the app wrote here.
    #[serde(skip_deserializing)]
    url: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Backlog,
    Todo,
    Progress,
    Review,
    Done,
    Canceled,
}

#[derive(Deserialize)]
struct Found {
    hits: Vec<Hit>,
    #[serde(default)]
    more: bool,
}

/// The apps asked, then a line per app as it answers.
pub(crate) async fn answer(
    org: Arc<Org>,
    bridges: Arc<ServerBridges>,
    info: SessionInfo,
    request: Request,
) -> Response<Body> {
    if !request.headers().contains_key(REQUEST_HEADER) {
        return not_from_a_page();
    }
    let asked = axum::body::to_bytes(request.into_body(), FORM_BYTES)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<Asked>(&body).ok());
    let input = asked.and_then(|a| {
        let text = a.text.trim();
        let limit = a.limit.unwrap_or(8);
        (!text.is_empty() && text.chars().count() <= TEXT && (1..=HITS).contains(&limit))
            .then(|| json!({ "text": text, "limit": limit }).to_string())
    });
    let Some(input) = input else {
        return bad("Send {\"text\": \"...\"}, 1 to 200 characters.");
    };
    let mut publishing: BTreeMap<String, (BridgeApp, String)> = bridges
        .publishing(OPERATION, MAJOR)
        .into_iter()
        .map(|(app, action)| (app.label.clone(), (app, action)))
        .collect();
    // Only the apps the person may open, as the launcher lists them.
    let targets: Vec<_> = org
        .launcher_apps(&info.person)
        .into_iter()
        .filter_map(|app| publishing.remove(&app.id).map(|target| (app, target)))
        .collect();
    let labels: Vec<&str> = targets.iter().map(|(app, _)| app.id.as_str()).collect();
    // One line per app and the first one: a send never waits.
    let (lines, rest) = mpsc::unbounded_channel();
    let _sent = lines.send(line(&json!({ "apps": labels })));
    let assurance = json!({
        "method": info.assurance.method.as_str(),
        "at": info.assurance.at,
    });
    for (app, (target, action)) in targets {
        let (bridges, lines) = (Arc::clone(&bridges), lines.clone());
        let (input, person, assurance) = (input.clone(), info.person.clone(), assurance.clone());
        tokio::spawn(async move {
            let call = Call {
                target: &target,
                action: &action,
                person: &person,
                input: &input,
                request_id: None,
            };
            let found = tokio::select! {
                answered = tokio::time::timeout(APP_TIME, bridges.run(&call, &assurance)) => {
                    match answered {
                        Ok(Ok((StatusCode::OK, bytes))) => found_in(&bytes, &app.url),
                        _ => None,
                    }
                }
                // The person typed on: the page no longer reads.
                () = lines.closed() => return,
            };
            let _sent = lines.send(line(&found.map_or_else(
                || json!({ "app": app.id, "failed": true }),
                |found| json!({ "app": app.id, "hits": found.hits, "more": found.more }),
            )));
        });
    }
    drop(lines);
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Body::new(Lines(rest)),
    )
        .into_response()
}

fn line(value: &Value) -> Bytes {
    Bytes::from(format!("{value}\n"))
}

/// What an app answered, checked and bounded; `None` when it is not a search answer.
fn found_in(bytes: &[u8], origin: &str) -> Option<Found> {
    if bytes.len() > ANSWER_BYTES {
        return None;
    }
    let mut answer: Value = serde_json::from_slice(bytes).ok()?;
    if answer.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let mut found: Found = serde_json::from_value(answer.get_mut("result")?.take()).ok()?;
    // An address outside the app is no answer at all.
    if !found.hits.iter().all(|hit| inside(&hit.path)) {
        return None;
    }
    found.more |= found.hits.len() > HITS;
    found.hits.retain(|hit| hit.path.len() <= PATH);
    found.hits.truncate(HITS);
    for hit in &mut found.hits {
        cut(&mut hit.title, TITLE);
        if let Some(excerpt) = &mut hit.excerpt {
            cut(excerpt, EXCERPT);
        }
        if let Some(detail) = &mut hit.detail {
            cut(detail, DETAIL);
        }
        hit.url = format!("{origin}{}", hit.path.trim_start_matches('/'));
    }
    Some(found)
}

fn inside(path: &str) -> bool {
    path.strip_prefix('/')
        .is_some_and(|rest| !rest.starts_with(['/', '\\']))
}

fn cut(text: &mut String, max: usize) {
    if text.chars().count() > max {
        *text = text.chars().take(max.saturating_sub(1)).collect();
        text.push('…');
    }
}

/// The lines, sent as they come.
struct Lines(mpsc::UnboundedReceiver<Bytes>);

impl http_body::Body for Lines {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        self.0
            .poll_recv(cx)
            .map(|line| line.map(|l| Ok(Frame::data(l))))
    }
}

/// The answer to any other method on the path.
pub(crate) fn wrong_method() -> Response<Body> {
    reply(
        StatusCode::METHOD_NOT_ALLOWED,
        &json!({ "ok": false, "error": { "code": "BAD_REQUEST", "message": "Search with a POST." } }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(result: &Value) -> Option<Value> {
        let answer = json!({ "ok": true, "result": result }).to_string();
        found_in(answer.as_bytes(), "https://tasks.acme.test/")
            .map(|f| json!({ "hits": f.hits, "more": f.more }))
    }

    #[test]
    fn a_result_gets_the_address_of_its_app() {
        assert_eq!(
            read(&json!({ "hits": [{
                "title": "Label printer", "path": "/issues/OPS-1", "status": "progress",
                "url": "https://evil.test/",
            }] })),
            Some(json!({ "hits": [{
                "title": "Label printer", "path": "/issues/OPS-1", "status": "progress",
                "url": "https://tasks.acme.test/issues/OPS-1",
            }], "more": false }))
        );
    }

    #[test]
    fn what_is_too_long_is_cut_and_what_is_no_answer_refused() {
        let many: Vec<Value> = (0..30)
            .map(|_| json!({ "title": "é".repeat(900), "path": "/" }))
            .collect();
        let found = read(&json!({ "hits": many })).unwrap();
        assert_eq!(found["hits"].as_array().unwrap().len(), HITS);
        assert_eq!(found["more"], true);
        let title = found["hits"][0]["title"].as_str().unwrap();
        assert_eq!(title.chars().count(), TITLE);
        for path in ["https://evil.test", "//evil.test", "/\\evil.test", ""] {
            assert_eq!(
                read(&json!({ "hits": [{ "title": "x", "path": path }] })),
                None
            );
        }
        assert_eq!(read(&json!([])), None);
        assert!(found_in(br#"{"ok":false}"#, "").is_none());
    }
}
