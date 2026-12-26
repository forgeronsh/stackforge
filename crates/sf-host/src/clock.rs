//! The host's clock. A recording fixes it, so that every timestamp and duration replays exactly;
//! the Local Runtime reads the system clock.

use std::time::Instant;

/// Where the host reads the time.
#[derive(Debug, Clone)]
pub enum Clock {
    /// Always this instant (RFC 3339, UTC), and every duration is 0.
    Fixed(String),
    System,
}

/// When a call started, to measure `duration_ms`.
#[derive(Debug, Clone, Copy)]
pub struct Started(Option<Instant>);

impl Clock {
    /// Now, RFC 3339 in UTC with a `Z`, milliseconds only when not zero (as `toISOString`
    /// without `.000`).
    #[must_use]
    pub fn now(&self) -> String {
        match self {
            Self::Fixed(at) => at.clone(),
            Self::System => format_timestamp(jiff::Timestamp::now()),
        }
    }

    #[must_use]
    pub fn started(&self) -> Started {
        match self {
            Self::Fixed(_) => Started(None),
            Self::System => Started(Some(Instant::now())),
        }
    }

    /// Milliseconds since `started` (three decimals), the integer 0 on a fixed clock, as JSON.
    #[must_use]
    pub fn elapsed_ms(&self, started: Started) -> serde_json::Value {
        started.0.map_or(serde_json::json!(0), |at| {
            serde_json::json!((at.elapsed().as_secs_f64() * 1_000_000.0).round() / 1000.0)
        })
    }
}

/// A timestamp as the host writes it.
#[must_use]
pub fn format_timestamp(at: jiff::Timestamp) -> String {
    let millis = at.subsec_millisecond();
    let at = at.strftime("%Y-%m-%dT%H:%M:%S").to_string();
    if millis == 0 {
        format!("{at}Z")
    } else {
        format!("{at}.{millis:03}Z")
    }
}

/// `at` plus `seconds`, as the host writes it.
#[must_use]
pub fn add_seconds(at: &str, seconds: i64) -> Option<String> {
    let at: jiff::Timestamp = at.parse().ok()?;
    at.checked_add(jiff::SignedDuration::from_secs(seconds))
        .ok()
        .map(format_timestamp)
}

/// Whether `a` comes before `b`; false when one of them is no time.
#[must_use]
pub fn is_before(a: &str, b: &str) -> bool {
    let read = |at: &str| at.parse::<jiff::Timestamp>().ok();
    matches!((read(a), read(b)), (Some(a), Some(b)) if a < b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_timestamps_as_javascript_does() {
        assert_eq!(
            add_seconds("2026-12-17T09:00:00Z", 120).as_deref(),
            Some("2026-12-17T09:02:00Z")
        );
        let at: jiff::Timestamp = "2026-12-17T09:00:00.250Z".parse().unwrap();
        assert_eq!(format_timestamp(at), "2026-12-17T09:00:00.250Z");
    }
}
