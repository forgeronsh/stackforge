//! One file, read with Oxc: its imports, its SDK declarations with their literal options, and
//! what the code of each declaration reaches (policies, events, tables, context names). Nothing
//! is run. The result is owned, so the Oxc arena is dropped at the end of the file.

use std::collections::{HashMap, HashSet};

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, BindingPattern, CallExpression, Declaration, Expression, ImportDeclarationSpecifier,
    ImportOrExportKind, ModuleExportName, Statement, VariableDeclarationKind,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType};
use oxc_syntax::scope::ScopeFlags;

use crate::value::{Constants, Node, Range, Value, js_string, property_name, read};

/// The package the SDK functions come from.
pub const SDK_MODULE: &str = "@stackforge/sdk";

/// The SDK functions whose calls are declarations, as the SDK exports them (D-040).
pub const SDK_FUNCTIONS: &[&str] = &[
    "app",
    "module",
    "vo",
    "entity",
    "table",
    "policy",
    "action",
    "query",
    "importer",
    "exporter",
    "sharedText",
    "job",
    "schedule",
    "workflow",
    "compute",
    "handler",
    "trigger",
    "message",
    "page",
    "route",
    "view",
    "bridge",
    "consume",
    "service",
    "publicApi",
    "event",
    "setting",
    "flag",
];

/// Query builder methods whose first argument names a table (Kysely).
const TABLE_METHODS: &[&str] = &["selectFrom", "insertInto", "updateTable", "deleteFrom"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Imported {
    Named(String),
    Default,
    Namespace,
}

#[derive(Clone, Debug)]
pub struct Import {
    pub local: String,
    pub imported: Imported,
    pub source: String,
    pub range: Range,
    pub type_only: bool,
}

/// Where an SDK call stands in its file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Placement {
    /// `export const name = sdkFn(...)` at the top of the file: the only accepted form.
    ExportConst(String),
    /// `export default sdkFn(...)`: accepted for `app()` and `module()` only.
    ExportDefault,
    /// At the top of the file, but not as an exported `const`.
    NotExported(Option<String>),
    /// Inside a function, a condition, a loop or a block.
    Nested,
    /// At the top of the file, but inside another expression (`wrap(action(...))`).
    Wrapped,
}

/// A literal string argument found in the code of a declaration.
#[derive(Clone, Debug)]
pub struct Use {
    pub name: String,
    pub range: Range,
}

#[derive(Clone, Debug)]
pub struct SdkCall {
    pub function: String,
    pub placement: Placement,
    pub range: Range,
    pub args: Vec<Node>,
    /// Names taken from the context argument of the declaration's function (`{ deals, mail }`), or
    /// of the steps of a workflow, which has no context of its own.
    pub context: Vec<Use>,
    /// `authorize("deal.move", ...)` in the code.
    pub authorizes: Vec<Use>,
    /// `events.emit("deal.moved", ...)` in the code.
    pub emits: Vec<Use>,
    /// `db.selectFrom("deals")` and the other builders, in the code.
    pub tables: Vec<Use>,
}

/// An `export const x = f(...)` whose `f` is not an SDK function.
#[derive(Clone, Debug)]
pub struct ForeignExport {
    pub name: String,
    pub callee: String,
    pub range: Range,
}

#[derive(Clone, Debug, Default)]
pub struct ParsedFile {
    pub imports: Vec<Import>,
    pub calls: Vec<SdkCall>,
    pub dynamic_imports: Vec<Range>,
    pub foreign_exports: Vec<ForeignExport>,
    pub syntax_errors: Vec<(String, Option<Range>)>,
}

