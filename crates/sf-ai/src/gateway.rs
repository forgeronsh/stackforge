//! One call to a model, from the app to the provider and back: counted before, tried again when
//! the provider is busy, read as it comes, settled at its real cost whatever happens.

use std::io::Read;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_core::host::{Ai, AiCall, AiListener, AiOutcome, ErrorKind, HostError, OpResult};

use crate::book::{AiBook, Reservation, Spent, cost_of, estimate_input};
use crate::json::{field, text};
use crate::reader::{Answer, AnswerReader, Tokens};
use crate::simulated::simulated;
use crate::wire::{WireRequest, normalized, wire_request};

/// The longest an answer may take, whole or in a stream.
const TIMEOUT: Duration = Duration::from_secs(240);
const STREAM_TIMEOUT: Duration = Duration::from_secs(900);
const CALL_BYTES: usize = 25_165_824;
const RETRIES: [Duration; 2] = [Duration::from_millis(500), Duration::from_secs(2)];
/// The longest a provider's own `retry-after` is waited for.
const PATIENCE: u64 = 10;

/// A provider's answer, its body still to read.
pub struct ProviderReply {
    pub status: u16,
    /// Seconds.
    pub retry_after: Option<u64>,
    pub body: Box<dyn Read + Send>,
}

/// Why no answer came.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotReached {
    Timeout,
    Unreachable,
}

/// The way to the providers.
pub trait Provider: Send + Sync {
    /// Posts a request, following no redirect; reading the body past `within` fails.
    ///
    /// # Errors
    /// When nobody answers.
    fn post(&self, request: &WireRequest, within: Duration) -> Result<ProviderReply, NotReached>;

    /// Waits between two tries.
    fn wait(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

/// The AI of a server: its book and its way out.
pub struct Gateway {
    book: Arc<AiBook>,
    provider: Box<dyn Provider>,
}

impl std::fmt::Debug for Gateway {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Gateway")
    }
}

/// How a call that left ended: what was read, and why it is not an answer.
struct Ended {
    answer: Option<Answer>,
    error: Option<HostError>,
}

impl Gateway {
    #[must_use]
    pub fn new(book: Arc<AiBook>, provider: Box<dyn Provider>) -> Self {
        Self { book, provider }
    }

    /// Asks the provider, again while it is busy; the body of its answer.
    fn ask(
        &self,
        to: &Reservation,
        request: &WireRequest,
        until: Instant,
    ) -> Result<Box<dyn Read + Send>, HostError> {
        let id = &to.source;
        let mut waits = RETRIES.into_iter();
        loop {
            let wait = waits.next();
            let left = until.saturating_duration_since(Instant::now());
            match self.provider.post(request, left) {
                Ok(reply) if reply.status == 200 => return Ok(reply.body),
                Ok(reply) => {
                    let busy = matches!(reply.status, 408 | 429 | 500 | 502 | 503 | 504 | 529);
                    let asked = reply.retry_after.unwrap_or(0);
                    match wait.filter(|_| busy && asked <= PATIENCE) {
                        Some(wait) => self
                            .provider
                            .wait(reply.retry_after.map_or(wait, Duration::from_secs)),
                        None => return Err(refusal(to, reply)),
                    }
                }
                Err(NotReached::Timeout) => return Err(late()),
                Err(NotReached::Unreachable) => match wait {
                    Some(wait) => self.provider.wait(wait),
                    None => {
                        return Err(HostError::new(
                            ErrorKind::Unavailable,
                            format!("The AI source `{id}` cannot be reached."),
                        ));
                    }
                },
            }
        }
    }

    fn answer(
        &self,
        to: &Reservation,
        args: &Value,
        sent: u64,
        listener: Option<AiListener<'_>>,
    ) -> Ended {
        let within = if listener.is_some() {
            STREAM_TIMEOUT
        } else {
            TIMEOUT
        };
        let until = Instant::now() + within;
        let mut out = Out {
            listener,
            heard: true,
        };
        if to.target.api == "simulated" {
            return Ended {
                answer: Some(made(args, sent, &mut out)),
                error: None,
            };
        }
        let mut body = match self.ask(to, &wire_request(&to.target, args), until) {
            Ok(body) => body,
            Err(error) => {
                return Ended {
                    answer: None,
                    error: Some(error),
                };
            }
        };
        let mut reader = AnswerReader::new(&to.target.api);
        let mut buffer = vec![0_u8; 16_384];
        let mut stopped = None;
        while out.heard && stopped.is_none() {
            match body.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    let piece = buffer.get(..read).unwrap_or_default();
                    reader.push(piece, &mut |event| out.emit(event));
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) if Instant::now() < until => stopped = Some(cut()),
                Err(_) => {}
            }
            if Instant::now() >= until {
                stopped = Some(late());
            }
        }
        let answer = reader.end(&mut |event| out.emit(event));
        if !out.heard {
            stopped = Some(HostError::new(
                ErrorKind::Unavailable,
                "Nobody listens any more.",
            ));
        }
        let error = stopped.or_else(|| match &answer.failure {
            Some(why) => Some(HostError::new(ErrorKind::Unavailable, clean(why, to))),
            None => answer.reason.is_none().then(cut),
        });
        Ended {
            answer: Some(answer),
            error,
        }
    }
}

