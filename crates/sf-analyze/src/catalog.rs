//! What the Static Analyser checks app.ts against: the permission catalog of the contract, and
//! which permission each client, channel and interface needs.

pub use sf_contract::permissions::{PERMISSIONS, level, needs_targets};

/// The permission a message channel needs (`CHANNEL_PERMISSION` of the manifest rules).
pub fn channel_permission(channel: &str) -> Option<&'static str> {
    match channel {
        "in-app" => Some("notifications.in-app"),
        "push" => Some("notifications.push"),
        "email" => Some("email.send"),
        "sms" => Some("sms.send"),
        "chat" => Some("chat.send"),
        _ => None,
    }
}

/// The permission a name of the context needs: a client exists only if it is permitted (D-040).
pub fn context_permission(name: &str) -> Option<&'static str> {
    match name {
        "email" | "mail" => Some("email.send"),
        "sms" => Some("sms.send"),
        "http" => Some("network.fetch"),
        "connectors" => Some("connectors.use"),
        "ai" => Some("ai.tokens"),
        "timers" | "workflows" => Some("jobs.background"),
        "directory" => Some("directory.members.read"),
        _ => None,
    }
}

pub const BUILT_IN_ACCESS_LEVELS: &[&str] = &["read", "write", "delete", "admin"];
pub const INTERFACES: &[&str] = &["web", "api", "mcp", "cli"];
/// Interfaces of an app whose app.ts names none: MCP needs a permission, so it is asked for.
pub const DEFAULT_INTERFACES: &[&str] = &["web", "api", "cli"];