/// Reads one file. `path` only gives the language (`.ts`, `.tsx`).
pub fn parse_file(path: &str, text: &str) -> ParsedFile {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).unwrap_or_else(|_| SourceType::ts());
    let ret = Parser::new(&allocator, text, source_type).parse();
    let mut out = ParsedFile {
        syntax_errors: ret
            .diagnostics
            .errors()
            .map(|e| {
                let range = e.labels.first().map(|l| Range::from(l.span()));
                (e.message.to_string(), range)
            })
            .collect(),
        ..ParsedFile::default()
    };
    let program = &ret.program;

    // Imports first: they say which local names are SDK functions.
    let mut sdk_names: HashMap<String, String> = HashMap::new();
    let mut sdk_namespaces: HashSet<String> = HashSet::new();
    let mut sdk_sources: HashSet<String> = HashSet::new();
    for stmt in &program.body {
        if let Statement::ImportDeclaration(decl) = stmt {
            let source = js_string(decl.source.value);
            let decl_type_only = decl.import_kind == ImportOrExportKind::Type;
            for spec in decl.specifiers.iter().flatten() {
                let (local, imported, type_only) = match spec {
                    ImportDeclarationSpecifier::ImportSpecifier(s) => (
                        s.local.name.as_str().to_owned(),
                        Imported::Named(export_name(&s.imported)),
                        decl_type_only || s.import_kind == ImportOrExportKind::Type,
                    ),
                    ImportDeclarationSpecifier::ImportDefaultSpecifier(s) => (
                        s.local.name.as_str().to_owned(),
                        Imported::Default,
                        decl_type_only,
                    ),
                    ImportDeclarationSpecifier::ImportNamespaceSpecifier(s) => (
                        s.local.name.as_str().to_owned(),
                        Imported::Namespace,
                        decl_type_only,
                    ),
                };
                if source == SDK_MODULE && !type_only {
                    match &imported {
                        Imported::Named(name) if SDK_FUNCTIONS.contains(&name.as_str()) => {
                            sdk_names.insert(local.clone(), name.clone());
                        }
                        Imported::Named(name) if name == "on" => {
                            sdk_sources.insert(local.clone());
                        }
                        Imported::Namespace => {
                            sdk_namespaces.insert(local.clone());
                        }
                        _ => {}
                    }
                }
                out.imports.push(Import {
                    local,
                    imported,
                    source: source.clone(),
                    range: Range::from(spec.span()),
                    type_only,
                });
            }
            if decl.specifiers.as_ref().is_none_or(|s| s.is_empty()) {
                // `import "./side-effect"`: still an import for the import rules.
                out.imports.push(Import {
                    local: String::new(),
                    imported: Imported::Namespace,
                    source,
                    range: Range::from(decl.span),
                    type_only: decl_type_only,
                });
            }
        }
    }
    let sdk = Sdk {
        names: sdk_names,
        namespaces: sdk_namespaces,
        sources: sdk_sources,
    };

    // Literal constants of the file, which a declaration may name (`name: NAME`).
    let mut constants = Constants::new();
    for stmt in &program.body {
        let decl = match stmt {
            Statement::VariableDeclaration(v) => v,
            Statement::ExportDeclaration(e) => match &e.declaration {
                Declaration::VariableDeclaration(v) => v,
                _ => continue,
            },
            _ => continue,
        };
        if decl.kind != VariableDeclarationKind::Const {
            continue;
        }
        for d in &decl.declarations {
            if let (BindingPattern::BindingIdentifier(id), Some(init)) = (&d.id, &d.init) {
                let node = read(init, &Constants::new());
                if node.first_unreadable().is_none() {
                    constants.insert(id.name.as_str().to_owned(), node);
                }
            }
        }
    }

    // Declarations at the top of the file.
    let mut top: HashMap<Range, Placement> = HashMap::new();
    for stmt in &program.body {
        match stmt {
            Statement::ExportDeclaration(e) => {
                if let Declaration::VariableDeclaration(v) = &e.declaration {
                    for d in &v.declarations {
                        let Some(init) = &d.init else { continue };
                        let name = binding_name(&d.id);
                        match direct_call(init) {
                            Some(call) if sdk.function(call).is_some() => {
                                let placement = match (&name, v.kind) {
                                    (Some(n), VariableDeclarationKind::Const) => {
                                        Placement::ExportConst(n.clone())
                                    }
                                    _ => Placement::NotExported(name.clone()),
                                };
                                top.insert(Range::from(call.span), placement);
                            }
                            Some(call) => {
                                if let Some(n) = name {
                                    out.foreign_exports.push(ForeignExport {
                                        name: n,
                                        callee: callee_text(&call.callee),
                                        range: Range::from(call.span),
                                    });
                                }
                            }
                            None => {}
                        }
                    }
                }
            }
            Statement::VariableDeclaration(v) => {
                for d in &v.declarations {
                    if let Some(call) = d.init.as_ref().and_then(direct_call)
                        && sdk.function(call).is_some()
                    {
                        top.insert(
                            Range::from(call.span),
                            Placement::NotExported(binding_name(&d.id)),
                        );
                    }
                }
            }
            Statement::ExportDefaultDeclaration(e) => {
                if let Some(call) = e.declaration.as_expression().and_then(direct_call)
                    && sdk.function(call).is_some()
                {
                    top.insert(Range::from(call.span), Placement::ExportDefault);
                }
            }
            Statement::ExpressionStatement(e) => {
                if let Some(call) = direct_call(&e.expression)
                    && sdk.function(call).is_some()
                {
                    top.insert(Range::from(call.span), Placement::NotExported(None));
                }
            }
            _ => {}
        }
    }

    let mut walker = Walker {
        sdk: &sdk,
        constants: &constants,
        top: &top,
        depth: 0,
        calls: Vec::new(),
        dynamic_imports: Vec::new(),
        authorizes: Vec::new(),
        emits: Vec::new(),
        tables: Vec::new(),
        steps: Vec::new(),
    };
    walker.visit_program(program);
    let Walker {
        mut calls,
        dynamic_imports,
        authorizes,
        emits,
        tables,
        steps,
        ..
    } = walker;

    // Each use belongs to the innermost declaration that contains it.
    let owner = |range: Range, calls: &[SdkCall]| -> Option<usize> {
        calls
            .iter()
            .enumerate()
            .filter(|(_, c)| c.range.contains(range))
            .min_by_key(|(_, c)| c.range.end - c.range.start)
            .map(|(i, _)| i)
    };
    for (list, kind) in [(authorizes, 0), (emits, 1), (tables, 2), (steps, 3)] {
        for u in list {
            if let Some(i) = owner(u.range, &calls)
                && let Some(call) = calls.get_mut(i)
            {
                match kind {
                    0 => call.authorizes.push(u),
                    1 => call.emits.push(u),
                    2 => call.tables.push(u),
                    // Any other `run` with a callback is the app's own business.
                    _ if call.function == "workflow" => call.context.push(u),
                    _ => {}
                }
            }
        }
    }
    calls.sort_by_key(|c| c.range.start);
    out.calls = calls;
    out.dynamic_imports = dynamic_imports;
    out
}

