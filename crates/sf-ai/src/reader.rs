//! A provider's stream, read as it comes: what to pass on, and the whole answer at the end.

use serde_json::{Value, json};

use crate::json::{count, field, list, text};

/// Tokens as the provider counts them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tokens {
    /// Those of the cache included.
    pub input: u64,
    pub output: u64,
    pub cached: u64,
    pub written: u64,
}

/// What a stream gave.
#[derive(Debug, Clone, Default)]
pub struct Answer {
    pub content: Vec<Value>,
    /// `None`: the stream stopped before the model did.
    pub reason: Option<&'static str>,
    /// What the provider says went wrong, in its words; the content is then worth nothing.
    pub failure: Option<String>,
    /// `None` while the provider has counted nothing.
    pub tokens: Option<Tokens>,
    /// What was written, tool calls and thinking included, for when there is no count.
    pub characters: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Text,
    Reasoning,
    ToolCall,
    Other,
}

/// A block or a tool call being written.
#[derive(Debug)]
struct Open {
    key: String,
    kind: Kind,
    text: String,
    id: String,
    name: String,
    /// Anthropic's own block, kept for a reasoning part.
    block: Value,
}

/// Reads one answer. Every event goes to the `emit` given with each piece.
#[derive(Debug)]
pub struct AnswerReader {
    anthropic: bool,
    /// The bytes of a line not whole yet.
    line: Vec<u8>,
    parts: Vec<Open>,
    answer: Answer,
    /// A tool call was not whole JSON: fine for an answer cut at its length, a failure otherwise.
    broken: bool,
}

type Emit<'a> = &'a mut dyn FnMut(Value);

impl AnswerReader {
    #[must_use]
    pub fn new(api: &str) -> Self {
        Self {
            anthropic: api == "anthropic",
            line: Vec::new(),
            parts: Vec::new(),
            answer: Answer::default(),
            broken: false,
        }
    }

