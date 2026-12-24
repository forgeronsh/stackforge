//! The permission catalog of the manifest contract (`packages/contracts/src/manifest/
//! permissions.ts`), for the checks the Static Analyser makes on app.ts. `tests/catalog.rs` reads
//! the TypeScript file with this crate and fails when the two differ.

/// `(id, level, takes targets)`.
pub const PERMISSIONS: &[(&str, &str, bool)] = &[
    ("notifications.in-app", "standard", false),
    ("actions.on-behalf", "standard", false),
    ("email.send", "sensitive", false),
    ("sms.send", "sensitive", false),
    ("chat.send", "sensitive", false),
    ("network.fetch", "sensitive", true),
    ("directory.members.read", "sensitive", false),
    ("directory.teams.read", "sensitive", false),
    ("ai.tokens", "sensitive", false),
    ("jobs.background", "sensitive", false),
    ("mcp.expose", "sensitive", false),
    ("bridges.consume", "sensitive", false),
    ("connectors.use", "sensitive", false),
    ("system.settings.write", "system", false),
    ("system.members.manage", "system", false),
    ("system.roles.manage", "system", false),
    ("system.usage.manage", "system", false),
    ("system.apps.manage", "system", false),
    ("system.audit.read", "system", false),
    ("system.logs.read", "system", false),
    ("system.auth.manage", "system", false),
    ("system.address", "system", true),
];

pub const FEATURE_PREFIX: &str = "feature.";

/// The level of a permission, or `None` when the catalog does not know it.
pub fn level(id: &str) -> Option<&'static str> {
    if id.len() > FEATURE_PREFIX.len() && id.starts_with(FEATURE_PREFIX) {
        return Some("system");
    }
    PERMISSIONS
        .iter()
        .find(|(p, _, _)| *p == id)
        .map(|(_, l, _)| *l)
}

pub fn needs_targets(id: &str) -> bool {
    PERMISSIONS.iter().any(|(p, _, t)| *p == id && *t)
}

/// The permission a message channel needs (`CHANNEL_PERMISSION` of the manifest rules).
pub fn channel_permission(channel: &str) -> Option<&'static str> {
    match channel {
        "in-app" => Some("notifications.in-app"),
        "email" => Some("email.send"),
        "sms" => Some("sms.send"),
        "chat" => Some("chat.send"),
        _ => None,
    }
}

/// The permission a name of the context needs: a client exists only if it is permitted (D-040).
pub fn context_permission(name: &str) -> Option<&'static str> {
    match name {
        "mail" => Some("email.send"),
        "sms" => Some("sms.send"),
        "chat" => Some("chat.send"),
        "http" => Some("network.fetch"),
        "ai" => Some("ai.tokens"),
        "timers" => Some("jobs.background"),
        "directory" => Some("directory.members.read"),
        _ => None,
    }
}

pub const BUILT_IN_ACCESS_LEVELS: &[&str] = &["read", "write", "delete", "admin"];
pub const INTERFACES: &[&str] = &["web", "api", "mcp", "cli"];
/// Interfaces of an app whose app.ts names none: MCP needs a permission, so it is asked for.
pub const DEFAULT_INTERFACES: &[&str] = &["web", "api", "cli"];
