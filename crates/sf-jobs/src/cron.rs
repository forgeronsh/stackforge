//! Five-field crons (`manifest.jobs[].cron`) in a time zone: minute, hour, day of month, month,
//! day of week. Lists, ranges, steps and three-letter names; when both the day of month and the
//! day of week are restricted, either one matching is enough (as cron does).

use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};

/// A parsed cron.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cron {
    minutes: Vec<bool>,
    hours: Vec<bool>,
    days: Vec<bool>,
    months: Vec<bool>,
    weekdays: Vec<bool>,
    days_restricted: bool,
    weekdays_restricted: bool,
}

/// Why a cron could not be read.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("cron `{expression}`: {reason}")]
pub struct CronError {
    pub expression: String,
    pub reason: String,
}

const MONTHS: &[&str] = &[
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const WEEKDAYS: &[&str] = &["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

fn value(text: &str, names: &[&str], offset: u32) -> Option<u32> {
    if let Ok(n) = text.parse::<u32>() {
        return Some(n);
    }
    let lower = text.to_ascii_lowercase();
    names
        .iter()
        .position(|n| *n == lower)
        .and_then(|i| u32::try_from(i).ok())
        .map(|i| i + offset)
}

/// One field: a set of allowed values in `min..=max`.
fn field(text: &str, min: u32, max: u32, names: &[&str], offset: u32) -> Result<Vec<bool>, String> {
    let mut allowed = vec![false; usize::try_from(max).unwrap_or_default() + 1];
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (
                range,
                step.parse::<u32>()
                    .ok()
                    .filter(|s| *s > 0)
                    .ok_or_else(|| format!("bad step in `{part}`"))?,
            ),
            None => (part, 1),
        };
        let (from, to) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            let a = value(a, names, offset).ok_or_else(|| format!("bad value `{a}`"))?;
            let b = value(b, names, offset).ok_or_else(|| format!("bad value `{b}`"))?;
            (a, b)
        } else {
            let a = value(range, names, offset).ok_or_else(|| format!("bad value `{range}`"))?;
            // `5/15` means from 5 to the end, every 15.
            (a, if part.contains('/') { max } else { a })
        };
        if from < min || to > max || from > to {
            return Err(format!("`{part}` is outside {min}-{max}"));
        }
        let mut v = from;
        while v <= to {
            if let Some(slot) = allowed.get_mut(usize::try_from(v).unwrap_or_default()) {
                *slot = true;
            }
            v += step;
        }
    }
    Ok(allowed)
}

fn has(set: &[bool], v: i8) -> bool {
    usize::try_from(v)
        .ok()
        .and_then(|i| set.get(i))
        .copied()
        .unwrap_or(false)
}

impl Cron {
    /// Reads a five-field cron.
    ///
    /// # Errors
    /// When the expression does not have five valid fields.
    pub fn parse(expression: &str) -> Result<Self, CronError> {
        let error = |reason: String| CronError {
            expression: expression.to_owned(),
            reason,
        };
        let parts: Vec<&str> = expression.split_whitespace().collect();
        let [minute, hour, day, month, weekday] = parts.as_slice() else {
            return Err(error("a cron has five fields".into()));
        };
        let mut weekdays = field(weekday, 0, 7, WEEKDAYS, 0).map_err(error)?;
        // 7 is Sunday too.
        if weekdays.get(7).copied().unwrap_or(false)
            && let Some(sunday) = weekdays.get_mut(0)
        {
            *sunday = true;
        }
        Ok(Self {
            minutes: field(minute, 0, 59, &[], 0).map_err(error)?,
            hours: field(hour, 0, 23, &[], 0).map_err(error)?,
            days: field(day, 1, 31, &[], 0).map_err(error)?,
            months: field(month, 1, 12, MONTHS, 1).map_err(error)?,
            weekdays,
            days_restricted: *day != "*",
            weekdays_restricted: *weekday != "*",
        })
    }

