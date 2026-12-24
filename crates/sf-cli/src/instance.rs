//! `stackforge instance`: the instances of an Organization on Forgeron Cloud, and which one a
//! command is about: `--instance`, then `STACKFORGE_INSTANCE`, then what `instance use` picked for
//! the project, then the only one. With several and none picked, nothing is guessed.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;

use crate::cli::{InstanceArg, InstanceCreateArgs, InstanceDeleteArgs, InstanceUseArgs, OrgArgs};
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::project::Project;

/// The name of an Organization's first instance.
const MAIN: &str = "main";
/// What `instance use` picked, in the project's state folder: not shared with the team.
const CHOICE: &str = "instance.json";

/// Where a command goes.
pub(crate) struct Target {
    /// The Organization, which the seals name.
    pub(crate) organization: String,
    /// The address of the instance, in the paths of the API: `moreau`, or `moreau--lyon`.
    pub(crate) address: String,
}

impl Target {
    pub(crate) fn new(organization: &str, instance: &str) -> Self {
        Self {
            organization: organization.to_owned(),
            address: address(organization, instance),
        }
    }
}

fn address(organization: &str, instance: &str) -> String {
    if instance == MAIN {
        organization.to_owned()
    } else {
        format!("{organization}--{instance}")
    }
}

/// One instance, as Forgeron Cloud lists it.
struct Listed {
    name: String,
    title: String,
    url: String,
}

fn listed(cloud: &Cloud, org: &str) -> Result<Vec<Listed>, Failure> {
    let answer = cloud.get(&format!("/v1/orgs/{org}/instances"))?;
    let rows = answer.get("instances").and_then(Value::as_array);
    Ok(rows
        .into_iter()
        .flatten()
        .map(|row| {
            let field = |k: &str| {
                row.get(k)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            };
            Listed {
                name: field("name"),
                title: field("title"),
                url: field("url"),
            }
        })
        .collect())
}

fn names(instances: &[Listed]) -> String {
    let names: Vec<&str> = instances.iter().map(|i| i.name.as_str()).collect();
    names.join(", ")
}

/// What `instance use` picked in the project at `root`, for this Organization.
fn picked(root: &Path, org: &str) -> Option<String> {
    let text = std::fs::read_to_string(root.join(crate::project::STATE_DIR).join(CHOICE)).ok()?;
    let choice: Value = serde_json::from_str(&text).ok()?;
    let field = |k: &str| choice.get(k).and_then(Value::as_str);
    (field("organization") == Some(org))
        .then(|| field("instance").map(str::to_owned))
        .flatten()
}

/// The instance a command is about. `root` is the project's folder, when it has one.
pub(crate) fn target(
    cloud: &Cloud,
    org: Option<&str>,
    asked: &InstanceArg,
    root: Option<&Path>,
) -> Result<Target, Failure> {
    let org = cloud.organization(org)?;
    // `--org moreau--lyon` says both.
    if let Some((organization, instance)) = org.split_once("--") {
        return Ok(Target::new(organization, instance));
    }
    let asked = asked.instance.clone().filter(|name| !name.is_empty());
    if let Some(name) = asked.or_else(|| root.and_then(|root| picked(root, &org))) {
        return Ok(Target::new(&org, &name));
    }
    let instances = listed(cloud, &org)?;
    if instances.len() > 1 {
        return Err(Failure::new(
            Finding::error(
                codes::NO_ORGANIZATION,
                format!("{org} has several instances: say which one."),
            )
            .note(format!("its instances: {}", names(&instances)))
            .help("pass --instance <name>, or pick one with `stackforge instance use <name>`"),
        ));
    }
    Ok(Target::new(&org, MAIN))
}

pub fn create(term: &Term, args: &InstanceCreateArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.org.as_deref())?;
    term.header(
        "instance create",
        &format!("{} in {org}", args.name),
        json!({ "organization": org, "instance": args.name }),
    );
    let step = term.step("Create", &format!("the instance {}", args.name));
    let made = cloud.post_ok(
        &format!("/v1/orgs/{org}/instances"),
        &json!({
            "name": args.name,
            "title": args.title.as_ref().unwrap_or(&args.name),
            "adminEmail": args.admin,
        }),
    );
    let made = match made {
        Ok(made) => made,
        Err(error) => {
            term.fail(step, "not created");
            return Err(error);
        }
    };
    term.ok(step, &format!("invitation sent to {}", args.admin));
    if let Some(url) = made.get("url").and_then(Value::as_str) {
        term.link("Instance", url);
    }
    term.next(
        &format!("stackforge deploy --instance {}", args.name),
        "sends an app there",
    );
    Ok(term.end(Exit::Done, json!({ "organization": org, "instance": made })))
}

