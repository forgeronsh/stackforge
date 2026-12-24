//! `stackforge create`: three questions (name, template, owner), the template copied, the
//! dependencies installed. With a terminal it asks in the Clack style; without one (CI,
//! `--json`, a pipe) every answer comes from flags or `--yes`, and a missing one is SF0005.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::json;
use sf_core::exit::Exit;
use sf_core::project::{LOCAL_OWNER, app_id, check_segment};
use sf_diagnostics::Finding;
use sf_term::{Term, prompt};

use crate::cli::CreateArgs;
use crate::codes;
use crate::failure::Failure;
use crate::template::{self, Packages};

struct Answers {
    name: String,
    template: String,
    owner: String,
}

pub fn run(term: &Term, args: &CreateArgs, yes: bool) -> Result<Exit, Failure> {
    let ask = term.is_interactive() && !yes;
    if ask {
        prompt::intro(term.paint().bold("stackforge create")).map_err(cancelled)?;
    } else {
        term.header("create", "", json!({}));
    }
    let answers = answers(args, ask, yes)?;
    let cwd = std::env::current_dir().map_err(|e| Failure::io(Path::new("."), &e))?;
    let dir = cwd.join(&answers.name);
    check_empty(&dir)?;
    let id = app_id(&answers.owner, &answers.name);
    let packages = packages(args, &dir)?;
    let files =
        template::files(&answers.template).ok_or_else(|| unknown_template(&answers.template))?;

    let copy = Started::new(term, ask, "Copying template", "Copy");
    let rendered = template::render(files, &id, &answers.name, &packages);
    for (path, bytes) in &rendered {
        let target = dir.join(path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| Failure::io(parent, &e))?;
        }
        std::fs::write(&target, bytes).map_err(|e| Failure::io(&target, &e))?;
    }
    copy.ok(
        term,
        &format!("{} template copied", title(&answers.template)),
        &format!("{id} · {} files", rendered.len()),
    );

    if args.no_install {
        if !ask {
            term.line("");
        }
    } else {
        let bun = crate::runtime::bun()?;
        let install = Started::new(term, ask, "Installing dependencies", "Install");
        match install_dependencies(&bun, &dir) {
            Ok(version) => install.ok(term, "Dependencies installed", &format!("Bun {version}")),
            Err(failure) => {
                install.fail(term, "Installing the dependencies failed");
                return Err(failure);
            }
        }
    }

    let next = format!("cd {} && stackforge dev", answers.name);
    if ask {
        prompt::outro(format!(
            "{} {}",
            term.paint().green("Done."),
            term.paint().orange(&next)
        ))
        .map_err(cancelled)?;
    } else {
        term.line("");
        term.line(&format!("  {} {}", term.paint().green("Done."), id));
        term.next(&next, "");
    }
    Ok(term.end(
        Exit::Done,
        json!({ "app": id, "dir": dir.display().to_string(), "template": answers.template }),
    ))
}

fn answers(args: &CreateArgs, ask: bool, yes: bool) -> Result<Answers, Failure> {
    let name = match &args.name {
        Some(name) => {
            check_segment(name).map_err(|p| bad_name(name, &p.to_string()))?;
            name.clone()
        }
        None if ask => prompt::text("Project name", "moreau-crm", None, |value| {
            check_segment(value).map_err(|p| p.to_string())
        })
        .map_err(cancelled)?
        .trim()
        .to_owned(),
        None => return Err(needs_answer("the project name", "stackforge create <name>")),
    };

    let names = template::names();
    let template = match &args.template {
        Some(t) if names.contains(&t.as_str()) => t.clone(),
        Some(t) => return Err(unknown_template(t)),
        None if ask && names.len() > 1 => {
            let options: Vec<(String, String, String)> = names
                .iter()
                .map(|n| ((*n).to_owned(), title(n), template::hint(n).to_owned()))
                .collect();
            prompt::select("Start from", &options).map_err(cancelled)?
        }
        None => template::DEFAULT.to_owned(),
    };

    let owner = match args.owner.as_deref() {
        Some("me") => me(),
        Some(handle) => {
            check_segment(handle).map_err(|p| bad_name(handle, &p.to_string()))?;
            handle.to_owned()
        }
        None if ask => {
            let options = vec![
                (
                    "me".to_owned(),
                    "Just me".to_owned(),
                    match me() {
                        me if me == LOCAL_OWNER => {
                            format!("{LOCAL_OWNER}.{name}, yours for real at your first deploy")
                        }
                        me => app_id(&me, &name),
                    },
                ),
                (
                    "org".to_owned(),
                    "My organization".to_owned(),
                    "its handle, like moreau".to_owned(),
                ),
            ];
            match prompt::select("Owner", &options)
                .map_err(cancelled)?
                .as_str()
            {
                "org" => prompt::text("Organization handle", "moreau", None, |value| {
                    check_segment(value).map_err(|p| p.to_string())
                })
                .map_err(cancelled)?
                .trim()
                .to_owned(),
                _ => me(),
            }
        }
        None if yes => me(),
        None => return Err(needs_answer("the owner", "--owner me, or --owner <handle>")),
    };
    Ok(Answers {
        name,
        template,
        owner,
    })
}