struct Sdk {
    names: HashMap<String, String>,
    namespaces: HashSet<String>,
    /// The local names of `on`, whose calls say what starts a trigger.
    sources: HashSet<String>,
}

impl Sdk {
    /// Whether an expression is the `on` of the SDK.
    fn is_on(&self, expr: &Expression<'_>) -> bool {
        match expr.get_inner_expression() {
            Expression::Identifier(id) => self.sources.contains(id.name.as_str()),
            Expression::StaticMemberExpression(m) => {
                m.property.name.as_str() == "on"
                    && matches!(m.object.get_inner_expression(),
                        Expression::Identifier(ns) if self.namespaces.contains(ns.name.as_str()))
            }
            _ => false,
        }
    }

    /// The SDK function a call calls, if it calls one.
    fn function(&self, call: &CallExpression<'_>) -> Option<String> {
        match call.callee.get_inner_expression() {
            Expression::Identifier(id) => self.names.get(id.name.as_str()).cloned(),
            Expression::StaticMemberExpression(m) => match m.object.get_inner_expression() {
                Expression::Identifier(ns) if self.namespaces.contains(ns.name.as_str()) => {
                    let name = m.property.name.as_str();
                    SDK_FUNCTIONS.contains(&name).then(|| name.to_owned())
                }
                _ => None,
            },
            _ => None,
        }
    }
}

/// What a `trigger()` amounts to, by its source: `on.cron(...)` a job, `on.timer(...)` a schedule,
/// `on.event(...)` a handler, `on.webhook(...)` a webhook, `on.mail(...)` and `on.mailStatus(...)`
/// triggers of mails, `on.bridge(issueClosed)` a handler of another app's event, with the fields the
/// source gives.
/// `None` when `on` is not one of these calls, written in place.
fn trigger_source(
    sdk: &Sdk,
    trigger: &CallExpression<'_>,
    constants: &Constants,
) -> Option<(&'static str, Vec<(String, Node)>)> {
    let options = trigger.arguments.first()?.as_expression()?;
    let Expression::ObjectExpression(options) = options.get_inner_expression() else {
        return None;
    };
    let on = options
        .properties
        .iter()
        .find_map(|property| match property {
            oxc_ast::ast::ObjectPropertyKind::ObjectProperty(p)
                if p.key.is_specific_static_name("on") =>
            {
                Some(p.value.get_inner_expression())
            }
            _ => None,
        })?;
    let Expression::CallExpression(source) = on else {
        return None;
    };
    let Expression::StaticMemberExpression(callee) = source.callee.get_inner_expression() else {
        return None;
    };
    if !sdk.is_on(&callee.object) {
        return None;
    }
    let (function, first) = match callee.property.name.as_str() {
        "cron" => ("job", Some("cron")),
        "event" => ("handler", Some("event")),
        "timer" => ("schedule", None),
        "webhook" => ("webhook", None),
        "mail" => ("receivedMail", None),
        "mailStatus" => ("mail", None),
        // Its argument is the `consume()` itself, which only the app that runs can tell.
        "bridge" => {
            let given = source.arguments.len() == 1;
            return given.then(|| ("bridge_handler", Vec::new()));
        }
        _ => return None,
    };
    let mut args = source
        .arguments
        .iter()
        .map(|a| a.as_expression().map(|e| read(e, constants)));
    let mut fields = Vec::new();
    if let Some(first) = first {
        fields.push((first.to_owned(), args.next()??));
    }
    match args.next() {
        None => {}
        Some(Some(Node {
            value: Value::Object(more),
            ..
        })) => fields.extend(more),
        Some(_) => return None,
    }
    Some((function, fields))
}

