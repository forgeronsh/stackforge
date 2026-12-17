//! A catalog of atomic permissions, each of which may imply others (`members.write` implies
//! `members.read`), and what a set of grants gives in it.

use std::collections::BTreeSet;

/// Every permission of the catalog, including the ones to come: what the admin team holds.
pub const ALL: &str = "*";

/// One permission of a catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Permission {
    pub name: &'static str,
    /// What the console shows: a few words.
    pub label: &'static str,
    /// One sentence: what it lets a person do.
    pub description: &'static str,
    /// The permissions it gives too. A write gives its read.
    pub implies: &'static [&'static str],
}

/// Why a catalog is refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogError {
    /// A permission implies one the catalog does not declare.
    UnknownImplied {
        permission: &'static str,
        implied: &'static str,
    },
    /// The same name twice.
    Duplicate(&'static str),
}

impl std::fmt::Display for CatalogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownImplied {
                permission,
                implied,
            } => write!(f, "{permission} implies {implied}, which is unknown"),
            Self::Duplicate(name) => write!(f, "{name} is declared twice"),
        }
    }
}

impl std::error::Error for CatalogError {}

/// The permissions of a catalog, in the order the console shows them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalog {
    permissions: Vec<Permission>,
}

impl Catalog {
    /// A catalog whose implications all name declared permissions.
    ///
    /// # Errors
    /// The first unknown implication or duplicate name.
    pub fn new(permissions: Vec<Permission>) -> Result<Self, CatalogError> {
        for (i, permission) in permissions.iter().enumerate() {
            if permissions
                .iter()
                .take(i)
                .any(|p| p.name == permission.name)
            {
                return Err(CatalogError::Duplicate(permission.name));
            }
            for implied in permission.implies {
                if !permissions.iter().any(|p| p.name == *implied) {
                    return Err(CatalogError::UnknownImplied {
                        permission: permission.name,
                        implied,
                    });
                }
            }
        }
        Ok(Self { permissions })
    }

    /// A catalog of constants, checked by a test rather than at each start.
    pub(crate) const fn trusted(permissions: Vec<Permission>) -> Self {
        Self { permissions }
    }

    /// Every permission, in declaration order.
    #[must_use]
    pub fn permissions(&self) -> &[Permission] {
        &self.permissions
    }

    fn get(&self, name: &str) -> Option<&Permission> {
        self.permissions.iter().find(|p| p.name == name)
    }

    #[must_use]
    pub fn contains(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    /// What grants give: each one, what it implies, and so on; `*` gives the whole catalog. A
    /// name the catalog does not know gives nothing (a permission that was removed).
    #[must_use]
    pub fn expand<'a>(&self, granted: impl IntoIterator<Item = &'a str>) -> BTreeSet<&'static str> {
        let mut held = BTreeSet::new();
        let mut pending: Vec<&str> = granted.into_iter().collect();
        while let Some(next) = pending.pop() {
            if next == ALL {
                held.extend(self.permissions.iter().map(|p| p.name));
                continue;
            }
            let Some(permission) = self.get(next) else {
                continue;
            };
            if held.insert(permission.name) {
                pending.extend(permission.implies.iter().copied());
            }
        }
        held
    }

    /// Whether grants give the permission.
    #[must_use]
    pub fn holds<'a>(&self, granted: impl IntoIterator<Item = &'a str>, permission: &str) -> bool {
        self.expand(granted).contains(permission)
    }

    /// The rule against escalation: a person may give (or take away from) a team only
    /// permissions they hold themselves. What they lack, in catalog order; empty when they may.
    /// Changing who is in a team gives them every permission of the team, so the same rule
    /// applies to the team's permissions as a whole.
    #[must_use]
    pub fn missing_to_grant<'a>(
        &self,
        held: impl IntoIterator<Item = &'a str>,
        wanted: impl IntoIterator<Item = &'a str>,
    ) -> Vec<&'static str> {
        let own = self.expand(held);
        let wanted = self.expand(wanted);
        self.ordered(|name| wanted.contains(name) && !own.contains(name))
    }

    /// The fewest grants that give the same, in catalog order: what another grant implies is
    /// left out, and the whole catalog is `*`. What the console stores and shows.
    #[must_use]
    pub fn minimal<'a>(&self, granted: impl IntoIterator<Item = &'a str>) -> Vec<&'static str> {
        let granted: Vec<&str> = granted.into_iter().collect();
        if granted.contains(&ALL) {
            return vec![ALL];
        }
        let held = self.expand(granted);
        let mut implied = BTreeSet::new();
        for name in &held {
            if let Some(permission) = self.get(name) {
                implied.extend(self.expand(permission.implies.iter().copied()));
            }
        }
        self.ordered(|name| held.contains(name) && !implied.contains(name))
    }

    fn ordered(&self, keep: impl Fn(&str) -> bool) -> Vec<&'static str> {
        self.permissions
            .iter()
            .map(|p| p.name)
            .filter(|name| keep(name))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn p(name: &'static str, implies: &'static [&'static str]) -> Permission {
        Permission {
            name,
            label: name,
            description: name,
            implies,
        }
    }

    fn catalog() -> Catalog {
        Catalog::new(vec![
            p("a.read", &[]),
            p("a.write", &["a.read"]),
            p("a.admin", &["a.write"]),
            p("b.read", &[]),
        ])
        .unwrap()
    }

    #[test]
    fn refuses_an_unknown_implication_and_a_duplicate() {
        assert_eq!(
            Catalog::new(vec![p("a.write", &["a.read"])]),
            Err(CatalogError::UnknownImplied {
                permission: "a.write",
                implied: "a.read"
            })
        );
        assert_eq!(
            Catalog::new(vec![p("a.read", &[]), p("a.read", &[])]),
            Err(CatalogError::Duplicate("a.read"))
        );
    }

    #[test]
    fn expands_implications_transitively_and_ignores_unknown_names() {
        let held = catalog().expand(["a.admin", "gone.old"]);
        assert_eq!(
            held.into_iter().collect::<Vec<_>>(),
            ["a.admin", "a.read", "a.write"]
        );
        assert_eq!(catalog().expand([ALL]).len(), 4);
    }

    #[test]
    fn refuses_escalation() {
        let c = catalog();
        assert_eq!(
            c.missing_to_grant(["a.write"], ["a.read"]),
            Vec::<&str>::new()
        );
        assert_eq!(c.missing_to_grant(["a.write"], ["a.admin"]), ["a.admin"]);
        assert_eq!(
            c.missing_to_grant([ALL], ["a.admin", "b.read"]),
            Vec::<&str>::new()
        );
    }

    #[test]
    fn keeps_the_fewest_grants() {
        let c = catalog();
        assert_eq!(
            c.minimal(["a.read", "a.write", "b.read"]),
            ["a.write", "b.read"]
        );
        assert_eq!(c.minimal(["a.read", ALL]), [ALL]);
    }
}
