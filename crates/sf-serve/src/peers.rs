//! Whose apps a bridge joins, in `bridge-peers.json` of the state folder. A bridge is approved
//! between two apps of two developers: when another developer takes the identifier of one of them,
//! the bridge stops until an admin approves the consumer again. The Organization Host keeps the
//! same in `sf_bridge_peer`.

use std::collections::BTreeMap;
use std::io::{self, Write as _};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

/// Whose app it is, as its live version proves it.
#[derive(Debug, Clone, Default)]
pub(crate) struct Side {
    /// `official`, `organization:<handle>` or `person:<account>`; `None` when no seal proves it.
    pub developer: Option<String>,
    /// When an admin last said yes to the app and its bridges (RFC 3339, UTC).
    pub approved_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Pair {
    app: Option<String>,
    peer: Option<String>,
    /// The approval of the consumer it was kept under: a later one starts again.
    approved: Option<String>,
}

/// The developers of both ends of each bridge, by consumer then provider.
#[derive(Debug)]
pub(crate) struct Peers {
    path: PathBuf,
    pairs: Mutex<BTreeMap<String, BTreeMap<String, Pair>>>,
}

impl Peers {
    /// # Errors
    /// When the file is there and does not read: starting without it would forget every approval.
    pub(crate) fn open(path: PathBuf) -> io::Result<Self> {
        let pairs = match std::fs::read(&path) {
            Ok(text) => serde_json::from_slice(&text)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => BTreeMap::new(),
            Err(e) => return Err(e),
        };
        Ok(Self {
            path,
            pairs: Mutex::new(pairs),
        })
    }

    /// Whether the bridge still joins the apps of the same two developers as when it was
    /// approved. The first time, they are kept. From then on, a developer no seal proves is
    /// another one.
    ///
    /// # Errors
    /// When what it learnt cannot be written.
    pub(crate) fn same(
        &self,
        (app, consumer): (&str, &Side),
        (peer, provider): (&str, &Side),
    ) -> io::Result<bool> {
        let mut pairs = self.pairs.lock().unwrap_or_else(PoisonError::into_inner);
        let before = pairs.get(app).and_then(|peers| peers.get(peer));
        let kept = before
            .filter(|pair| consumer.approved_at <= pair.approved)
            .cloned()
            .unwrap_or_else(|| Pair {
                approved: consumer.approved_at.clone(),
                ..Pair::default()
            });
        let differs = |now: &Option<String>, then: &Option<String>| then.is_some() && now != then;
        if differs(&consumer.developer, &kept.app) || differs(&provider.developer, &kept.peer) {
            return Ok(false);
        }
        let next = Pair {
            app: kept.app.or_else(|| consumer.developer.clone()),
            peer: kept.peer.or_else(|| provider.developer.clone()),
            approved: kept.approved,
        };
        let nothing = next.app.is_none() && next.peer.is_none();
        if before == Some(&next) || (before.is_none() && nothing) {
            return Ok(true);
        }
        let mut all = pairs.clone();
        all.entry(app.to_owned())
            .or_default()
            .insert(peer.to_owned(), next);
        self.save(&all)?;
        *pairs = all;
        Ok(true)
    }

    fn save(&self, pairs: &BTreeMap<String, BTreeMap<String, Pair>>) -> io::Result<()> {
        let beside = self.path.with_extension("json.next");
        let mut file = std::fs::File::create(&beside)?;
        file.write_all(&serde_json::to_vec_pretty(pairs)?)?;
        file.sync_all()?;
        std::fs::rename(&beside, &self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn side(developer: Option<&str>, approved_at: &str) -> Side {
        Side {
            developer: developer.map(str::to_owned),
            approved_at: Some(approved_at.to_owned()),
        }
    }

    #[test]
    fn another_developer_waits_for_a_new_approval() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bridge-peers.json");
        let peers = Peers::open(path.clone()).unwrap();
        let notes = side(Some("official"), "2026-12-01T00:00:00Z");
        let tasks = side(Some("person:acc_1"), "2026-12-01T00:00:00Z");
        let taken = side(Some("person:acc_2"), "2026-12-09T00:00:00Z");
        assert!(
            peers
                .same(("a.notes", &notes), ("b.tasks", &tasks))
                .unwrap()
        );
        assert!(
            !peers
                .same(("a.notes", &notes), ("b.tasks", &taken))
                .unwrap()
        );
        // Kept across a restart. Once known, a developer no seal proves is another one.
        let peers = Peers::open(path).unwrap();
        assert!(
            !peers
                .same(("a.notes", &notes), ("b.tasks", &taken))
                .unwrap()
        );
        let unproven = side(None, "2026-12-01T00:00:00Z");
        assert!(
            !peers
                .same(("a.notes", &notes), ("b.tasks", &unproven))
                .unwrap()
        );
        assert!(
            !peers
                .same(("a.notes", &unproven), ("b.tasks", &tasks))
                .unwrap()
        );
        // Never known: accepted, then kept as soon as a seal proves it.
        for (provider, joined) in [(&unproven, true), (&tasks, true), (&unproven, false)] {
            let same = peers.same(("a.notes", &notes), ("c.crm", provider));
            assert_eq!(same.unwrap(), joined);
        }
        // The consumer approved again, and then an older version of it put back.
        let again = side(Some("official"), "2026-12-10T00:00:00Z");
        assert!(
            peers
                .same(("a.notes", &again), ("b.tasks", &taken))
                .unwrap()
        );
        assert!(
            !peers
                .same(("a.notes", &notes), ("b.tasks", &tasks))
                .unwrap()
        );
    }
}
