//! What an app may read of the content of a mail: HTML that runs and loads nothing, and the words
//! of an answer without the conversation quoted under it. `mail-text.ts` of
//! `@stackforge/host-core` does the same; `fixtures/mail-text/` says what is expected of both.

use std::sync::LazyLock;

use regex::Regex;

const KEPT: &[&str] = &[
    "a",
    "abbr",
    "b",
    "blockquote",
    "br",
    "caption",
    "center",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "div",
    "dl",
    "dt",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "i",
    "img",
    "ins",
    "li",
    "ol",
    "p",
    "pre",
    "q",
    "s",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "u",
    "ul",
];
const VOID: &[&str] = &["br", "col", "hr", "img"];
/// Gone with what they hold.
const DROPPED: &[&str] = &[
    "audio",
    "canvas",
    "iframe",
    "math",
    "noembed",
    "noframes",
    "noscript",
    "object",
    "plaintext",
    "script",
    "select",
    "style",
    "svg",
    "template",
    "textarea",
    "title",
    "video",
    "xmp",
];
/// More tags open than this and the rest are read as if they were not there.
const MAX_DEPTH: usize = 100;

fn attributes_of(tag: &str) -> &'static [&'static str] {
    match tag {
        "a" => &["href"],
        "img" => &["src", "alt", "width", "height"],
        "ol" => &["start"],
        "td" | "th" => &["colspan", "rowspan", "align", "valign"],
        _ => &[],
    }
}

/// The patterns that compile; a test says that all of them do.
fn patterns(all: &[&str]) -> Vec<Regex> {
    all.iter().filter_map(|p| Regex::new(p).ok()).collect()
}

const ENTITY: &str = r"&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]{2,4}));?";
static ENTITIES: LazyLock<Vec<Regex>> = LazyLock::new(|| patterns(&[ENTITY]));

fn decode(text: &str) -> String {
    let mut out = text.to_owned();
    for entity in ENTITIES.iter() {
        out = entity
            .replace_all(text, |found: &regex::Captures<'_>| {
                let part = |n| found.get(n).map(|m| m.as_str());
                let code = match (part(1), part(2), part(3)) {
                    (Some(decimal), ..) => decimal.parse().ok(),
                    (_, Some(hex), _) => u32::from_str_radix(hex, 16).ok(),
                    (.., name) => {
                        let known = match name.unwrap_or_default() {
                            "amp" => "&",
                            "apos" => "'",
                            "gt" => ">",
                            "lt" => "<",
                            "nbsp" => "\u{a0}",
                            "quot" => "\"",
                            _ => part(0).unwrap_or_default(),
                        };
                        return known.to_owned();
                    }
                };
                code.filter(|code| *code > 0)
                    .and_then(char::from_u32)
                    .unwrap_or('\u{fffd}')
                    .to_string()
            })
            .into_owned();
    }
    out
}

fn encode(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// An attribute as it is kept, or `None`: a link goes to a page or an address, an image is
/// attached.
fn kept(tag: &str, name: &str, raw: &str) -> Option<String> {
    if !["dir", "lang", "title"].contains(&name) && !attributes_of(tag).contains(&name) {
        return None;
    }
    // Browsers skip the control characters inside an address.
    let value: String = decode(raw).chars().filter(|c| !c.is_control()).collect();
    let value = value.trim();
    let lower = value.to_ascii_lowercase();
    let starts = |with: &[&str]| with.iter().any(|w| lower.starts_with(w));
    match name {
        "href" if !starts(&["http://", "https://", "mailto:", "tel:"]) => None,
        "src" if !starts(&["cid:"]) => None,
        _ => Some(value.to_owned()),
    }
}

/// Where the tag whose inside starts at `from` ends (its `>`), quotes respected.
fn end_of_tag(html: &str, from: usize) -> Option<usize> {
    let mut quote = None;
    // Whether an `=` came last, spaces aside: a quote opens a value only there.
    let mut equals = false;
    for (i, c) in html.get(from..)?.char_indices() {
        match quote {
            Some(open) if open == c => quote = None,
            Some(_) => {}
            None if equals && matches!(c, '"' | '\'') => quote = Some(c),
            None if c == '>' => return Some(from + i),
            None => {}
        }
        equals = c == '=' || (equals && c.is_whitespace());
    }
    None
}

/// The name a tag starts with, in lowercase letters: of `<p …` or `</p …`.
fn name_of(tag: &str) -> Option<&str> {
    let named = tag.strip_prefix('<')?;
    let named = named.strip_prefix('/').unwrap_or(named);
    let long = named
        .bytes()
        .take(38)
        .take_while(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b':' | b'-'))
        .count();
    named
        .get(..long)
        .filter(|name| name.starts_with(|c: char| c.is_ascii_lowercase()))
}

const ATTRIBUTE: &str = r#"([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))"#;
static ATTRIBUTES: LazyLock<Vec<Regex>> = LazyLock::new(|| patterns(&[ATTRIBUTE]));

