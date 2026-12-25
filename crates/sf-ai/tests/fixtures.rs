//! The cases of `fixtures/ai`, which the hosts in TypeScript read too.

#![expect(clippy::unwrap_used, reason = "test helpers outside #[test] functions")]

use serde_json::{Value, json};
use sf_ai::{
    AnswerReader, Target, Tokens, cost_of, estimate_input, normalized, simulated, wire_request,
};

fn cases(text: &str) -> Vec<Value> {
    serde_json::from_str(text).unwrap()
}

#[test]
fn each_provider_gets_the_call_as_it_wants_it() {
    for case in cases(include_str!("../../../fixtures/ai/wire.json")) {
        let given = &case["target"];
        let text = |key: &str| given[key].as_str().map(str::to_owned);
        let target = Target {
            api: text("api").unwrap(),
            url: text("url"),
            key: text("key"),
            model: text("model").unwrap(),
        };
        let args = normalized(&case["args"]);
        let request = wire_request(&target, &args);
        let headers: serde_json::Map<_, _> = request
            .headers
            .iter()
            .map(|(name, value)| ((*name).to_owned(), json!(value)))
            .collect();
        let found = json!({ "url": request.url, "headers": headers, "body": request.body });
        assert_eq!(found, case["request"], "{}", case["name"]);
        assert_eq!(json!(estimate_input(&args)), case["input_estimate"]);
    }
}

#[test]
fn an_answer_reads_the_same_wherever_it_is_cut() {
    for case in cases(include_str!("../../../fixtures/ai/read.json")) {
        let stream = case["stream"].as_str().unwrap().as_bytes();
        for at in 0..=stream.len() {
            let mut events = Vec::new();
            let mut emit = |event| events.push(event);
            let mut reader = AnswerReader::new(case["api"].as_str().unwrap());
            reader.push(&stream[..at], &mut emit);
            reader.push(&stream[at..], &mut emit);
            let answer = reader.end(&mut emit);
            let found = json!({
                "content": answer.content,
                "reason": answer.reason,
                "failure": answer.failure,
                "tokens": answer.tokens.map(|t| json!({
                    "input": t.input, "output": t.output, "cached": t.cached, "written": t.written,
                })),
                "characters": answer.characters,
            });
            assert_eq!(found, case["answer"], "{} at {at}", case["name"]);
            assert_eq!(json!(events), case["events"], "{} at {at}", case["name"]);
        }
    }
}

#[test]
fn a_simulated_model_answers_the_same_everywhere() {
    for case in cases(include_str!("../../../fixtures/ai/simulated.json")) {
        assert_eq!(json!(simulated(&case["args"])), case["text"]);
    }
}

#[test]
fn a_call_costs_the_same_everywhere() {
    for case in cases(include_str!("../../../fixtures/ai/cost.json")) {
        let count = |key: &str| case["tokens"][key].as_u64().unwrap();
        let tokens = Tokens {
            input: count("input"),
            output: count("output"),
            cached: count("cached"),
            written: count("written"),
        };
        assert_eq!(json!(cost_of(&case["price"], tokens)), case["cost"]);
    }
}
