//! What a person may do on the server itself: administer the Organization, its people and its
//! apps. Each permission is atomic; a write implies its read. A team is given some of them; a
//! person holds the union of their teams'. Using an app is not here: an app's own levels and
//! profiles are in [`super::app`].
//!
//! The catalog of the old platform, renamed (`tools:read` is `apps.read`), without
//! `platform:update`: instances update themselves (Ely, 17/12/2026).

use std::sync::OnceLock;

use super::catalog::{ALL, Catalog, Permission};
use super::subject::{ADMIN_TEAM, DEVELOPER_TEAM};

const fn p(
    name: &'static str,
    label: &'static str,
    description: &'static str,
    implies: &'static [&'static str],
) -> Permission {
    Permission {
        name,
        label,
        description,
        implies,
    }
}

const PERMISSIONS: [Permission; 18] = [
    p(
        "apps.read",
        "See apps",
        "Open Administration, Apps: every app, its versions, logs and database schema.",
        &[],
    ),
    p(
        "apps.write",
        "Build apps",
        "Deploy apps and development versions, and change an app's settings.",
        &["apps.read"],
    ),
    p(
        "apps.publish",
        "Publish apps",
        "Make a version the one people use, or roll it back.",
        &["apps.read"],
    ),
    p(
        "apps.approve",
        "Approve what apps ask for",
        "Approve the permissions, data domains, secrets and connectors an app asks for, and revoke them.",
        &["apps.read"],
    ),
    p(
        "apps.data",
        "Query app data",
        "Run queries on an app's database.",
        &["apps.read"],
    ),
    p(
        "apps.secrets",
        "Set app secrets",
        "Set and reseal the secrets an app runs with.",
        &["apps.read"],
    ),
    p(
        "apps.delete",
        "Delete apps",
        "Delete an app for good: its versions, data and access.",
        &["apps.read"],
    ),
    p(
        "access.read",
        "See access",
        "See who may use each app, and with which profile.",
        &["apps.read"],
    ),
    p(
        "access.write",
        "Give access",
        "Change which teams may use an app, and with which profile or levels.",
        &["access.read"],
    ),
    p(
        "members.read",
        "See members",
        "See the members, the pending invitations and who joins by domain.",
        &[],
    ),
    p(
        "members.write",
        "Manage members",
        "Invite and remove members, set who joins by domain, end a person's sessions.",
        &["members.read"],
    ),
    p(
        "teams.write",
        "Manage teams",
        "Create, rename and delete teams, and change who is in them and what they may do, within what you may do yourself.",
        &["members.read"],
    ),
    p(
        "marketplace.read",
        "See marketplaces",
        "Browse the Organization's marketplaces and their apps.",
        &[],
    ),
    p(
        "marketplace.write",
        "Manage marketplaces",
        "Add and remove marketplaces, and install their apps.",
        &["marketplace.read", "apps.write"],
    ),
    p(
        "settings.read",
        "See settings",
        "See the Organization's settings: general, sign-in, domains.",
        &[],
    ),
    p(
        "settings.write",
        "Change settings",
        "Change the Organization's settings: sign-in and company sign-in, domains, connector clients.",
        &["settings.read"],
    ),
    p(
        "audit.read",
        "Read the audit log",
        "Read every change made on the Organization, and by whom.",
        &[],
    ),
    p(
        "usage.read",
        "See usage",
        "See the Organization's usage and seats.",
        &[],
    ),
];

/// The platform catalog.
#[must_use]
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    // A constant: its implications are checked by `the_catalog_is_valid_and_complete`.
    CATALOG.get_or_init(|| Catalog::trusted(PERMISSIONS.to_vec()))
}

/// A team built into every Organization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltInTeam {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub permissions: &'static [&'static str],
    /// The admin team's permissions cannot be changed: it always holds every one, `*`.
    pub locked: bool,
}

pub const BUILT_IN_TEAMS: [BuiltInTeam; 2] = [
    BuiltInTeam {
        id: ADMIN_TEAM,
        name: "Admins",
        description: "Administer the Organization: every permission, now and to come.",
        permissions: &[ALL],
        locked: true,
    },
    BuiltInTeam {
        id: DEVELOPER_TEAM,
        name: "Developers",
        description: "Build, deploy and publish the Organization's apps.",
        permissions: &[
            "apps.write",
            "apps.publish",
            "apps.data",
            "access.read",
            "marketplace.read",
        ],
        locked: false,
    },
];

#[must_use]
pub fn is_built_in_team(id: &str) -> bool {
    BUILT_IN_TEAMS.iter().any(|t| t.id == id)
}