    /// Takes the next piece of the stream, cut anywhere.
    pub fn push(&mut self, chunk: &[u8], emit: Emit<'_>) {
        self.line.extend_from_slice(chunk);
        while let Some(end) = self.line.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.line.drain(..=end).collect();
            self.read(&line, emit);
        }
    }

    /// The stream is over: the answer it gave.
    pub fn end(mut self, emit: Emit<'_>) -> Answer {
        let line = std::mem::take(&mut self.line);
        self.read(&line, emit);
        self.close_all(emit);
        if self.broken && matches!(self.answer.reason, Some("tool_calls" | "stop")) {
            self.answer
                .failure
                .get_or_insert_with(|| "The model wrote a tool call that is not JSON.".to_owned());
        }
        if self.answer.failure.is_some() {
            self.answer.content.clear();
        }
        self.answer
    }

    fn read(&mut self, line: &[u8], emit: Emit<'_>) {
        // `[DONE]` is not JSON, and nothing else of use is not.
        let Some(data) = line
            .strip_prefix(b"data:")
            .and_then(|data| serde_json::from_slice::<Value>(data).ok())
        else {
            return;
        };
        let error = field(&data, "error");
        if !error.is_null() {
            let said = text(error, "message");
            let said = if said.is_empty() {
                "The provider failed."
            } else {
                said
            };
            self.answer.failure = Some(said.to_owned());
        } else if self.anthropic {
            self.anthropic(&data, emit);
        } else {
            self.chat(&data, emit);
        }
    }

    fn part(&mut self, key: &str) -> Option<&mut Open> {
        self.parts.iter_mut().find(|part| part.key == key)
    }

    fn open(&mut self, key: &str, kind: Kind) {
        if self.part(key).is_none() {
            self.parts.push(Open {
                key: key.to_owned(),
                kind,
                text: String::new(),
                id: String::new(),
                name: String::new(),
                block: json!({}),
            });
        }
    }

    fn write(&mut self, key: &str, added: &str, emit: Emit<'_>) {
        if added.is_empty() {
            return;
        }
        let Some(part) = self.part(key) else { return };
        part.text.push_str(added);
        let kind = part.kind;
        self.answer.characters += added.encode_utf16().count() as u64;
        match kind {
            Kind::Text => emit(json!({ "type": "text", "text": added })),
            Kind::Reasoning => emit(json!({ "type": "reasoning", "text": added })),
            Kind::ToolCall | Kind::Other => {}
        }
    }

    fn close_all(&mut self, emit: Emit<'_>) {
        while !self.parts.is_empty() {
            let part = self.parts.remove(0);
            self.close(part, emit);
        }
    }

    fn close(&mut self, part: Open, emit: Emit<'_>) {
        match part.kind {
            Kind::Text if !part.text.is_empty() => self
                .answer
                .content
                .push(json!({ "type": "text", "text": part.text })),
            Kind::Reasoning if self.anthropic => self.answer.content.push(json!({
                "type": "reasoning",
                "text": part.text,
                "opaque": { "api": "anthropic", "block": part.block },
            })),
            Kind::Reasoning if !part.text.is_empty() => self
                .answer
                .content
                .push(json!({ "type": "reasoning", "text": part.text })),
            Kind::ToolCall => {
                let input = if part.text.is_empty() {
                    Ok(json!({}))
                } else {
                    serde_json::from_str::<Value>(&part.text)
                };
                let Ok(input) = input else {
                    self.broken = true;
                    return;
                };
                let call = json!({
                    "type": "tool_call",
                    "id": part.id,
                    "name": part.name,
                    "input": input,
                });
                self.answer.content.push(call.clone());
                emit(call);
            }
            _ => {}
        }
    }

    // --- Anthropic ---

    fn anthropic(&mut self, data: &Value, emit: Emit<'_>) {
        let key = field(data, "index").to_string();
        match text(data, "type") {
            "message_start" => self.anthropic_usage(field(field(data, "message"), "usage")),
            "content_block_start" => {
                let block = field(data, "content_block");
                let kind = match text(block, "type") {
                    "text" => Kind::Text,
                    "thinking" | "redacted_thinking" => Kind::Reasoning,
                    "tool_use" => Kind::ToolCall,
                    _ => Kind::Other,
                };
                self.open(&key, kind);
                if let Some(part) = self.part(&key) {
                    part.block = block.clone();
                    text(block, "id").clone_into(&mut part.id);
                    text(block, "name").clone_into(&mut part.name);
                }
                self.write(&key, either(block, &["text", "thinking"]), emit);
            }
            "content_block_delta" => {
                let delta = field(data, "delta");
                let added = either(delta, &["text", "thinking", "partial_json"]);
                self.write(&key, added, emit);
                let Some(part) = self.part(&key) else { return };
                if part.kind == Kind::Reasoning && text(&part.block, "type") == "thinking" {
                    let signature = format!(
                        "{}{}",
                        text(&part.block, "signature"),
                        text(delta, "signature")
                    );
                    if let Some(block) = part.block.as_object_mut() {
                        block.insert("thinking".into(), json!(part.text));
                        block.insert("signature".into(), json!(signature));
                    }
                }
            }
            "content_block_stop" => {
                if let Some(at) = self.parts.iter().position(|part| part.key == key) {
                    let part = self.parts.remove(at);
                    self.close(part, emit);
                }
            }
            "message_delta" => {
                self.anthropic_usage(field(data, "usage"));
                match text(field(data, "delta"), "stop_reason") {
                    "" => {}
                    "schema_enforcement_failed" => {
                        self.answer.failure =
                            Some("The model could not follow the schema of the answer.".to_owned());
                    }
                    "max_tokens" | "model_context_window_exceeded" => {
                        self.answer.reason = Some("length");
                    }
                    "tool_use" => self.answer.reason = Some("tool_calls"),
                    "refusal" => self.answer.reason = Some("refused"),
                    _ => self.answer.reason = Some("stop"),
                }
            }
            _ => {}
        }
    }

    /// Anthropic counts apart what came from the cache or went to it.
    fn anthropic_usage(&mut self, usage: &Value) {
        let before = self.answer.tokens.unwrap_or_default();
        let cached = count(usage, "cache_read_input_tokens").unwrap_or(before.cached);
        let written = count(usage, "cache_creation_input_tokens").unwrap_or(before.written);
        let fresh = count(usage, "input_tokens")
            .unwrap_or_else(|| before.input.saturating_sub(before.cached + before.written));
        self.answer.tokens = Some(Tokens {
            input: fresh.saturating_add(cached).saturating_add(written),
            output: count(usage, "output_tokens").unwrap_or(before.output),
            cached,
            written,
        });
    }

    // --- OpenAI's chat completions, and who speaks it ---

    fn chat(&mut self, data: &Value, emit: Emit<'_>) {
        let usage = field(data, "usage");
        if let Some(input) = count(usage, "prompt_tokens") {
            let details = field(usage, "prompt_tokens_details");
            let cached = count(details, "cached_tokens").unwrap_or(0).min(input);
            let written = count(details, "cache_write_tokens").unwrap_or(0);
            self.answer.tokens = Some(Tokens {
                input,
                output: count(usage, "completion_tokens").unwrap_or(0),
                cached,
                written: written.min(input - cached),
            });
        }
        let Some(choice) = list(data, "choices").first() else {
            return;
        };
        let delta = field(choice, "delta");
        self.think(either(delta, &["reasoning_content", "reasoning"]), emit);
        self.say(text(delta, "content"), emit);
        // Mistral's thinking models write in pieces of either kind.
        for piece in list(delta, "content") {
            match text(piece, "type") {
                "text" => self.say(text(piece, "text"), emit),
                "thinking" => {
                    for inner in list(piece, "thinking") {
                        self.think(text(inner, "text"), emit);
                    }
                }
                _ => {}
            }
        }
        let refusal = text(delta, "refusal");
        if !refusal.is_empty() {
            self.say(refusal, emit);
            self.answer.reason = Some("refused");
        }
        for (at, piece) in list(delta, "tool_calls").iter().enumerate() {
            let key = format!("call {}", count(piece, "index").unwrap_or(at as u64));
            let called = field(piece, "function");
            self.open(&key, Kind::ToolCall);
            if let Some(part) = self.part(&key) {
                if part.id.is_empty() {
                    text(piece, "id").clone_into(&mut part.id);
                }
                if part.name.is_empty() {
                    text(called, "name").clone_into(&mut part.name);
                }
            }
            match field(called, "arguments") {
                Value::String(added) => self.write(&key, added, emit),
                Value::Null => {}
                whole => self.write(&key, &whole.to_string(), emit),
            }
        }
        match text(choice, "finish_reason") {
            "" => return,
            "error" => self.answer.failure = Some("The provider failed.".to_owned()),
            "length" | "model_length" => self.answer.reason = Some("length"),
            "content_filter" => self.answer.reason = Some("refused"),
            _ if self.answer.reason.is_none() => {
                // Some servers say `stop` after a tool call.
                let called = self.parts.iter().any(|part| part.kind == Kind::ToolCall);
                self.answer.reason = Some(if called { "tool_calls" } else { "stop" });
            }
            _ => {}
        }
        self.close_all(emit);
    }

    fn say(&mut self, added: &str, emit: Emit<'_>) {
        if !added.is_empty() {
            self.open("text", Kind::Text);
            self.write("text", added, emit);
        }
    }

    fn think(&mut self, added: &str, emit: Emit<'_>) {
        if !added.is_empty() {
            self.open("reasoning", Kind::Reasoning);
            self.write("reasoning", added, emit);
        }
    }
}

/// The first of the fields that holds a text.
fn either<'a>(value: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .map(|key| text(value, key))
        .find(|found| !found.is_empty())
        .unwrap_or_default()
}
