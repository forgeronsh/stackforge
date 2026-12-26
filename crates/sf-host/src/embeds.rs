//! The sites that may show the `embed` pages of an app in a frame, as an admin listed them. Kept
//! in the host's own store, never in the app's data. The same rules as `embeds.ts` of host-core.

use std::path::Path;

use sf_core::host::{ErrorKind, HostError};

use crate::store::Store;

/// The most sites one app may name, as the contract says.
const MOST: usize = 50;

fn store_of(data: &Path) -> Result<Store, HostError> {
    Store::file(&data.join("host.sqlite")).map_err(|e| {
        HostError::new(
            ErrorKind::Internal,
            format!("The sites cannot be read: {e}"),
        )
    })
}

/// Whether `site` is the origin of a site, as the contract (`EmbedSite`) and a
/// `Content-Security-Policy` take it: nothing that could add a rule to the header.
fn is_origin(site: &str) -> bool {
    let (secure, rest) = match (site.strip_prefix("https://"), site.strip_prefix("http://")) {
        (Some(rest), _) => (true, rest),
        (_, Some(rest)) => (false, rest),
        _ => return false,
    };
    let (host, port) = rest
        .split_once(':')
        .map_or((rest, None), |(h, p)| (h, Some(p)));
    let label = |label: &str| {
        !label.is_empty()
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let local = host == "localhost"
        || host
            .strip_suffix(".localhost")
            .is_some_and(|name| !name.contains('.'));
    site.len() <= 264
        && host.split('.').all(label)
        && (secure || local)
        && port.is_none_or(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

/// The sites that may show the app whose host keeps its data in `data` (`admin.embeds.get`). The
/// server may be running.
///
/// # Errors
/// When the data cannot be read.
pub fn read_embeds(data: &Path) -> Result<Vec<String>, HostError> {
    store_of(data)?.embeds()
}

/// Replaces them (`admin.embeds.set`), and returns them in order. A server that runs follows it
/// at once.
///
/// # Errors
/// When one is not the origin of a site, or the data cannot be written.
pub fn set_embeds(data: &Path, sites: &[String]) -> Result<Vec<String>, HostError> {
    let refused = |message| Err(HostError::new(ErrorKind::PreconditionFailed, message));
    if let Some(wrong) = sites.iter().find(|site| !is_origin(site)) {
        return refused(format!(
            "`{wrong}` is not the address of a site: write https://www.example.com, without a path."
        ));
    }
    if sites.len() > MOST {
        return refused(format!("An app names {MOST} sites at most."));
    }
    let store = store_of(data)?;
    store.set_embeds(sites)?;
    store.embeds()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_origin_of_a_site_and_nothing_a_header_would_read() {
        for good in [
            "https://www.example.com",
            "https://example.com:8443",
            "http://localhost:3000",
            "http://shop.localhost",
        ] {
            assert!(is_origin(good), "{good}");
        }
        for bad in [
            "",
            "*",
            "https://",
            "https://*",
            "https://a..b",
            "https://Example.com",
            "http://example.com",
            "https://example.com/",
            "https://example.com:",
            "https://example.com:99x",
            "https://a.com https://b.com",
            "https://a.com; script-src *",
            "http://a.b.localhost",
            "http://notlocalhost",
        ] {
            assert!(!is_origin(bad), "{bad}");
        }
    }
}
