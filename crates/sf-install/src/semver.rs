//! Semantic version precedence (SemVer 2.0.0, build metadata ignored): the port of
//! `compareSemver` in `packages/contracts/src/trust/rules.ts`.

use std::cmp::Ordering;

struct Parts<'a> {
    core: [u64; 3],
    pre: Option<Vec<&'a str>>,
}

fn split(version: &str) -> Parts<'_> {
    let version = version.split('+').next().unwrap_or_default();
    let (core, pre) = match version.split_once('-') {
        Some((core, pre)) => (core, Some(pre.split('.').collect())),
        None => (version, None),
    };
    let mut numbers = [0u64; 3];
    for (slot, part) in numbers.iter_mut().zip(core.split('.')) {
        *slot = part.parse().unwrap_or(0);
    }
    Parts { core: numbers, pre }
}

fn numeric(part: &str) -> Option<u64> {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    part.parse().ok()
}

/// Compares two versions by precedence.
#[must_use]
pub fn compare(a: &str, b: &str) -> Ordering {
    let x = split(a);
    let y = split(b);
    let core = x.core.cmp(&y.core);
    if core != Ordering::Equal {
        return core;
    }
    match (&x.pre, &y.pre) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(p), Some(q)) => {
            for pair in p.iter().zip(q.iter()) {
                let order = match (numeric(pair.0), numeric(pair.1)) {
                    (Some(m), Some(n)) => m.cmp(&n),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => pair.0.cmp(pair.1),
                };
                if order != Ordering::Equal {
                    return order;
                }
            }
            p.len().cmp(&q.len())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::compare;
    use std::cmp::Ordering::{Equal, Greater, Less};

    #[test]
    fn follows_the_semver_precedence() {
        // The example chain of SemVer 2.0.0, section 11.
        let chain = [
            "1.0.0-alpha",
            "1.0.0-alpha.1",
            "1.0.0-alpha.beta",
            "1.0.0-beta",
            "1.0.0-beta.2",
            "1.0.0-beta.11",
            "1.0.0-rc.1",
            "1.0.0",
            "1.10.0",
            "2.0.0",
        ];
        for pair in chain.windows(2) {
            if let [a, b] = pair {
                assert_eq!(compare(a, b), Less, "{a} < {b}");
                assert_eq!(compare(b, a), Greater, "{b} > {a}");
            }
        }
        assert_eq!(compare("1.2.3+build.5", "1.2.3"), Equal);
    }
}