/// Who listens while the model answers, and whether they still do.
struct Out<'a> {
    listener: Option<AiListener<'a>>,
    heard: bool,
}

impl Out<'_> {
    fn emit(&mut self, event: Value) {
        if let Some(listener) = self.listener.as_mut() {
            self.heard = self.heard && listener(event);
        }
    }
}

impl Ai for Gateway {
    fn models(&self) -> OpResult {
        self.book.models()
    }

    fn generate(
        &self,
        call: AiCall<'_>,
        listener: Option<AiListener<'_>>,
    ) -> Result<AiOutcome, HostError> {
        if call.args.to_string().len() > CALL_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!("A call to a model holds {CALL_BYTES} bytes at most."),
            ));
        }
        let args = normalized(call.args);
        let sent = estimate_input(&args);
        let most = field(&args, "max_output").as_u64().unwrap_or(0);
        let name = text(&args, "model");
        let to = self.book.reserve(call.app, call.person, name, sent, most)?;
        let Ended { answer, error } = self.answer(&to, &args, sent, listener);
        let tokens = answer
            .as_ref()
            .map(|answer| counted(answer, sent))
            .unwrap_or_default();
        let cost = to.price.as_ref().map(|price| cost_of(price, tokens));
        self.book.settle(
            &to,
            Spent {
                tokens,
                cost: cost.unwrap_or(0),
            },
        )?;
        let reason = answer.as_ref().and_then(|answer| answer.reason);
        let details = json!({
            "model": name,
            "served_by": to.target.model,
            "source": to.source,
            "input": tokens.input,
            "output": tokens.output,
            "cached": tokens.cached,
            "cost_micros": cost,
            "reason": error.as_ref().map(|e| e.kind.as_str()).or(reason),
        });
        let answer = match (error, answer) {
            (Some(error), _) => Err(error),
            (None, None) => Err(cut()),
            (None, Some(answer)) => Ok(json!({
                "message": { "role": "assistant", "content": answer.content },
                "reason": answer.reason,
                "model": to.target.model,
                "usage": {
                    "input": tokens.input,
                    "output": tokens.output,
                    "cached": tokens.cached,
                    "written": tokens.written,
                    "cost_micros": cost,
                },
                "repeated": false,
            })),
        };
        Ok(AiOutcome { answer, details })
    }
}

/// The provider's count; without one, or with one from before the end, what was seen.
fn counted(answer: &Answer, sent: u64) -> Tokens {
    let written = answer.characters.div_ceil(3);
    match answer.tokens {
        None => Tokens {
            input: sent,
            output: written,
            ..Tokens::default()
        },
        Some(tokens) if answer.reason.is_none() => Tokens {
            output: tokens.output.max(written),
            ..tokens
        },
        Some(tokens) => tokens,
    }
}

fn made(args: &Value, sent: u64, out: &mut Out<'_>) -> Answer {
    let text = simulated(args);
    let letters: Vec<char> = text.chars().collect();
    for piece in letters.chunks(24) {
        let piece: String = piece.iter().collect();
        out.emit(json!({ "type": "text", "text": piece }));
    }
    let characters = text.encode_utf16().count() as u64;
    Answer {
        content: vec![json!({ "type": "text", "text": text })],
        reason: Some("stop"),
        failure: None,
        tokens: Some(Tokens {
            input: sent,
            output: characters.div_ceil(3),
            ..Tokens::default()
        }),
        characters,
    }
}

fn cut() -> HostError {
    HostError::new(
        ErrorKind::Unavailable,
        "The model's answer was cut before its end.",
    )
}

fn late() -> HostError {
    HostError::new(ErrorKind::Timeout, "The model did not answer in time.")
}

/// What an app may read of a provider's words: short, and never the key.
fn clean(message: &str, to: &Reservation) -> String {
    let safe = match &to.target.key {
        Some(key) => message.replace(key.as_str(), "[key]"),
        None => message.to_owned(),
    };
    let short: String = safe.chars().take(300).collect();
    format!("{}: {short}", to.source)
}

/// What a status that is not an answer means for the app.
fn refusal(to: &Reservation, reply: ProviderReply) -> HostError {
    let (id, status) = (&to.source, reply.status);
    match status {
        // Its words may hold a piece of the key.
        401 | 403 => HostError::new(
            ErrorKind::AiNotConfigured,
            format!("The AI source `{id}` refuses the Organization's key."),
        ),
        429 => {
            let mut error = HostError::new(
                ErrorKind::RateLimited,
                format!("The AI source `{id}` takes no more calls for now."),
            );
            error.retry_after = reply.retry_after;
            error
        }
        400..=499 => {
            let mut body = Vec::new();
            // What cannot be read is not said.
            let read = reply.body.take(65_536).read_to_end(&mut body).is_ok();
            let body: Value = serde_json::from_slice(&body)
                .ok()
                .filter(|_| read)
                .unwrap_or_default();
            let said = match text(field(&body, "error"), "message") {
                "" => text(&body, "message"),
                said => said,
            };
            let said = if said.is_empty() {
                format!("refused the call ({status}).")
            } else {
                said.to_owned()
            };
            HostError::new(ErrorKind::MalformedCall, clean(&said, to))
        }
        _ => HostError::new(
            ErrorKind::Unavailable,
            format!("The AI source `{id}` failed ({status})."),
        ),
    }
}