struct Walker<'s> {
    sdk: &'s Sdk,
    constants: &'s Constants,
    top: &'s HashMap<Range, Placement>,
    /// Functions, conditions, loops and blocks around the current node.
    depth: u32,
    calls: Vec<SdkCall>,
    dynamic_imports: Vec<Range>,
    authorizes: Vec<Use>,
    emits: Vec<Use>,
    tables: Vec<Use>,
    /// What the callbacks of `step.run("name", ({ deals }) => ...)` take from the context.
    steps: Vec<Use>,
}

impl<'a> Visit<'a> for Walker<'_> {
    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        let range = Range::from(it.span);
        if let Some(mut function) = self.sdk.function(it) {
            let placement = match self.top.get(&range) {
                Some(p) => p.clone(),
                None if self.depth > 0 => Placement::Nested,
                None => Placement::Wrapped,
            };
            let mut args: Vec<Node> = it
                .arguments
                .iter()
                .map(|a| match a {
                    Argument::SpreadElement(s) => Node {
                        value: Value::Unreadable("a spread"),
                        range: Range::from(s.span),
                    },
                    other => match other.as_expression() {
                        Some(e) => read(e, self.constants),
                        None => Node {
                            value: Value::Code,
                            range: Range::from(other.span()),
                        },
                    },
                })
                .collect();
            if function == "trigger"
                && let Some((is, fields)) = trigger_source(self.sdk, it, self.constants)
                && let Some(Node {
                    value: Value::Object(options),
                    ..
                }) = args.first_mut()
            {
                is.clone_into(&mut function);
                options.retain(|(key, _)| key != "on");
                options.extend(fields);
            }
            let context = it
                .arguments
                .iter()
                .rev()
                .filter(|_| function != "workflow")
                .find_map(|arg| names_of(arg, 1))
                .unwrap_or_default();
            self.calls.push(SdkCall {
                function,
                placement,
                range,
                args,
                context,
                authorizes: Vec::new(),
                emits: Vec::new(),
                tables: Vec::new(),
            });
        } else if let Some(first) = first_string(it) {
            match it.callee.get_inner_expression() {
                Expression::Identifier(id) if id.name.as_str() == "authorize" => {
                    self.authorizes.push(first);
                }
                Expression::StaticMemberExpression(m) => {
                    let method = m.property.name.as_str();
                    if method == "emit" {
                        self.emits.push(first);
                    } else if method == "run" {
                        let step = it.arguments.get(1).and_then(|arg| names_of(arg, 0));
                        self.steps.extend(step.unwrap_or_default());
                    } else if TABLE_METHODS.contains(&method) {
                        // `selectFrom("deals as d")`: the table is the first word.
                        let name = first
                            .name
                            .split_whitespace()
                            .next()
                            .unwrap_or("")
                            .to_owned();
                        self.tables.push(Use {
                            name,
                            range: first.range,
                        });
                    }
                }
                _ => {}
            }
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_import_expression(&mut self, it: &oxc_ast::ast::ImportExpression<'a>) {
        self.dynamic_imports.push(Range::from(it.span));
        walk::walk_import_expression(self, it);
    }

    fn visit_function(&mut self, it: &oxc_ast::ast::Function<'a>, flags: ScopeFlags) {
        self.depth += 1;
        walk::walk_function(self, it, flags);
        self.depth -= 1;
    }

    fn visit_arrow_function_expression(&mut self, it: &oxc_ast::ast::ArrowFunctionExpression<'a>) {
        self.depth += 1;
        walk::walk_arrow_function_expression(self, it);
        self.depth -= 1;
    }

    fn visit_class(&mut self, it: &oxc_ast::ast::Class<'a>) {
        self.depth += 1;
        walk::walk_class(self, it);
        self.depth -= 1;
    }

    fn visit_block_statement(&mut self, it: &oxc_ast::ast::BlockStatement<'a>) {
        self.depth += 1;
        walk::walk_block_statement(self, it);
        self.depth -= 1;
    }

    fn visit_if_statement(&mut self, it: &oxc_ast::ast::IfStatement<'a>) {
        self.depth += 1;
        walk::walk_if_statement(self, it);
        self.depth -= 1;
    }

    fn visit_for_statement(&mut self, it: &oxc_ast::ast::ForStatement<'a>) {
        self.depth += 1;
        walk::walk_for_statement(self, it);
        self.depth -= 1;
    }

    fn visit_for_of_statement(&mut self, it: &oxc_ast::ast::ForOfStatement<'a>) {
        self.depth += 1;
        walk::walk_for_of_statement(self, it);
        self.depth -= 1;
    }

    fn visit_for_in_statement(&mut self, it: &oxc_ast::ast::ForInStatement<'a>) {
        self.depth += 1;
        walk::walk_for_in_statement(self, it);
        self.depth -= 1;
    }

    fn visit_while_statement(&mut self, it: &oxc_ast::ast::WhileStatement<'a>) {
        self.depth += 1;
        walk::walk_while_statement(self, it);
        self.depth -= 1;
    }

    fn visit_do_while_statement(&mut self, it: &oxc_ast::ast::DoWhileStatement<'a>) {
        self.depth += 1;
        walk::walk_do_while_statement(self, it);
        self.depth -= 1;
    }

    fn visit_switch_statement(&mut self, it: &oxc_ast::ast::SwitchStatement<'a>) {
        self.depth += 1;
        walk::walk_switch_statement(self, it);
        self.depth -= 1;
    }

    fn visit_try_statement(&mut self, it: &oxc_ast::ast::TryStatement<'a>) {
        self.depth += 1;
        walk::walk_try_statement(self, it);
        self.depth -= 1;
    }
}

