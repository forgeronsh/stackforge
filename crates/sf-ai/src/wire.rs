//! A call to a model as each provider wants it.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};

use crate::json::{field, list, text};

/// Who serves the call.
#[derive(Debug, Clone)]
pub struct Target {
    /// `anthropic`, `openai`, `mistral` or `compatible`.
    pub api: String,
    /// `None`: the provider's own address.
    pub url: Option<String>,
    pub key: Option<String>,
    /// The provider's own name of the model.
    pub model: String,
}

/// The request a provider gets.
#[derive(Debug, Clone)]
pub struct WireRequest {
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Value,
}

fn home(api: &str) -> &'static str {
    match api {
        "anthropic" => "https://api.anthropic.com/v1",
        "openai" => "https://api.openai.com/v1",
        "mistral" => "https://api.mistral.ai/v1",
        _ => "",
    }
}

/// The arguments of `ai.generate` with the contract's defaults written out.
#[must_use]
pub fn normalized(args: &Value) -> Value {
    let mut args = args.clone();
    if let Some(call) = args.as_object_mut() {
        call.entry("tools").or_insert_with(|| json!([]));
        call.entry("max_output").or_insert_with(|| json!(16_000));
        let tools = call.get_mut("tools").and_then(Value::as_array_mut);
        for tool in tools.into_iter().flatten().filter_map(Value::as_object_mut) {
            tool.entry("strict").or_insert(Value::Bool(false));
        }
        if let Some(output) = call.get_mut("output").and_then(Value::as_object_mut) {
            output.entry("strict").or_insert(Value::Bool(false));
        }
    }
    args
}

/// The request a provider gets, always asked for a stream. `args` are [`normalized`].
#[must_use]
pub fn wire_request(target: &Target, args: &Value) -> WireRequest {
    let base = target
        .url
        .as_deref()
        .unwrap_or_else(|| home(&target.api))
        .trim_end_matches('/');
    let mut headers = vec![("content-type", "application/json".to_owned())];
    if target.api == "anthropic" {
        headers.push(("anthropic-version", "2026-10-21".to_owned()));
        if let Some(key) = &target.key {
            headers.push(("x-api-key", key.clone()));
        }
        return WireRequest {
            url: format!("{base}/messages"),
            headers,
            body: anthropic(&target.model, args),
        };
    }
    if let Some(key) = &target.key {
        headers.push(("authorization", format!("Bearer {key}")));
    }
    WireRequest {
        url: format!("{base}/chat/completions"),
        headers,
        body: chat(target, args),
    }
}

/// A tool's answer as the text a model reads.
fn said(output: &Value) -> String {
    output
        .as_str()
        .map_or_else(|| output.to_string(), str::to_owned)
}

fn joined(message: &Value) -> String {
    let texts: Vec<_> = list(message, "content")
        .iter()
        .map(|part| text(part, "text"))
        .collect();
    texts.join("\n\n")
}

/// The text of a file sent as base64.
fn file_text(part: &Value) -> String {
    let bytes = STANDARD.decode(text(part, "data")).unwrap_or_default();
    String::from_utf8_lossy(&bytes).into_owned()
}

fn is_role(message: &Value, role: &str) -> bool {
    text(message, "role") == role
}

// --- Anthropic ---