/// The attributes kept of a tag, from what follows its name.
fn attributes(tag: &str, inside: &str) -> Vec<(String, String)> {
    let mut all: Vec<(String, String)> = Vec::new();
    let Some(attribute) = ATTRIBUTES.first() else {
        return all;
    };
    let mut at = 0;
    while let Some(found) = attribute.captures_at(inside, at) {
        let (Some(whole), Some(key)) = (found.get(0), found.get(1)) else {
            break;
        };
        // What follows an `=` is a value, never a name.
        let before = inside
            .get(..key.start())
            .and_then(|b| b.chars().next_back());
        if before.is_some_and(|c| matches!(c, '=' | '<' | '>')) {
            at = key.end();
            continue;
        }
        at = whole.end();
        let name = key.as_str().to_lowercase();
        let raw = (2..=4)
            .find_map(|n| found.get(n))
            .map_or("", |m| m.as_str());
        if let Some(value) = kept(tag, &name, raw)
            && !all.iter().any(|(n, _)| *n == name)
        {
            all.push((name, value));
        }
    }
    all
}

/// The HTML of a mail written again with nothing but what is listed above, every tag closed.
pub(crate) fn safe_html(html: &str) -> String {
    // ASCII alone: the positions must stay those of `html`.
    let lower = html.to_ascii_lowercase();
    let mut open: Vec<&str> = Vec::new();
    let mut out = String::new();
    let mut at = 0;
    while let Some(rest) = html.get(at..).filter(|rest| !rest.is_empty()) {
        let next = rest.find('<').unwrap_or(rest.len());
        let words = rest.get(..next).unwrap_or_default();
        out.push_str(&words.replace('>', "&gt;"));
        at += next;
        let (Some(rest), Some(low)) = (html.get(at..), lower.get(at..)) else {
            break;
        };
        if rest.is_empty() {
            break;
        }
        if low.starts_with("<!--") {
            let Some(end) = rest.get(4..).and_then(|r| r.find("-->")) else {
                break;
            };
            at += 4 + end + 3;
            continue;
        }
        let name = name_of(low);
        if name.is_none() && !["<!", "<?", "</"].iter().any(|s| low.starts_with(s)) {
            out.push_str("&lt;");
            at += 1;
            continue;
        }
        let Some(end) = end_of_tag(html, at + 1) else {
            break;
        };
        let start = at;
        at = end + 1;
        let Some(name) = name else { continue };
        if low.starts_with("</") {
            if let Some(depth) = open.iter().rposition(|tag| *tag == name) {
                close(&mut out, open.split_off(depth));
            }
            continue;
        }
        if DROPPED.contains(&name) {
            let end = format!("</{name}");
            let Some(end) = lower.get(at..).and_then(|r| r.find(&end)) else {
                break;
            };
            at += end;
            continue;
        }
        let void = VOID.contains(&name);
        if !KEPT.contains(&name) || (open.len() >= MAX_DEPTH && !void) {
            continue;
        }
        let inside = html.get(start + 1 + name.len()..end).unwrap_or_default();
        let mut attributes = attributes(name, inside);
        let has = |key: &str| attributes.iter().any(|(n, _)| n == key);
        // An image that is not in the mail tells its sender who opened it.
        if name == "img" && !has("src") {
            continue;
        }
        if has("href") {
            attributes.push(("rel".into(), "noopener noreferrer nofollow".into()));
        }
        out.push('<');
        out.push_str(name);
        for (key, value) in &attributes {
            out.push_str(&format!(" {key}=\"{}\"", encode(value)));
        }
        out.push('>');
        if !void {
            open.push(name);
        }
    }
    close(&mut out, open);
    out
}

fn close(out: &mut String, tags: Vec<&str>) {
    for tag in tags.into_iter().rev() {
        out.push_str(&format!("</{tag}>"));
    }
}

/// Each pattern and what takes its place, in order.
const WORDS: &[(&str, &str)] = &[
    (r"\s+", " "),
    (
        r"<(?:br|hr)>|</(?:p|div|li|tr|h[1-6]|blockquote|pre|table|dd|dt)>",
        "\n",
    ),
    (r"</t[dh]>", "\t"),
    (r"<[^>]*>", ""),
];
static WORDS_OF: LazyLock<Vec<Regex>> =
    LazyLock::new(|| patterns(&WORDS.iter().map(|(p, _)| *p).collect::<Vec<_>>()));

/// The words of a mail that came without its text: of what `safe_html` gave.
pub(crate) fn text_of_html(safe: &str) -> String {
    let mut text = safe.to_owned();
    for (pattern, (_, by)) in WORDS_OF.iter().zip(WORDS) {
        text = pattern.replace_all(&text, *by).into_owned();
    }
    let text = decode(&text).replace('\u{a0}', " ");
    let mut out: Vec<&str> = Vec::new();
    // One empty line at most between two others.
    for line in text.split('\n').map(str::trim) {
        if !(line.is_empty() && out.last().is_some_and(|last| last.is_empty())) {
            out.push(line);
        }
    }
    out.join("\n").trim().to_owned()
}

