//! Whether an app is paused (C9): a stop order of Forgeron names its live version, or its own
//! Organization paused it. A paused app keeps its data and runs nothing. The answer is worked out
//! from what is held now, so a safe version going live ends a pause of Forgeron by itself. The
//! same rules as host-core's `install/pause.ts`.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sf_contract::stop_order::{StopOrder, StopOrderReason};
use sf_contract::trust_root::{TrustAuthority, TrustRoot};

use crate::Release;

/// Whether nobody pauses `app`: an Organization always keeps its hub and Administration.
#[must_use]
pub fn never_paused(app: &str) -> bool {
    matches!(app, "forgeron.hub" | "forgeron.admin")
}

/// How long an owner may run a stopped version again: time to move off it.
pub const RESUME_HOURS: i64 = 72;

/// Why an app is paused, as its people and admins read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPause {
    /// `forgeron` or `organization`.
    pub by: &'static str,
    /// The order's reason, or `organization`.
    pub reason: String,
    pub message: Option<String>,
    pub since: DateTime<Utc>,
    /// Forgeron's order, and the version it says is safe.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safe_version: Option<String>,
}

/// A pause an owner set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Paused {
    pub message: Option<String>,
    pub at: DateTime<Utc>,
}

/// What an owner decided about one app.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct OwnPause {
    /// Set while they keep it paused.
    pub paused: Option<Paused>,
    /// The orders of Forgeron they run the app in spite of, and until when.
    pub resumed: BTreeMap<String, DateTime<Utc>>,
}

/// The orders that name `live`. A version only its own Organization sealed is that
/// Organization's business.
#[must_use]
pub fn stops_of<'a>(
    live: &Release,
    orders: &'a [StopOrder],
    root: &TrustRoot,
) -> Vec<&'a StopOrder> {
    let own: BTreeSet<&str> = root
        .authorities
        .iter()
        .filter_map(|a| match a {
            TrustAuthority::OrganizationAuthority(o) => Some(o.id.as_str()),
            TrustAuthority::ForgeronAuthority(_) => None,
        })
        .collect();
    let only_own =
        !live.sealed_by.is_empty() && live.sealed_by.iter().all(|id| own.contains(id.as_str()));
    if only_own || never_paused(&live.app_id) {
        return Vec::new();
    }
    orders
        .iter()
        .filter(|o| *o.app == live.app_id && o.versions.iter().any(|v| *v.digest == live.digest))
        .collect()
}

/// The pause of an app now (`true`), or the one to come when an owner's [`RESUME_HOURS`] run
/// out (`false`, its `since` in the future); `None` when nothing pauses it.
#[must_use]
pub fn pause_of(
    stops: &[&StopOrder],
    own: &OwnPause,
    now: DateTime<Utc>,
) -> Option<(bool, AppPause)> {
    // Never for malware, whatever was written down.
    let until = |o: &StopOrder| {
        (o.reason != StopOrderReason::Malware)
            .then(|| own.resumed.get(o.id.as_str()).copied())
            .flatten()
    };
    let by_forgeron = |o: &StopOrder| AppPause {
        by: "forgeron",
        reason: o.reason.to_string(),
        message: Some(o.message.to_string()),
        since: until(o).unwrap_or(o.issued_at),
        order: Some(o.id.to_string()),
        safe_version: o.safe_version.as_ref().map(|v| v.to_string()),
    };
    if let Some(stop) = stops.iter().find(|o| until(o).is_none_or(|at| at <= now)) {
        return Some((true, by_forgeron(stop)));
    }
    if let Some(Paused { message, at }) = &own.paused {
        let pause = AppPause {
            by: "organization",
            reason: "organization".to_owned(),
            message: message.clone(),
            since: *at,
            order: None,
            safe_version: None,
        };
        return Some((true, pause));
    }
    stops
        .iter()
        .map(|o| by_forgeron(o))
        .min_by_key(|p| p.since)
        .map(|next| (false, next))
}