fn anthropic(model: &str, args: &Value) -> Value {
    let all = list(args, "messages");
    // The instructions the conversation starts with; a later one stays where it was said, so
    // that what the model already read never changes.
    let start = all
        .iter()
        .position(|m| !is_role(m, "system"))
        .unwrap_or(all.len());
    let (first, rest) = all.split_at(start);
    let system = first.iter().map(joined).collect::<Vec<_>>().join("\n\n");
    let mut messages: Vec<(&str, Vec<Value>)> = Vec::new();
    for message in rest {
        let role = match text(message, "role") {
            "tool" => "user",
            role => role,
        };
        let content: Vec<_> = list(message, "content")
            .iter()
            .filter_map(anthropic_part)
            .collect();
        if content.is_empty() {
            continue;
        }
        match messages.last_mut() {
            Some((last, parts)) if *last == role => parts.extend(content),
            _ => messages.push((role, content)),
        }
    }
    let mut body = Map::new();
    body.insert("model".into(), json!(model));
    body.insert("max_tokens".into(), field(args, "max_output").clone());
    body.insert("stream".into(), json!(true));
    if !system.is_empty() {
        body.insert("system".into(), json!(system));
    }
    let messages: Vec<_> = messages
        .into_iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();
    body.insert("messages".into(), json!(messages));
    let tools: Vec<_> = list(args, "tools")
        .iter()
        .map(|tool| {
            let mut wire = json!({
                "name": field(tool, "name"),
                "description": field(tool, "description"),
                "input_schema": field(tool, "input"),
            });
            strict(tool, &mut wire);
            wire
        })
        .collect();
    if !tools.is_empty() {
        body.insert("tools".into(), json!(tools));
    }
    let mut config = Map::new();
    if let Some(output) = args.get("output") {
        let format = json!({ "type": "json_schema", "schema": field(output, "schema") });
        config.insert("format".into(), format);
    }
    if let Some(effort) = args.get("effort") {
        config.insert("effort".into(), effort.clone());
    }
    if !config.is_empty() {
        body.insert("output_config".into(), Value::Object(config));
    }
    // A conversation that goes on is read again at each turn: worth keeping from the second.
    if all.iter().any(|m| is_role(m, "assistant")) {
        body.insert("cache_control".into(), json!({ "type": "ephemeral" }));
    }
    Value::Object(body)
}

fn strict(tool: &Value, wire: &mut Value) {
    if field(tool, "strict") == &json!(true)
        && let Some(wire) = wire.as_object_mut()
    {
        wire.insert("strict".into(), json!(true));
    }
}

fn anthropic_part(part: &Value) -> Option<Value> {
    Some(match text(part, "type") {
        "text" if text(part, "text").is_empty() => return None,
        "text" => json!({ "type": "text", "text": text(part, "text") }),
        // What Anthropic said of its thinking, as it wants it back; nothing for another's.
        "reasoning" => {
            let opaque = field(part, "opaque");
            let block = field(opaque, "block");
            let own = text(opaque, "api") == "anthropic"
                && matches!(text(block, "type"), "thinking" | "redacted_thinking");
            return own.then(|| block.clone());
        }
        "tool_call" => json!({
            "type": "tool_use",
            "id": field(part, "id"),
            "name": field(part, "name"),
            "input": field(part, "input"),
        }),
        "tool_result" => {
            let mut wire = json!({
                "type": "tool_result",
                "tool_use_id": field(part, "id"),
                "content": said(field(part, "output")),
            });
            if field(part, "error") == &json!(true)
                && let Some(wire) = wire.as_object_mut()
            {
                wire.insert("is_error".into(), json!(true));
            }
            wire
        }
        _ => {
            let (media_type, data) = (text(part, "media_type"), text(part, "data"));
            let bytes = json!({ "type": "base64", "media_type": media_type, "data": data });
            if media_type.starts_with("image/") {
                return Some(json!({ "type": "image", "source": bytes }));
            }
            let source = if media_type == "application/pdf" {
                bytes
            } else {
                json!({ "type": "text", "media_type": "text/plain", "data": file_text(part) })
            };
            let mut wire = json!({ "type": "document", "source": source });
            if let (Some(name), Some(wire)) = (part.get("name"), wire.as_object_mut()) {
                wire.insert("title".into(), name.clone());
            }
            wire
        }
    })
}

// --- OpenAI's chat completions, and who speaks it ---

