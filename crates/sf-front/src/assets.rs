//! The bundle's `assets/` as the browser sees them, with the same rules as the static assets of
//! the cloud runtime, so that an app behaves the same in dev, on a server and in Forgeron Cloud:
//!
//! 1. The runtime's own paths (`/api`, `/mcp`, `/cli`, `/__stackforge`) always go to the app.
//! 2. So does a `GET` or `HEAD` at the path of a `route()` of the app, as the build lists them
//!    in `assets/_sf/routes.json` ([`crate::routes`]).
//! 3. A `GET` or `HEAD` that names a file of `assets/` gets the file (`/` and `dir/` get their
//!    `index.html`).
//! 4. A page load (`Sec-Fetch-Mode: navigate`, or a `GET` that accepts HTML) gets `index.html`:
//!    the pages are drawn in the browser, which reads the path itself.
//! 5. Anything else goes to the app.
//!
//! Files under `/_sf/pages/` have a hash in their name: cached for a year. Every other file is
//! revalidated, with an `ETag` (the file's SHA-256), and a matching `If-None-Match` gets a 304.
//! No page of another address may show an app's page in a frame, but for the `embed` pages at its
//! public address, for the sites an admin listed (`public.rs`).

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Method, Response, StatusCode, header};
use sha2::{Digest, Sha256};

/// Paths that belong to the runtime: never answered from `assets/`.
pub const APP_PATHS: [&str; 4] = ["/api", "/mcp", "/cli", "/__stackforge"];
/// Where the build puts the pages' module and stylesheet, hashed.
pub const IMMUTABLE_PREFIX: &str = "/_sf/pages/";
/// Where the build puts what the public address serves of the pages open to anyone.
pub const PUBLIC_PREFIX: &str = "/_sf/public/";
/// Of it, their module and stylesheet, hashed.
const PUBLIC_IMMUTABLE_PREFIX: &str = "/_sf/public/pages/";

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const REVALIDATE: &str = "no-cache";

/// What answers a request.
#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    /// A file of `assets/`; `page` when it stands for a page path (rule 4).
    File { path: PathBuf, page: bool },
    /// The app.
    App,
}

/// Which of the rules above answers `path`.
#[must_use]
pub fn answer(assets: Option<&Path>, method: &Method, path: &str, headers: &HeaderMap) -> Answer {
    let Some(root) = assets else {
        return Answer::App;
    };
    if is_app_path(path) || (method != Method::GET && method != Method::HEAD) {
        return Answer::App;
    }
    if crate::routes::answers(root, path) {
        return Answer::App;
    }
    if let Some(file) = file_for(root, path) {
        return Answer::File {
            path: file,
            page: false,
        };
    }
    let index = root.join("index.html");
    if is_navigation(method, headers) && index.is_file() {
        return Answer::File {
            path: index,
            page: true,
        };
    }
    Answer::App
}

#[must_use]
pub fn is_app_path(path: &str) -> bool {
    APP_PATHS.iter().any(|p| {
        path == *p
            || path
                .strip_prefix(p)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// Whether a request loads a page in the browser (rather than fetching data).
#[must_use]
pub fn is_navigation(method: &Method, headers: &HeaderMap) -> bool {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    match header("sec-fetch-mode").as_str() {
        "navigate" => true,
        "" => method == Method::GET && header("accept").contains("text/html"),
        _ => false,
    }
}

pub(crate) fn file_for(root: &Path, path: &str) -> Option<PathBuf> {
    let mut relative = path.trim_start_matches('/').to_owned();
    if relative.is_empty() || relative.ends_with('/') {
        relative.push_str("index.html");
    }
    let relative = Path::new(&relative);
    // Only plain names: no `..`, no root, no prefix, nothing hidden.
    let plain = relative.components().all(|c| match c {
        Component::Normal(name) => !name.to_string_lossy().starts_with('.'),
        _ => false,
    });
    if !plain {
        return None;
    }
    let file = root.join(relative);
    file.is_file().then_some(file)
}

/// The file as a response: cache headers, `ETag`, 304, no body for `HEAD`. `inject` goes before
/// `</body>` of an HTML file (the dev reload script).
pub async fn serve(
    file: &Path,
    request_path: &str,
    method: &Method,
    headers: &HeaderMap,
    inject: Option<&str>,
) -> Response<Body> {
    let Ok(mut bytes) = tokio::fs::read(file).await else {
        return plain(StatusCode::NOT_FOUND, "Not found.");
    };
    let kind = content_type(file);
    if let Some(script) = inject.filter(|_| kind.starts_with("text/html")) {
        bytes = inject_before_body_end(&bytes, script);
    }
    let etag = etag(&bytes);
    let immutable = [IMMUTABLE_PREFIX, PUBLIC_IMMUTABLE_PREFIX]
        .iter()
        .any(|prefix| request_path.starts_with(prefix));
    let fresh = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(',').any(|t| t.trim() == etag || t.trim() == "*"));
    let length = bytes.len();
    let (status, body) = if fresh {
        (StatusCode::NOT_MODIFIED, Body::empty())
    } else if method == Method::HEAD {
        (StatusCode::OK, Body::empty())
    } else {
        (StatusCode::OK, Body::from(bytes))
    };
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if immutable { IMMUTABLE } else { REVALIDATE }),
    );
    if let Ok(value) = HeaderValue::from_str(&etag) {
        h.insert(header::ETAG, value);
    }
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if kind.starts_with("text/html") {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'self'"),
        );
    }
    if status == StatusCode::OK && method == Method::HEAD {
        h.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    }
    response
}

fn etag(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("\"{hex}\"")
}