/// What an owner's wish to pause (`paused`) or run again makes of `own`. In spite of a stop
/// order it runs [`RESUME_HOURS`] hours, to move off the version, and never for malware.
///
/// # Errors
/// Why not, for the owner.
pub fn decide(
    live: &Release,
    stops: &[&StopOrder],
    own: &OwnPause,
    paused: bool,
    message: Option<String>,
    now: DateTime<Utc>,
) -> Result<OwnPause, String> {
    if never_paused(&live.app_id) {
        return Err(format!("{} is never paused.", live.app_id));
    }
    if paused {
        return Ok(OwnPause {
            paused: Some(Paused { message, at: now }),
            resumed: own.resumed.clone(),
        });
    }
    if let Some(harmful) = stops.iter().find(|o| o.reason == StopOrderReason::Malware) {
        let such = harmful
            .safe_version
            .as_ref()
            .map_or_else(String::new, |v| format!(", such as {}", v.as_str()));
        return Err(format!(
            "Forgeron stopped {} because it does harm: go to another version{such}.",
            live.version
        ));
    }
    if !stops.is_empty() && message.is_none() {
        return Err(
            "Say why it must run in spite of Forgeron's order: its history keeps it.".to_owned(),
        );
    }
    let until = now + Duration::hours(RESUME_HOURS);
    Ok(OwnPause {
        paused: None,
        resumed: stops.iter().map(|o| (o.id.to_string(), until)).collect(),
    })
}

/// Why an app is paused, in a sentence or two for the people who meet it.
#[must_use]
pub fn pause_text(pause: &AppPause, name: &str) -> String {
    let who = if pause.by == "forgeron" {
        format!("{name} is paused by Forgeron")
    } else {
        format!("{name} is paused")
    };
    let why = match pause.reason.as_str() {
        "malware" => "this version does harm",
        "key-compromise" => "this version was signed with a stolen key",
        "vulnerability" => "this version has a flaw that is being used against it",
        _ => "an admin of the Organization stopped it",
    };
    let more = pause
        .message
        .as_ref()
        .map_or_else(String::new, |m| format!(" {m}"));
    format!("{who}: {why}.{more}")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const DIGEST: &str = "sha256:5f3a9a1c0b8e7d6f4a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f";
    const ID: &str = "stop_01JFXAAAAAAAAAAAAAAAAAAAAA";

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    fn order(reason: &str) -> StopOrder {
        serde_json::from_value(json!({
            "format": "stackforge.stop-order/1", "id": ID, "app": "nordlys.crm",
            "versions": [{ "version": "1.0.0", "digest": DIGEST }],
            "reason": reason, "message": "It sends your contacts away.",
            "safeVersion": "1.0.1", "issuedAt": "2026-12-17T11:00:00Z"
        }))
        .unwrap()
    }

    fn live(app: &str) -> Release {
        serde_json::from_value(json!({
            "digest": DIGEST, "appId": app, "version": "1.0.0", "distribution": "catalog",
            "sealedBy": ["forgeron-release"], "migrations": [], "permissions": {},
            "receivedAt": "2026-12-16T12:00:00Z"
        }))
        .unwrap()
    }

    #[test]
    fn an_owner_runs_a_stopped_version_for_72_hours_and_never_malware() {
        let now = at("2026-12-17T12:00:00Z");
        let live = live("nordlys.crm");
        let flaw = order("vulnerability");
        let stops = [&flaw];
        let own = OwnPause::default();
        let (active, pause) = pause_of(&stops, &own, now).unwrap();
        assert!(active);
        assert_eq!(
            (pause.by, pause.safe_version.as_deref()),
            ("forgeron", Some("1.0.1"))
        );
        assert!(decide(&live, &stops, &own, false, None, now).is_err());
        let own = decide(&live, &stops, &own, false, Some("Payroll".into()), now).unwrap();
        let (active, next) = pause_of(&stops, &own, now).unwrap();
        assert!(!active);
        assert_eq!(next.since, at("2026-12-20T12:00:00Z"));
        assert!(pause_of(&stops, &own, next.since).unwrap().0);
        // The same words written down do nothing for malware.
        let harm = order("malware");
        assert!(pause_of(&[&harm], &own, now).unwrap().0);
        assert!(decide(&live, &[&harm], &own, false, Some("Payroll".into()), now).is_err());
    }

    #[test]
    fn an_owner_pauses_any_app_but_the_hub_and_administration() {
        let now = at("2026-12-17T12:00:00Z");
        let own = OwnPause::default();
        let paused = decide(&live("nordlys.crm"), &[], &own, true, None, now).unwrap();
        let (active, pause) = pause_of(&[], &paused, now).unwrap();
        assert!(active);
        assert_eq!(
            pause_text(&pause, "CRM"),
            "CRM is paused: an admin of the Organization stopped it."
        );
        let again = decide(&live("nordlys.crm"), &[], &paused, false, None, now).unwrap();
        assert_eq!(pause_of(&[], &again, now), None);
        assert!(decide(&live("forgeron.admin"), &[], &own, true, None, now).is_err());
    }
}