fn chat(target: &Target, args: &Value) -> Value {
    let api = target.api.as_str();
    let messages = list(args, "messages");
    let ids = if api == "mistral" {
        mistral_ids(messages)
    } else {
        Vec::new()
    };
    let mut body = Map::new();
    body.insert("model".into(), json!(target.model));
    body.insert("stream".into(), json!(true));
    if api != "mistral" {
        body.insert("stream_options".into(), json!({ "include_usage": true }));
    }
    let most = if api == "openai" {
        body.insert("store".into(), json!(false));
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    body.insert(most.into(), field(args, "max_output").clone());
    let messages: Vec<_> = messages
        .iter()
        .flat_map(|message| chat_messages(api, message, &ids))
        .collect();
    body.insert("messages".into(), json!(messages));
    let tools: Vec<_> = list(args, "tools")
        .iter()
        .map(|tool| {
            let mut function = json!({
                "name": field(tool, "name"),
                "description": field(tool, "description"),
                "parameters": field(tool, "input"),
            });
            strict(tool, &mut function);
            json!({ "type": "function", "function": function })
        })
        .collect();
    if !tools.is_empty() {
        body.insert("tools".into(), json!(tools));
    }
    if let Some(output) = args.get("output") {
        let format = json!({
            "type": "json_schema",
            "json_schema": {
                "name": "answer",
                "schema": field(output, "schema"),
                "strict": field(output, "strict"),
            },
        });
        body.insert("response_format".into(), format);
    }
    if let Some(effort) = args.get("effort") {
        body.insert("reasoning_effort".into(), effort.clone());
    }
    Value::Object(body)
}

fn chat_messages(api: &str, message: &Value, ids: &[(String, String)]) -> Vec<Value> {
    let call_id = |part: &Value| {
        let id = text(part, "id");
        ids.iter()
            .find(|(known, _)| known == id)
            .map_or_else(|| id.to_owned(), |(_, own)| own.clone())
    };
    let content = list(message, "content");
    let kind = |part: &Value, kind: &str| text(part, "type") == kind;
    match text(message, "role") {
        "system" => vec![json!({ "role": "system", "content": joined(message) })],
        "user" if content.iter().all(|part| kind(part, "text")) => {
            vec![json!({ "role": "user", "content": joined(message) })]
        }
        "user" => {
            let parts: Vec<_> = content
                .iter()
                .map(|part| {
                    if kind(part, "text") {
                        json!({ "type": "text", "text": text(part, "text") })
                    } else {
                        chat_file(api, part)
                    }
                })
                .collect();
            vec![json!({ "role": "user", "content": parts })]
        }
        "tool" => content
            .iter()
            .map(|part| {
                let output = said(field(part, "output"));
                let output = if field(part, "error") == &json!(true) {
                    format!("Error: {output}")
                } else {
                    output
                };
                let mut wire = json!({
                    "role": "tool",
                    "tool_call_id": call_id(part),
                    "content": output,
                });
                // Only Mistral reads the name here.
                if api == "mistral"
                    && let Some(wire) = wire.as_object_mut()
                {
                    wire.insert("name".into(), field(part, "name").clone());
                }
                wire
            })
            .collect(),
        _ => {
            let words: String = content
                .iter()
                .filter(|part| kind(part, "text"))
                .map(|part| text(part, "text"))
                .collect();
            let calls: Vec<_> = content
                .iter()
                .filter(|part| kind(part, "tool_call"))
                .map(|part| {
                    json!({
                        "id": call_id(part),
                        "type": "function",
                        "function": {
                            "name": field(part, "name"),
                            "arguments": field(part, "input").to_string(),
                        },
                    })
                })
                .collect();
            if words.is_empty() && calls.is_empty() {
                return Vec::new();
            }
            let words = if words.is_empty() {
                Value::Null
            } else {
                json!(words)
            };
            let mut wire = json!({ "role": "assistant", "content": words });
            if let (false, Some(wire)) = (calls.is_empty(), wire.as_object_mut()) {
                wire.insert("tool_calls".into(), json!(calls));
            }
            vec![wire]
        }
    }
}

fn chat_file(api: &str, part: &Value) -> Value {
    let media_type = text(part, "media_type");
    let address = format!("data:{media_type};base64,{}", text(part, "data"));
    if media_type.starts_with("image/") {
        return json!({ "type": "image_url", "image_url": { "url": address } });
    }
    if media_type != "application/pdf" {
        return json!({ "type": "text", "text": file_text(part) });
    }
    if api == "mistral" {
        return json!({ "type": "document_url", "document_url": address });
    }
    let name = part
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("document.pdf");
    json!({ "type": "file", "file": { "filename": name, "file_data": address } })
}

/// Mistral takes ids of nine letters and digits only: one made by another provider gets a number
/// of its own, the same each time the conversation is sent.
fn mistral_ids(messages: &[Value]) -> Vec<(String, String)> {
    let mut ids: Vec<(String, String)> = Vec::new();
    for part in messages.iter().flat_map(|m| list(m, "content")) {
        let id = text(part, "id");
        if !matches!(text(part, "type"), "tool_call" | "tool_result")
            || ids.iter().any(|(known, _)| known == id)
        {
            continue;
        }
        let own = if id.len() == 9 && id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            id.to_owned()
        } else {
            format!("call{:05}", ids.len())
        };
        ids.push((id.to_owned(), own));
    }
    ids
}