/// The call an initializer is, once parentheses and TypeScript wrappers are taken off.
fn direct_call<'b, 'a>(expr: &'b Expression<'a>) -> Option<&'b CallExpression<'a>> {
    match expr.get_inner_expression() {
        Expression::CallExpression(call) => Some(call),
        _ => None,
    }
}

fn binding_name(pattern: &BindingPattern<'_>) -> Option<String> {
    match pattern {
        BindingPattern::BindingIdentifier(id) => Some(id.name.as_str().to_owned()),
        _ => None,
    }
}

fn export_name(name: &ModuleExportName<'_>) -> String {
    match name {
        ModuleExportName::IdentifierName(n) => n.name.as_str().to_owned(),
        ModuleExportName::IdentifierReference(n) => n.name.as_str().to_owned(),
        ModuleExportName::StringLiteral(s) => js_string(s.value),
    }
}

fn callee_text(callee: &Expression<'_>) -> String {
    match callee.get_inner_expression() {
        Expression::Identifier(id) => id.name.as_str().to_owned(),
        Expression::StaticMemberExpression(m) => {
            format!("{}.{}", callee_text(&m.object), m.property.name.as_str())
        }
        _ => "a function".to_owned(),
    }
}

/// The first argument of a call, when it is a plain string.
fn first_string(call: &CallExpression<'_>) -> Option<Use> {
    let expr = call.arguments.first()?.as_expression()?;
    match expr.get_inner_expression() {
        Expression::StringLiteral(s) => Some(Use {
            name: js_string(s.value),
            range: Range::from(s.span),
        }),
        Expression::TemplateLiteral(t) => t.single_quasi().map(|s| Use {
            name: js_string(s),
            range: Range::from(t.span),
        }),
        _ => None,
    }
}

/// The names destructured from one parameter of a function: the second one of a declaration,
/// `async (input, { deals, mail }) => ...`, gives `deals` and `mail`; the step of a workflow has
/// them first.
fn names_of(arg: &Argument<'_>, position: usize) -> Option<Vec<Use>> {
    let params = match arg.as_expression()?.get_inner_expression() {
        Expression::ArrowFunctionExpression(f) => &f.params,
        Expression::FunctionExpression(f) => &f.params,
        _ => return None,
    };
    let BindingPattern::ObjectPattern(pattern) = &params.items.get(position)?.pattern else {
        return Some(Vec::new());
    };
    Some(
        pattern
            .properties
            .iter()
            .filter_map(|p| {
                property_name(&p.key).map(|name| Use {
                    name,
                    range: Range::from(p.span),
                })
            })
            .collect(),
    )
}