    fn day_matches(&self, date: Date) -> bool {
        let day = has(&self.days, date.day());
        let weekday = has(&self.weekdays, date.weekday().to_sunday_zero_offset());
        match (self.days_restricted, self.weekdays_restricted) {
            (true, true) => day || weekday,
            (true, false) => day,
            (false, true) => weekday,
            (false, false) => true,
        }
    }

    /// The first time strictly after `after` when the cron fires in `tz`, within about 5 years.
    #[must_use]
    pub fn next_after(&self, after: Timestamp, tz: &TimeZone) -> Option<Timestamp> {
        let start = tz.to_datetime(after);
        let mut at = DateTime::from_parts(
            start.date(),
            Time::new(start.hour(), start.minute(), 0, 0).ok()?,
        )
        .checked_add(1.minute())
        .ok()?;
        let limit = start.date().checked_add(5.years()).ok()?;
        while at.date() < limit {
            if !has(&self.months, at.month()) {
                let first = Date::new(at.year(), at.month(), 1).ok()?;
                at = first
                    .checked_add(1.month())
                    .ok()?
                    .to_datetime(Time::midnight());
                continue;
            }
            if !self.day_matches(at.date()) {
                at = at
                    .date()
                    .checked_add(1.day())
                    .ok()?
                    .to_datetime(Time::midnight());
                continue;
            }
            if !has(&self.hours, at.hour()) {
                at = DateTime::from_parts(at.date(), Time::new(at.hour(), 0, 0, 0).ok()?)
                    .checked_add(1.hour())
                    .ok()?;
                continue;
            }
            if !has(&self.minutes, at.minute()) {
                at = at.checked_add(1.minute()).ok()?;
                continue;
            }
            let fire = tz.to_timestamp(at).ok()?;
            if fire > after {
                return Some(fire);
            }
            at = at.checked_add(1.minute()).ok()?;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(expr: &str, after: &str, tz: &str) -> String {
        let tz = TimeZone::get(tz).unwrap();
        Cron::parse(expr)
            .unwrap()
            .next_after(after.parse().unwrap(), &tz)
            .unwrap()
            .to_string()
    }

    #[test]
    fn weekday_mornings_in_paris() {
        // Thursday 17 Dec 2026, 09:00 in Paris is 08:00 UTC.
        assert_eq!(
            next("0 8 * * 1-5", "2026-12-17T06:00:00Z", "Europe/Paris"),
            "2026-12-17T07:00:00Z"
        );
        assert_eq!(
            next("0 8 * * 1-5", "2026-12-17T07:00:00Z", "Europe/Paris"),
            "2026-12-18T07:00:00Z"
        );
        // Friday then Monday.
        assert_eq!(
            next("0 8 * * mon-fri", "2026-12-18T07:00:00Z", "Europe/Paris"),
            "2026-12-21T07:00:00Z"
        );
    }

    #[test]
    fn steps_lists_and_months() {
        assert_eq!(
            next("*/15 * * * *", "2026-12-17T09:07:30Z", "UTC"),
            "2026-12-17T09:15:00Z"
        );
        assert_eq!(
            next("0 0 1 jan,jul *", "2026-12-17T00:00:00Z", "UTC"),
            "2027-01-01T00:00:00Z"
        );
        assert_eq!(
            next("30 9 * * 0", "2026-12-17T00:00:00Z", "UTC"),
            "2026-12-20T09:30:00Z"
        );
        assert_eq!(
            next("30 9 * * 7", "2026-12-17T00:00:00Z", "UTC"),
            "2026-12-20T09:30:00Z"
        );
    }

    #[test]
    fn refuses_bad_crons() {
        assert!(Cron::parse("* * * *").is_err());
        assert!(Cron::parse("60 * * * *").is_err());
        assert!(Cron::parse("*/0 * * * *").is_err());
        assert!(Cron::parse("* * * foo *").is_err());
    }
}
