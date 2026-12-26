//! The paths of an app's `route()`: `/deals.csv`, `/planning/:key.ics`, `/files/*`. The app's
//! server and the cloud's front door read them the same way (`packages/contracts/src/manifest/
//! route-path.ts`, `fixtures/route-paths.json`): a `:name` takes one segment, with what may
//! follow it after a dot; a final `*` takes the rest.

use std::path::Path;

/// Where the build lists, under `assets/`, the paths that answer a GET.
const ROUTES_FILE: &str = "_sf/routes.json";

/// Whether a route of the app whose files are in `assets` answers a GET of `pathname`.
#[must_use]
pub fn answers(assets: &Path, pathname: &str) -> bool {
    let Ok(list) = std::fs::read(assets.join(ROUTES_FILE)) else {
        return false;
    };
    serde_json::from_slice::<Vec<String>>(&list)
        .is_ok_and(|paths| paths.iter().any(|path| takes(path, pathname)))
}

/// Whether `path`, as a route declares it, takes `pathname`, as a request has it.
#[must_use]
pub fn takes(path: &str, pathname: &str) -> bool {
    let mut parts = segments(pathname);
    for segment in segments(path) {
        if segment == "*" {
            return true;
        }
        let Some(part) = parts.next() else {
            return false;
        };
        let taken = match segment.strip_prefix(':') {
            Some(param) => {
                let ending = param.find('.').and_then(|at| param.get(at..)).unwrap_or("");
                part.len() > ending.len() && part.ends_with(ending)
            }
            None => segment.as_bytes() == decoded(part),
        };
        if !taken {
            return false;
        }
    }
    parts.next().is_none()
}

/// The most precise of the declared paths that take `pathname`, as the pages' router picks it:
/// `/deals/export` before `/deals/:id` before `/deals/*`.
#[must_use]
pub(crate) fn most_precise<'a>(
    paths: impl Iterator<Item = &'a str>,
    pathname: &str,
) -> Option<&'a str> {
    let weight = |segment: &str| match segment.strip_prefix(':') {
        Some(param) if param.contains('.') => 3,
        Some(_) => 2,
        None if segment == "*" => 1,
        None => 4,
    };
    paths
        .filter(|path| takes(path, pathname))
        .max_by_key(|path| segments(path).map(weight).collect::<Vec<u8>>())
}

fn segments(path: &str) -> impl Iterator<Item = &str> {
    path.split('/').filter(|s| !s.is_empty())
}

/// Percent-decoding, a `%` that starts no pair of digits kept as it is: it equals no segment a
/// route may declare.
fn decoded(part: &str) -> Vec<u8> {
    let mut bytes = part.bytes();
    let mut out = Vec::with_capacity(part.len());
    while let Some(byte) = bytes.next() {
        let mut ahead = bytes.clone();
        let pair = (byte == b'%')
            .then(|| Some((digit(ahead.next()?)?, digit(ahead.next()?)?)))
            .flatten();
        if let Some((high, low)) = pair {
            out.push(high << 4 | low);
            bytes = ahead;
        } else {
            out.push(byte);
        }
    }
    out
}

fn digit(byte: u8) -> Option<u8> {
    u8::try_from(char::from(byte).to_digit(16)?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_most_precise_path() {
        let pick =
            |pathname| most_precise(["/:any", "/chat", "/a/*", "/a/:b"].into_iter(), pathname);
        assert_eq!(pick("/chat"), Some("/chat"));
        assert_eq!(pick("/other"), Some("/:any"));
        assert_eq!(pick("/a/b"), Some("/a/:b"));
        assert_eq!(pick("/a/b/c"), Some("/a/*"));
        assert_eq!(pick("/x/y"), None);
    }

    #[test]
    fn reads_paths_as_the_apps_server_does() {
        let vectors: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../fixtures/route-paths.json")).unwrap();
        assert!(!vectors.is_empty());
        for v in &vectors {
            let (path, pathname) = (v["path"].as_str().unwrap(), v["pathname"].as_str().unwrap());
            assert_eq!(takes(path, pathname), !v["params"].is_null(), "{v}");
        }
    }
}