/// The owner `me` stands for: your handle once this computer is signed in, else `local`, which
/// the first deploy replaces by it.
fn me() -> String {
    crate::identity::my_handle()
        .filter(|handle| check_segment(handle).is_ok())
        .unwrap_or_else(|| LOCAL_OWNER.to_owned())
}

fn check_empty(dir: &Path) -> Result<(), Failure> {
    let busy = std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_some());
    if busy {
        return Err(Failure::new(
            Finding::error(
                codes::FOLDER_NOT_EMPTY,
                format!("{} already exists and is not empty", dir.display()),
            )
            .help("choose another name, or empty the folder"),
        ));
    }
    Ok(())
}

/// The Stackforge packages the project gets: those this binary carries, or a checkout's.
fn packages(args: &CreateArgs, dir: &Path) -> Result<Packages, Failure> {
    if template::in_stackforge_workspace(dir) {
        return Ok(Packages::Workspace);
    }
    let Some(folder) = &args.packages else {
        return Ok(Packages::Vendored(template::embedded_packages()));
    };
    template::packages_in(folder)
        .map(Packages::Vendored)
        .map_err(|e| {
            Failure::new(
                Finding::error(
                    codes::NO_PACKAGES,
                    format!("{} does not hold the Stackforge packages", folder.display()),
                )
                .note(e.to_string())
                .help("pass the packages/ folder of a Stackforge checkout, or leave --packages and STACKFORGE_PACKAGES out"),
            )
        })
}

fn install_dependencies(bun: &Path, dir: &Path) -> Result<String, Failure> {
    let output = Command::new(bun)
        .arg("install")
        .current_dir(dir)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| Failure::io(bun, &e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let last = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("bun install failed")
            .trim()
            .to_owned();
        return Err(Failure::new(
            Finding::error(codes::INSTALL_FAILED, "Installing the dependencies failed")
                .note(last)
                .help(format!(
                    "run `bun install` in {} to see the whole error",
                    dir.display()
                )),
        ));
    }
    let version = Command::new(bun)
        .arg("--version")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .unwrap_or_default();
    Ok(version)
}

fn title(template: &str) -> String {
    let mut chars = template.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().collect::<String>() + chars.as_str()
    })
}

fn bad_name(name: &str, why: &str) -> Failure {
    Failure::new(
        Finding::error(
            codes::BAD_NAME,
            format!("{name:?} cannot name an app: {why}"),
        )
        .help("use lowercase letters, digits and hyphens, like moreau-crm"),
    )
}

fn needs_answer(what: &str, how: &str) -> Failure {
    Failure::new(
        Finding::error(
            codes::NEEDS_ANSWER,
            format!("create needs {what}, and there is no terminal to ask"),
        )
        .help(format!("give it on the command line: {how}")),
    )
}

fn unknown_template(name: &str) -> Failure {
    Failure::new(
        Finding::error(
            codes::UNKNOWN_TEMPLATE,
            format!("There is no template {name:?}"),
        )
        .help(format!("templates: {}", template::names().join(", "))),
    )
}

fn cancelled(error: std::io::Error) -> Failure {
    if error.kind() == std::io::ErrorKind::Interrupted {
        // cliclack has already closed the frame on screen.
        return Failure::cancelled();
    }
    Failure::io(&PathBuf::from("<terminal>"), &error)
}

/// A step of create: a spinner inside the Clack frame, or a frozen line elsewhere.
enum Started {
    Frame(prompt::Spinner),
    Line(sf_term::Step),
}

impl Started {
    fn new(term: &Term, ask: bool, running: &str, step: &str) -> Self {
        if ask {
            Self::Frame(prompt::Spinner::start(running))
        } else {
            Self::Line(term.step(step, running))
        }
    }

    fn ok(self, term: &Term, done: &str, detail: &str) {
        match self {
            Self::Frame(spinner) => {
                spinner.stop(format!(
                    "{done} {}",
                    term.paint().dim(&format!("· {detail}"))
                ));
            }
            Self::Line(step) => term.ok(step, detail),
        }
    }

    fn fail(self, term: &Term, message: &str) {
        match self {
            Self::Frame(spinner) => spinner.fail(message),
            Self::Line(step) => term.fail(step, message),
        }
    }
}
