//! The permission catalog of the manifest contract (`packages/contracts/src/manifest/
//! permissions.ts`), for the Static Analyser and the installers. `tests/registries.rs` of
//! sf-analyze reads the TypeScript file and fails when the two differ.

/// `(id, level, takes targets, needs a build made by Forgeron)`. The last one only says something of
/// an exceptional permission (level `system`).
pub const PERMISSIONS: &[(&str, &str, bool, bool)] = &[
    ("notifications.in-app", "standard", false, false),
    ("notifications.push", "standard", false, false),
    ("actions.on-behalf", "standard", false, false),
    ("email.send", "sensitive", false, false),
    ("email.receive", "sensitive", false, false),
    ("sms.send", "sensitive", false, false),
    ("chat.send", "sensitive", false, false),
    ("network.fetch", "sensitive", true, false),
    ("directory.members.read", "sensitive", false, false),
    ("directory.teams.read", "sensitive", false, false),
    ("ai.tokens", "sensitive", false, false),
    ("jobs.background", "sensitive", false, false),
    ("compute.run", "sensitive", false, false),
    ("webhooks.receive", "sensitive", false, false),
    ("public.expose", "sensitive", true, false),
    ("guests.sign-in", "sensitive", true, false),
    ("mcp.expose", "sensitive", false, false),
    ("bridges.consume", "sensitive", false, false),
    ("bridges.unattended", "sensitive", false, false),
    ("connectors.use", "sensitive", false, false),
    ("system.settings.write", "system", false, true),
    ("system.members.manage", "system", false, true),
    ("system.roles.manage", "system", false, true),
    ("system.usage.manage", "system", false, true),
    ("system.apps.manage", "system", false, true),
    ("system.audit.read", "system", false, true),
    ("system.logs.read", "system", false, true),
    ("system.auth.manage", "system", false, true),
    ("system.address", "system", true, true),
];

pub const FEATURE_PREFIX: &str = "feature.";

/// The level of a permission, or `None` when the catalog does not know it.
#[must_use]
pub fn level(id: &str) -> Option<&'static str> {
    if id.len() > FEATURE_PREFIX.len() && id.starts_with(FEATURE_PREFIX) {
        return Some("system");
    }
    PERMISSIONS
        .iter()
        .find(|(p, ..)| *p == id)
        .map(|(_, l, ..)| *l)
}

#[must_use]
pub fn needs_targets(id: &str) -> bool {
    PERMISSIONS.iter().any(|(p, _, t, _)| *p == id && *t)
}

/// Whether only a Clearance opens this permission (`system.*`, `feature.*`), known or not.
#[must_use]
pub fn exceptional(id: &str) -> bool {
    id.starts_with("system.") || id.starts_with(FEATURE_PREFIX)
}

/// Whether this permission is honored only in a version Forgeron built; an unknown one is. The
/// features Forgeron Cloud opens reach no person, setting or record: they do not ask for it.
#[must_use]
pub fn needs_forgeron_build(id: &str) -> bool {
    exceptional(id)
        && !id
            .strip_prefix(FEATURE_PREFIX)
            .is_some_and(|name| !name.is_empty())
        && PERMISSIONS
            .iter()
            .find(|(p, ..)| *p == id)
            .is_none_or(|(.., build)| *build)
}