fn show(term: &Term, org: &str, instances: &[Listed], chosen: Option<&str>) -> Exit {
    for i in instances {
        let mark = if chosen == Some(i.name.as_str()) {
            "●"
        } else {
            " "
        };
        term.line(&format!(
            "{mark} {}{}{}",
            sf_term::pad(&i.name, 22),
            sf_term::pad(&i.url, 44),
            i.title
        ));
    }
    let rows: Vec<Value> = instances
        .iter()
        .map(|i| json!({ "name": i.name, "title": i.title, "url": i.url }))
        .collect();
    term.end(
        Exit::Done,
        json!({ "organization": org, "instances": rows, "chosen": chosen }),
    )
}

pub fn list(term: &Term, args: &OrgArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.as_deref())?;
    let instances = listed(&cloud, &org)?;
    let chosen = Project::find(Path::new("."))
        .ok()
        .and_then(|project| picked(&project.root, &org));
    Ok(show(term, &org, &instances, chosen.as_deref()))
}

/// `stackforge instance use [name]`.
pub fn choose(term: &Term, args: &InstanceUseArgs) -> Result<Exit, Failure> {
    let project = Project::find(&args.dir.clone().unwrap_or_else(|| PathBuf::from(".")))?;
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.org.as_deref())?;
    let instances = listed(&cloud, &org)?;
    let Some(name) = &args.name else {
        let chosen = picked(&project.root, &org);
        return Ok(show(term, &org, &instances, chosen.as_deref()));
    };
    if !instances.iter().any(|i| i.name == *name) {
        return Err(Failure::new(
            Finding::error(
                codes::NO_ORGANIZATION,
                format!("{org} has no instance {name}."),
            )
            .note(format!("its instances: {}", names(&instances))),
        ));
    }
    let dir = project.state_dir();
    let path = dir.join(CHOICE);
    let choice = json!({ "organization": org, "instance": name });
    std::fs::create_dir_all(&dir).map_err(|e| Failure::io(&dir, &e))?;
    std::fs::write(&path, format!("{choice}\n")).map_err(|e| Failure::io(&path, &e))?;
    term.line(&format!(
        "{} goes to {} from this folder.",
        project.id,
        address(&org, name)
    ));
    Ok(term.end(Exit::Done, choice))
}

pub fn delete(term: &Term, args: &InstanceDeleteArgs) -> Result<Exit, Failure> {
    // Said before anything leaves this computer, as `org restore` does.
    if args.confirm.as_deref() != Some(args.name.as_str()) {
        return Err(Failure::new(
            Finding::error(
                codes::NEEDS_ANSWER,
                format!(
                    "Deleting {} erases its apps, its data and its backups for good.",
                    args.name
                ),
            )
            .help(format!("add --confirm {} to go on", args.name)),
        ));
    }
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.org.as_deref())?;
    term.header(
        "instance delete",
        &format!("{} in {org}", args.name),
        json!({ "organization": org, "instance": args.name }),
    );
    let step = term.step("Delete", &args.name);
    let path = format!("/v1/orgs/{org}/instances/{}", args.name);
    let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
    if let Err(error) = answer(status, &body) {
        term.fail(step, "not deleted");
        return Err(error);
    }
    term.ok(step, "its apps, data and backups are erased");
    Ok(term.end(
        Exit::Done,
        json!({ "organization": org, "deleted": args.name }),
    ))
}

#[cfg(test)]
mod tests {
    use super::{address, picked};

    #[test]
    fn a_choice_is_of_one_organization() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(picked(dir.path(), "moreau"), None);
        std::fs::create_dir(dir.path().join(".stackforge")).unwrap();
        std::fs::write(
            dir.path().join(".stackforge/instance.json"),
            r#"{"organization":"moreau","instance":"lyon"}"#,
        )
        .unwrap();
        assert_eq!(picked(dir.path(), "moreau").as_deref(), Some("lyon"));
        assert_eq!(picked(dir.path(), "duval"), None);
        assert_eq!(address("moreau", "main"), "moreau");
        assert_eq!(address("moreau", "lyon"), "moreau--lyon");
    }
}