fn inject_before_body_end(html: &[u8], script: &str) -> Vec<u8> {
    let text = String::from_utf8_lossy(html);
    let tag = format!("<script>{script}</script>");
    match text.rfind("</body>") {
        Some(at) => {
            let (head, tail) = text.split_at(at);
            format!("{head}{tag}{tail}").into_bytes()
        }
        None => format!("{text}{tag}").into_bytes(),
    }
}

fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut response = Response::new(Body::from(text));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}

/// The media type of a file, by its extension.
#[must_use]
pub fn content_type(file: &Path) -> &'static str {
    match file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (k, v) in pairs {
            map.insert(*k, HeaderValue::from_static(v));
        }
        map
    }

    fn assets() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("_sf/pages")).unwrap();
        std::fs::write(dir.path().join("index.html"), "<html><body></body></html>").unwrap();
        std::fs::write(dir.path().join("_sf/pages/app-abc.js"), "x").unwrap();
        std::fs::write(dir.path().join("logo.svg"), "<svg/>").unwrap();
        std::fs::write(dir.path().join(".secret"), "no").unwrap();
        dir
    }

    #[test]
    fn follows_the_rules_of_the_cloud_runtime() {
        let dir = assets();
        let root = Some(dir.path());
        let nav = headers(&[("sec-fetch-mode", "navigate")]);
        let html = headers(&[("accept", "text/html,*/*")]);
        let fetch = headers(&[("sec-fetch-mode", "cors"), ("accept", "*/*")]);
        let get = Method::GET;
        let file = |p: &str, page| Answer::File {
            path: dir.path().join(p),
            page,
        };
        assert_eq!(answer(root, &get, "/", &fetch), file("index.html", false));
        assert_eq!(
            answer(root, &get, "/logo.svg", &fetch),
            file("logo.svg", false)
        );
        assert_eq!(
            answer(root, &get, "/notes/42", &nav),
            file("index.html", true)
        );
        assert_eq!(
            answer(root, &get, "/notes/42", &html),
            file("index.html", true)
        );
        // a fetch from a page, a POST, the runtime's paths: the app
        assert_eq!(answer(root, &get, "/notes/42", &fetch), Answer::App);
        assert_eq!(answer(root, &Method::POST, "/logo.svg", &nav), Answer::App);
        for path in [
            "/api/x.list",
            "/mcp",
            "/cli/run",
            "/__stackforge/health",
            "/api",
        ] {
            assert_eq!(answer(root, &get, path, &nav), Answer::App, "{path}");
        }
        // `/apikeys` is a page, not the API
        assert_eq!(
            answer(root, &get, "/apikeys", &nav),
            file("index.html", true)
        );
        // the path of a route: the app, even for a page load
        std::fs::write(
            dir.path().join("_sf/routes.json"),
            r#"["/notes.csv","/planning/:key.ics"]"#,
        )
        .unwrap();
        for path in ["/notes.csv", "/planning/k1.ics"] {
            assert_eq!(answer(root, &get, path, &nav), Answer::App, "{path}");
        }
        assert_eq!(
            answer(root, &get, "/planning/k1", &nav),
            file("index.html", true)
        );
        // nothing hidden, nothing outside
        assert_eq!(answer(root, &get, "/.secret", &fetch), Answer::App);
        assert_eq!(answer(root, &get, "/../etc/passwd", &fetch), Answer::App);
        assert_eq!(answer(None, &get, "/", &nav), Answer::App);
    }

    #[tokio::test]
    async fn caches_hashed_files_and_revalidates_the_rest() {
        let dir = assets();
        let get = Method::GET;
        let none = HeaderMap::new();
        let js = serve(
            &dir.path().join("_sf/pages/app-abc.js"),
            "/_sf/pages/app-abc.js",
            &get,
            &none,
            None,
        )
        .await;
        assert_eq!(js.headers()[header::CACHE_CONTROL], IMMUTABLE);
        assert_eq!(
            js.headers()[header::CONTENT_TYPE],
            "text/javascript; charset=utf-8"
        );
        let svg = serve(&dir.path().join("logo.svg"), "/logo.svg", &get, &none, None).await;
        assert_eq!(svg.headers()[header::CACHE_CONTROL], REVALIDATE);
        let tag = svg.headers()[header::ETAG].to_str().unwrap().to_owned();
        let again = headers(&[]);
        let mut again = again;
        again.insert(header::IF_NONE_MATCH, HeaderValue::from_str(&tag).unwrap());
        let cached = serve(
            &dir.path().join("logo.svg"),
            "/logo.svg",
            &get,
            &again,
            None,
        )
        .await;
        assert_eq!(cached.status(), StatusCode::NOT_MODIFIED);
        let head = serve(
            &dir.path().join("logo.svg"),
            "/logo.svg",
            &Method::HEAD,
            &none,
            None,
        )
        .await;
        assert_eq!(head.headers()[header::CONTENT_LENGTH], "6");
    }

    #[tokio::test]
    async fn injects_the_dev_script_in_html_only() {
        use http_body_util::BodyExt;
        let dir = assets();
        let get = Method::GET;
        let none = HeaderMap::new();
        let page = serve(
            &dir.path().join("index.html"),
            "/",
            &get,
            &none,
            Some("reload()"),
        )
        .await;
        assert_eq!(
            page.headers()[header::CONTENT_SECURITY_POLICY],
            "frame-ancestors 'self'"
        );
        let body = page.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            body.as_ref(),
            b"<html><body><script>reload()</script></body></html>"
        );
        let svg = serve(
            &dir.path().join("logo.svg"),
            "/logo.svg",
            &get,
            &none,
            Some("reload()"),
        )
        .await;
        let body = svg.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body.as_ref(), b"<svg/>");
    }
}