/// A person's platform permissions, in catalog order, from what each of their teams is given.
#[must_use]
pub fn permissions_of<'a, F>(
    teams: impl IntoIterator<Item = &'a str>,
    grants: F,
) -> Vec<&'static str>
where
    F: Fn(&str) -> Vec<String>,
{
    let granted: Vec<String> = teams.into_iter().flat_map(grants).collect();
    let held = catalog().expand(granted.iter().map(String::as_str));
    catalog()
        .permissions()
        .iter()
        .map(|p| p.name)
        .filter(|name| held.contains(name))
        .collect()
}

/// The platform permission the admin of a ticket must hold for an Administration op (P2-14):
/// the app's system permission lets it ask, the person's own rights decide. `None` for an op
/// that is not one.
#[must_use]
pub fn admin_op_permission(op: &str) -> Option<&'static str> {
    Some(match op {
        "admin.members.list" | "admin.teams.list" | "admin.assistants.list" => "members.read",
        "admin.members.invite"
        | "admin.members.set_disabled"
        | "admin.members.cancel_invitation"
        | "admin.members.renew_invitation"
        | "admin.members.sign_out"
        | "admin.assistants.disconnect" => "members.write",
        "admin.sign_in.get" => "settings.read",
        "admin.sign_in.set" => "settings.write",
        "admin.teams.put" | "admin.teams.delete" | "admin.teams.set_member" => "teams.write",
        "admin.apps.list" => "access.read",
        "admin.apps.set_access" => "access.write",
        "admin.apps.versions" | "admin.trust.get" | "admin.trust.check" => "apps.read",
        "admin.apps.approve" | "admin.apps.decline" | "admin.trust.set" => "apps.approve",
        "admin.apps.rollback" => "apps.publish",
        "admin.marketplace.list" | "admin.marketplace.request" => "marketplace.read",
        "admin.marketplace.install" | "admin.marketplace.dismiss" => "marketplace.write",
        "admin.audit.search" => "audit.read",
        "admin.secrets.list"
        | "admin.connectors.list"
        | "admin.oauth.list"
        | "admin.agents.list"
        | "admin.logs.search"
        | "admin.logs.run"
        | "admin.metrics.get"
        | "admin.errors.list"
        | "admin.quotas.get"
        | "admin.settings.list"
        | "admin.embeds.get"
        | "admin.mail.blocked" => "apps.read",
        "admin.quotas.set"
        | "admin.embeds.set"
        | "admin.mail.unblock"
        | "admin.settings.set"
        | "admin.settings.delete"
        | "admin.settings.order" => "apps.write",
        "admin.secrets.set"
        | "admin.secrets.delete"
        | "admin.connectors.set"
        | "admin.connectors.connect"
        | "admin.connectors.delete"
        | "admin.oauth.set"
        | "admin.oauth.delete"
        | "admin.agents.create"
        | "admin.agents.delete" => "apps.secrets",
        "admin.ai.get" => "settings.read",
        "admin.ai.set" => "settings.write",
        "admin.ai.usage" => "usage.read",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_is_valid_and_complete() {
        assert!(Catalog::new(PERMISSIONS.to_vec()).is_ok());
        assert_eq!(catalog().permissions().len(), PERMISSIONS.len());
        for team in BUILT_IN_TEAMS {
            for permission in team.permissions {
                assert!(*permission == ALL || catalog().contains(permission));
            }
        }
    }

    #[test]
    fn a_developer_holds_what_the_team_is_given_and_its_reads() {
        let held = permissions_of(["developer"], |team| {
            BUILT_IN_TEAMS
                .iter()
                .find(|t| t.id == team)
                .map(|t| t.permissions.iter().map(|p| (*p).to_owned()).collect())
                .unwrap_or_default()
        });
        assert_eq!(
            held,
            [
                "apps.read",
                "apps.write",
                "apps.publish",
                "apps.data",
                "access.read",
                "marketplace.read"
            ]
        );
        assert!(is_built_in_team("admin") && !is_built_in_team("sales"));
    }

    #[test]
    fn every_admin_op_needs_a_permission_of_the_catalog() {
        for (op, _) in crate::host::PERMISSION_OPS {
            if crate::host::is_admin_op(op) {
                let needed = admin_op_permission(op);
                assert!(
                    needed.is_some_and(|n| catalog().permissions().iter().any(|p| p.name == n)),
                    "{op}"
                );
            }
        }
        assert_eq!(admin_op_permission("people.get"), None);
    }
}
