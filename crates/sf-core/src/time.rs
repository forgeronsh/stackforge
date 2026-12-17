//! Durations as the terminal writes them: `48ms` under a second, `1.8s` above, `38s` past ten.

use std::time::Duration;

/// A duration for a human: milliseconds under one second, one decimal under ten seconds.
#[must_use]
pub fn human(duration: Duration) -> String {
    let ms = duration.as_millis();
    if ms < 1000 {
        format!("{ms}ms")
    } else if ms < 10_000 {
        let tenths = ms / 100;
        format!("{}.{}s", tenths / 10, tenths % 10)
    } else {
        format!("{}s", ms / 1000)
    }
}

#[cfg(test)]
mod tests {
    use super::human;
    use std::time::Duration;

    #[test]
    fn writes_the_three_ranges() {
        assert_eq!(human(Duration::from_millis(48)), "48ms");
        assert_eq!(human(Duration::from_millis(1849)), "1.8s");
        assert_eq!(human(Duration::from_millis(38_120)), "38s");
    }
}