/// The line a mail program writes above what it quotes, in the languages met most.
const HEADS: &[&str] = &[
    r"(?i)^on\s.{4,300}\swrote\s*:$",
    r"(?i)^le\s.{4,300}\sa écrit\s*:$",
    r"(?i)^am\s.{4,300}\sschrieb.{0,200}:$",
    r"(?i)^el\s.{4,300}\sescribió\s*:$",
    r"(?i)^il\s.{4,300}\sha scritto\s*:$",
    r"(?i)^op\s.{4,300}\sschreef.{0,200}:$",
    r"(?i)^-{2,}\s*(?:original message|forwarded message|message d.origine|message original|message transféré|ursprüngliche nachricht|mensaje original|messaggio originale)\s*-{2,}$",
    r"^_{20,}$",
];
const FROM: &str = r"(?i)^\*?(?:from|de|von|da|van)\s*:\*?\s";
const SENT: &str = r"(?i)^\*?(?:sent|date|envoyé|envoyé le|gesendet|datum|enviado|inviato|data|verzonden)\s*:\*?\s";
static HEADS_OF: LazyLock<Vec<Regex>> = LazyLock::new(|| patterns(HEADS));
static LISTED: LazyLock<Vec<Regex>> = LazyLock::new(|| patterns(&[FROM, SENT]));
/// No head is longer: what is longer is not looked at.
const HEAD_BYTES: usize = 4000;

/// What the person wrote, without the conversation their mail program quoted.
pub(crate) fn reply_of(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let at = |i: usize| lines.get(i).map_or("", |line| line.trim());
    let is_head = |line: &str| line.len() < HEAD_BYTES && HEADS_OF.iter().any(|h| h.is_match(line));
    let head = |i: usize| -> bool {
        if at(i).is_empty() || at(i).len() >= HEAD_BYTES {
            return false;
        }
        // A long head goes on over the next line, or the next two.
        let two = format!("{} {}", at(i), at(i + 1));
        let three = format!("{} {}", two.trim(), at(i + 2));
        if [at(i), two.trim(), three.trim()].into_iter().any(is_head) {
            return true;
        }
        let [from, sent] = LISTED.as_slice() else {
            return false;
        };
        from.is_match(at(i)) && (1..=3).any(|n| sent.is_match(at(i + n)))
    };
    let cut = (0..lines.len()).find(|i| head(*i));
    let quoted = |line: &str| line.trim_start().starts_with('>');
    let mut above: Vec<&str> = lines
        .iter()
        .take(cut.unwrap_or(lines.len()))
        .copied()
        .collect();
    while above
        .last()
        .is_some_and(|line| line.trim().is_empty() || quoted(line))
    {
        above.pop();
    }
    let written = above.join("\n").trim().to_owned();
    if !written.is_empty() {
        return written;
    }
    // Answered below, or between the lines quoted.
    let below: Vec<&str> = lines
        .iter()
        .skip(cut.map_or(0, |cut| cut + 1))
        .filter(|line| !quoted(line))
        .copied()
        .collect();
    let below = below.join("\n").trim().to_owned();
    if below.is_empty() {
        text.trim().to_owned()
    } else {
        below
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn every_pattern_compiles() {
        assert_eq!(
            [&ENTITIES, &ATTRIBUTES, &WORDS_OF, &HEADS_OF, &LISTED].map(|p| p.len()),
            [1, 1, WORDS.len(), HEADS.len(), 2]
        );
    }

    #[test]
    fn answers_the_shared_cases() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../fixtures/mail-text/cases.json")).unwrap();
        let of = |kind: &str| cases[kind].as_array().unwrap().clone();
        for case in of("html") {
            let safe = case["safe"].as_str().unwrap();
            assert_eq!(safe_html(case["html"].as_str().unwrap()), safe, "{case}");
            assert_eq!(safe_html(safe), safe, "again: {case}");
        }
        for case in of("reply") {
            let reply = reply_of(case["text"].as_str().unwrap());
            assert_eq!(reply, case["reply"].as_str().unwrap(), "{case}");
        }
        for case in of("text") {
            let text = text_of_html(case["html"].as_str().unwrap());
            assert_eq!(text, case["text"].as_str().unwrap(), "{case}");
        }
    }

    #[test]
    fn reads_what_is_made_to_be_slow() {
        let start = std::time::Instant::now();
        for piece in [
            "<a ",
            "<!--",
            "<a title=\"",
            "<script>",
            "<b>",
            "&",
            "</b",
            "a=",
            "<p a",
            "é<",
        ] {
            let long = piece.repeat(300_000 / piece.len());
            safe_html(&long);
            safe_html(&format!("<p {long}>"));
        }
        reply_of(&format!("On {}", "a ".repeat(100_000)));
        reply_of(&"Le \n".repeat(60_000));
        assert!(start.elapsed().as_secs() < 30, "{:?}", start.elapsed());
    }
}
