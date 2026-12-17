//! The answers of the old engine (`fixtures/access/parity.json`, generated from
//! stackforge-legacy's `@forgeron/permissions`), which the port must give.

use serde_json::Value;

use super::app::{AppAccess, Grant, Grants, Profile};
use super::catalog::ALL;
use super::platform;
use super::subject::{Subject, subjects_of};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../../fixtures/access/parity.json")).unwrap()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn app_decisions_match_the_old_engine() {
    let fixture = fixture();
    let profiles = fixture["app"]["profiles"].as_object().unwrap();
    let app = AppAccess {
        levels: vec!["approve".into(), "export".into()],
        profiles: profiles
            .iter()
            .map(|(name, p)| {
                let profile = Profile {
                    grants: strings(&p["grants"]),
                    default: p["default"].as_bool().unwrap(),
                };
                (name.clone(), profile)
            })
            .collect(),
    };
    let cases = fixture["decisions"].as_array().unwrap();
    assert!(cases.len() >= 100);
    for (i, case) in cases.iter().enumerate() {
        let teams = strings(&case["teams"]);
        let subjects = subjects_of(teams.iter().map(String::as_str));
        let grants: Grants = case["grants"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(s, g)| (Subject::parse(s).unwrap(), Grant::from_json(g).unwrap()))
            .collect();
        let level = case["level"].as_str().unwrap();
        let decision = app.decide(&subjects, &grants, level);
        assert_eq!(
            decision.allowed(),
            case["allowed"].as_bool().unwrap(),
            "case {i}: {case}"
        );
        assert_eq!(
            app.levels(&subjects, &grants).iter().any(|l| l == level),
            decision.allowed(),
            "case {i}: levels and decision disagree"
        );
    }
}

#[test]
fn platform_permissions_match_the_old_engine() {
    let catalog = platform::catalog();
    for (i, case) in fixture()["platform"].as_array().unwrap().iter().enumerate() {
        let held = strings(&case["held"]);
        let wanted = strings(&case["wanted"]);
        let held = || held.iter().map(String::as_str);
        let mut expanded: Vec<&str> = catalog.expand(held()).into_iter().collect();
        expanded.sort_unstable();
        assert_eq!(expanded, strings(&case["expanded"]), "case {i} expanded");
        let mut missing = catalog.missing_to_grant(held(), wanted.iter().map(String::as_str));
        missing.sort_unstable();
        assert_eq!(missing, strings(&case["missing"]), "case {i} missing");
        let mut minimal = catalog.minimal(held());
        minimal.sort_unstable();
        assert_eq!(minimal, strings(&case["minimal"]), "case {i} minimal");
        if held().any(|p| p == ALL) {
            assert_eq!(minimal, [ALL]);
        }
    }
}
