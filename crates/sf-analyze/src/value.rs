//! The literal values the Static Analyser reads from the source, owned, so that they outlive the
//! Oxc arena of their file. What is not a literal keeps a reason, never a guess.

use std::collections::HashMap;

use oxc_ast::ast::{
    ArrayExpressionElement, Expression, ObjectPropertyKind, PropertyKey, UnaryOperator,
};
use oxc_span::{GetSpan, Span};

/// A byte range of a file, as Oxc gives it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Range {
    pub start: u32,
    pub end: u32,
}

impl From<Span> for Range {
    fn from(span: Span) -> Self {
        Self {
            start: span.start,
            end: span.end,
        }
    }
}

impl Range {
    pub fn contains(self, other: Self) -> bool {
        self.start <= other.start && other.end <= self.end
    }
}

/// A value read from the source.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
    Array(Vec<Node>),
    /// Properties in source order; a spread or a computed key is kept as an `Unreadable` entry.
    Object(Vec<(String, Node)>),
    /// An identifier that is not a local literal constant: a schema, a function, an import.
    Ident(String),
    /// Code that only gives its value when the app runs: a function, a call, JSX, a member.
    Code,
    /// Something that looks like a literal but is computed: a template with expressions, a
    /// spread, a computed key.
    Unreadable(&'static str),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub value: Value,
    pub range: Range,
}

impl Node {
    pub fn as_str(&self) -> Option<&str> {
        match &self.value {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self.value {
            Value::Bool(b) => Some(b),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[Node]> {
        match &self.value {
            Value::Array(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&[(String, Node)]> {
        match &self.value {
            Value::Object(props) => Some(props),
            _ => None,
        }
    }

    /// A property of an object literal, by name (the last one wins, as in JavaScript).
    pub fn get(&self, key: &str) -> Option<&Node> {
        self.as_object()?
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    /// The first node of this tree that is not a plain literal, if any.
    pub fn first_unreadable(&self) -> Option<&Node> {
        match &self.value {
            Value::Str(_) | Value::Num(_) | Value::Bool(_) | Value::Null => None,
            Value::Array(items) => items.iter().find_map(Node::first_unreadable),
            Value::Object(props) => props.iter().find_map(|(_, v)| v.first_unreadable()),
            Value::Ident(_) | Value::Code | Value::Unreadable(_) => Some(self),
        }
    }

    /// The value as plain JSON, when it is a literal through and through.
    pub fn to_json(&self) -> Option<serde_json::Value> {
        Some(match &self.value {
            Value::Str(s) => serde_json::Value::String(s.clone()),
            Value::Num(n) => {
                if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
                    // Integral and exact in an f64: written without a fraction, as JavaScript does.
                    #[expect(
                        clippy::cast_possible_truncation,
                        reason = "checked integral and in range"
                    )]
                    serde_json::Value::from(*n as i64)
                } else {
                    serde_json::Number::from_f64(*n).map(serde_json::Value::Number)?
                }
            }
            Value::Bool(b) => serde_json::Value::Bool(*b),
            Value::Null => serde_json::Value::Null,
            Value::Array(items) => {
                serde_json::Value::Array(items.iter().map(Node::to_json).collect::<Option<_>>()?)
            }
            Value::Object(props) => {
                let mut map = serde_json::Map::new();
                for (k, v) in props {
                    map.insert(k.clone(), v.to_json()?);
                }
                serde_json::Value::Object(map)
            }
            Value::Ident(_) | Value::Code | Value::Unreadable(_) => return None,
        })
    }

    /// What this node is, for a message: "a template with expressions", "the identifier `x`".
    pub fn describe(&self) -> String {
        match &self.value {
            Value::Str(_) => "a string".to_owned(),
            Value::Num(_) => "a number".to_owned(),
            Value::Bool(_) => "a boolean".to_owned(),
            Value::Null => "null".to_owned(),
            Value::Array(_) => "an array".to_owned(),
            Value::Object(_) => "an object".to_owned(),
            Value::Ident(name) => {
                format!("the identifier `{name}`, which is not a local literal constant")
            }
            Value::Code => "code that runs when the app runs".to_owned(),
            Value::Unreadable(why) => (*why).to_owned(),
        }
    }
}

/// Top-level `const NAME = <literal>` of a file: what an identifier may stand for.
pub type Constants = HashMap<String, Node>;

/// Reads an expression. Identifiers resolve to the file's literal constants.
pub fn read(expr: &Expression<'_>, constants: &Constants) -> Node {
    let expr = expr.get_inner_expression();
    let range = Range::from(expr.span());
    let value = match expr {
        Expression::StringLiteral(lit) => Value::Str(js_string(lit.value)),
        Expression::NumericLiteral(lit) => Value::Num(lit.value),
        Expression::BooleanLiteral(lit) => Value::Bool(lit.value),
        Expression::NullLiteral(_) => Value::Null,
        Expression::TemplateLiteral(tpl) => match tpl.single_quasi() {
            Some(s) => Value::Str(js_string(s)),
            None => Value::Unreadable("a template with expressions"),
        },
        Expression::UnaryExpression(unary) => match (&unary.operator, &unary.argument) {
            (UnaryOperator::UnaryNegation, Expression::NumericLiteral(lit)) => {
                Value::Num(-lit.value)
            }
            _ => Value::Code,
        },
        Expression::Identifier(ident) => match constants.get(ident.name.as_str()) {
            Some(node) => node.value.clone(),
            None => Value::Ident(ident.name.as_str().to_owned()),
        },
        Expression::ArrayExpression(array) => Value::Array(
            array
                .elements
                .iter()
                .map(|el| match el {
                    ArrayExpressionElement::SpreadElement(spread) => Node {
                        value: Value::Unreadable("a spread"),
                        range: Range::from(spread.span),
                    },
                    ArrayExpressionElement::Elision(e) => Node {
                        value: Value::Unreadable("a hole"),
                        range: Range::from(e.span),
                    },
                    other => match other.as_expression() {
                        Some(e) => read(e, constants),
                        None => Node {
                            value: Value::Code,
                            range: Range::from(other.span()),
                        },
                    },
                })
                .collect(),
        ),
        Expression::ObjectExpression(object) => Value::Object(
            object
                .properties
                .iter()
                .map(|prop| match prop {
                    ObjectPropertyKind::ObjectProperty(p) => match property_name(&p.key) {
                        Some(key) => (key, read(&p.value, constants)),
                        None => (
                            String::new(),
                            Node {
                                value: Value::Unreadable("a computed key"),
                                range: Range::from(p.key.span()),
                            },
                        ),
                    },
                    ObjectPropertyKind::MethodProperty(m) => (
                        property_name(&m.key).unwrap_or_default(),
                        Node {
                            value: Value::Code,
                            range: Range::from(m.span),
                        },
                    ),
                    ObjectPropertyKind::SpreadProperty(s) => (
                        String::new(),
                        Node {
                            value: Value::Unreadable("a spread"),
                            range: Range::from(s.span),
                        },
                    ),
                })
                .collect(),
        ),
        _ => Value::Code,
    };
    Node { value, range }
}

/// The name of a non-computed key, or of a computed key that is a plain string.
pub fn property_name(key: &PropertyKey<'_>) -> Option<String> {
    key.static_name().map(|name| js_string(name.as_js_str()))
}

/// A JavaScript string as Rust text; a lone surrogate (never in a name) becomes U+FFFD.
pub fn js_string(s: oxc_str::JSStr<'_>) -> String {
    match s.as_str() {
        Some(text) => text.to_owned(),
        None => s.display().to_string(),
    }
}
