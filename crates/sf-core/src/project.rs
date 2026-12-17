//! Names of a project: the folder `create` makes and the app id it writes (`<owner>.<name>`).

/// The owner an app gets before its person signs in: the id is set for real at the first deploy.
pub const LOCAL_OWNER: &str = "local";

/// Why a name is refused.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NameProblem {
    Empty,
    TooLong { max: usize },
    MustStartWithLetter,
    BadCharacter(char),
    EndsWithHyphen,
}

impl std::fmt::Display for NameProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => f.write_str("a name is needed"),
            Self::TooLong { max } => write!(f, "at most {max} characters"),
            Self::MustStartWithLetter => f.write_str("it must start with a lowercase letter"),
            Self::BadCharacter(c) => {
                write!(f, "only lowercase letters, digits and hyphens, not {c:?}")
            }
            Self::EndsWithHyphen => f.write_str("it cannot end with a hyphen"),
        }
    }
}

/// The longest segment of an id (`OwnedId` in the contracts: `[a-z][a-z0-9-]{0,38}`).
pub const MAX_SEGMENT: usize = 39;

/// Checks a segment of an app id, which is also a valid folder name: `moreau-crm`, `hello`.
///
/// # Errors
/// The first rule the name breaks.
pub fn check_segment(name: &str) -> Result<(), NameProblem> {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return Err(NameProblem::Empty);
    };
    if name.chars().count() > MAX_SEGMENT {
        return Err(NameProblem::TooLong { max: MAX_SEGMENT });
    }
    if !first.is_ascii_lowercase() {
        return Err(NameProblem::MustStartWithLetter);
    }
    if let Some(bad) = chars.find(|c| !(c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-'))
    {
        return Err(NameProblem::BadCharacter(bad));
    }
    if name.ends_with('-') {
        return Err(NameProblem::EndsWithHyphen);
    }
    Ok(())
}

/// The app id for a project folder and an owner. The owner's handle is not repeated:
/// `moreau-crm` owned by `moreau` gives `moreau.crm`, as on the CLI page.
#[must_use]
pub fn app_id(owner: &str, project: &str) -> String {
    let name = project
        .strip_prefix(owner)
        .and_then(|rest| rest.strip_prefix('-'))
        .filter(|rest| check_segment(rest).is_ok())
        .unwrap_or(project);
    format!("{owner}.{name}")
}

#[cfg(test)]
mod tests {
    use super::{NameProblem, app_id, check_segment};

    #[test]
    fn accepts_folder_like_names() {
        assert_eq!(check_segment("moreau-crm"), Ok(()));
        assert_eq!(check_segment("hello2"), Ok(()));
    }

    #[test]
    fn refuses_what_an_id_cannot_hold() {
        assert_eq!(check_segment(""), Err(NameProblem::Empty));
        assert_eq!(check_segment("2crm"), Err(NameProblem::MustStartWithLetter));
        assert_eq!(check_segment("my app"), Err(NameProblem::BadCharacter(' ')));
        assert_eq!(check_segment("crm-"), Err(NameProblem::EndsWithHyphen));
        assert_eq!(
            check_segment(&"a".repeat(40)),
            Err(NameProblem::TooLong { max: 39 })
        );
    }

    #[test]
    fn drops_the_owner_prefix_from_the_id() {
        assert_eq!(app_id("moreau", "moreau-crm"), "moreau.crm");
        assert_eq!(app_id("local", "hello"), "local.hello");
        assert_eq!(app_id("moreau", "moreau-"), "moreau.moreau-");
    }
}
