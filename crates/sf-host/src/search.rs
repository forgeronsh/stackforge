//! Full-text search of a table (`database.search`): an FTS5 index the host builds and keeps, and
//! what a person means when they type badly. `SQLite` finds words; it does not find a word with
//! a typing mistake, nor one from its middle. The index knows every word of the table, so the
//! words asked for are compared with that list, and the ones close enough are searched too,
//! nearest first: the word and its plural, what begins with it, what contains it, one mistake,
//! two.
//!
//! `packages/host-core/src/search.ts` is the same in TypeScript; the conformance suite holds both
//! to the same answers.

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::types::Value as Sql;
use rusqlite::{Connection, OptionalExtension as _, Result};
use unicode_normalization::UnicodeNormalization as _;
use unicode_normalization::char::is_combining_mark;

pub(crate) struct Search<'a> {
    pub table: &'a str,
    /// The fields searched, and what a word found in each weighs.
    pub fields: Vec<(&'a str, f64)>,
    pub text: &'a str,
    pub typos: bool,
    /// A condition on the columns of the table, and its values.
    pub filter: Option<(&'a str, Vec<Sql>)>,
    pub limit: usize,
}

pub(crate) struct Hit {
    pub id: Sql,
    /// Found only by allowing typing mistakes.
    pub approximate: bool,
}

#[derive(Default)]
pub(crate) struct Found {
    pub hits: Vec<Hit>,
    /// The words searched, the nearest first; `*` ends one that is a beginning.
    pub words: Vec<String>,
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Where the indexes are listed: one row per index, with the fields it was built for.
const INDEXES: &str = "_sf_search";

/// `$` is in no name of a table: the parts of an index never take another's name.
fn index_of(table: &str) -> String {
    format!("{INDEXES}_{table}$")
}

/// `SQLite` takes the accents off, but leaves `œ` and `æ` as they are.
fn indexed(column: &str) -> String {
    [("œ", "oe"), ("Œ", "oe"), ("æ", "ae"), ("Æ", "ae")]
        .iter()
        .fold(column.to_owned(), |inner, (from, to)| {
            format!("replace({inner}, '{from}', '{to}')")
        })
}

fn listed(conn: &Connection) -> Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [INDEXES],
        |row| row.get(0),
    )
}

fn drop_index(conn: &Connection, index: &str) -> Result<()> {
    let part = |name: &str| quote(&format!("{index}{name}"));
    conn.execute_batch(&format!(
        "DROP TRIGGER IF EXISTS {}; DROP TRIGGER IF EXISTS {}; DROP TRIGGER IF EXISTS {};
         DROP TABLE IF EXISTS {}; DROP TABLE IF EXISTS {};",
        part("i"),
        part("d"),
        part("u"),
        part("words"),
        part(""),
    ))
}

/// Drops every index: before a migration, which may change or remove what they are on. The next
/// search builds its own again.
pub(crate) fn drop_all(conn: &Connection) -> Result<()> {
    if !listed(conn)? {
        return Ok(());
    }
    let names = conn
        .prepare(&format!("SELECT name FROM {INDEXES}"))?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>>>()?;
    for index in names {
        drop_index(conn, &index)?;
    }
    conn.execute_batch(&format!("DROP TABLE {INDEXES}"))
}

/// Writes the indexes again without the words of rows deleted: `SQLite` leaves them in the file
/// until it merges the pages they are in.
pub(crate) fn settle(conn: &Connection) -> Result<()> {
    if !listed(conn)? {
        return Ok(());
    }
    let names = conn
        .prepare(&format!("SELECT name FROM {INDEXES}"))?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>>>()?;
    for index in names {
        let index = quote(&index);
        conn.execute_batch(&format!(
            "INSERT INTO {index} ({index}) VALUES ('optimize')"
        ))?;
    }
    Ok(())
}

/// Whether the index of a table is there, for these fields.
pub(crate) fn is_built(conn: &Connection, table: &str, fields: &str) -> Result<bool> {
    if !listed(conn)? {
        return Ok(false);
    }
    let built: Option<String> = conn
        .query_row(
            &format!("SELECT fields FROM {INDEXES} WHERE name = ?1"),
            [index_of(table)],
            |row| row.get(0),
        )
        .optional()?;
    Ok(built.as_deref() == Some(fields))
}

/// Builds the index of a table; `built_for` is what [`is_built`] compares.
pub(crate) fn build(
    conn: &Connection,
    table: &str,
    fields: &[(&str, f64)],
    built_for: &str,
) -> Result<()> {
    let index = index_of(table);
    drop_index(conn, &index)?;
    let on = quote(table);
    let list = |of: &dyn Fn(usize, &str) -> String, separator: &str| {
        fields
            .iter()
            .enumerate()
            .map(|(i, (field, _))| of(i, field))
            .collect::<Vec<_>>()
            .join(separator)
    };
    let names = list(&|i, _| format!("c{i}"), ", ");
    let values = |row: &str| list(&|_, f| indexed(&format!("{row}{}", quote(f))), ", ");
    let part = |name: &str| quote(&format!("{index}{name}"));
    let fts = part("");
    // The index keeps the words, not the text (`content=''`): a row leaves it by its number
    // alone, whatever it held. Deleting first also takes out a row that a REPLACE removed unseen.
    let remove = |row: &str| format!("DELETE FROM {fts} WHERE rowid = {row}.rowid;");
    let add = format!(
        "INSERT INTO {fts} (rowid, {names}) VALUES (NEW.rowid, {});",
        values("NEW.")
    );
    let differs = list(&|_, f| format!("OLD.{0} IS NOT NEW.{0}", quote(f)), " OR ");
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {INDEXES} (name TEXT PRIMARY KEY, fields TEXT NOT NULL);
         CREATE VIRTUAL TABLE {fts} USING fts5({names}, content='', contentless_delete=1,
           tokenize='unicode61 remove_diacritics 2');
         INSERT INTO {fts} (rowid, {names}) SELECT rowid, {all} FROM {on};
         CREATE VIRTUAL TABLE {words} USING fts5vocab('{index}', 'row');
         CREATE TRIGGER {i} AFTER INSERT ON {on} BEGIN {remove_new}{add} END;
         CREATE TRIGGER {d} AFTER DELETE ON {on} BEGIN {remove_old} END;
         CREATE TRIGGER {u} AFTER UPDATE ON {on} WHEN OLD.rowid <> NEW.rowid OR {differs}
           BEGIN {remove_old}{remove_new}{add} END;",
        all = values(&format!("{on}.")),
        words = part("words"),
        i = part("i"),
        d = part("d"),
        u = part("u"),
        remove_new = remove("NEW"),
        remove_old = remove("OLD"),
    ))?;
    conn.execute(
        &format!("INSERT OR REPLACE INTO {INDEXES} (name, fields) VALUES (?1, ?2)"),
        [index.as_str(), built_for],
    )?;
    Ok(())
}

pub(crate) struct Word {
    text: String,
    length: usize,
    /// How many rows have it.
    rows: i64,
    singular: String,
    letters: u32,
}

/// Words listed at most: beyond, mistakes in the rarest ones are no longer found.
const MAX_WORDS: usize = 200_000;
/// Below this many words, the list is read again after any write; above, every few seconds.
const SMALL: usize = 10_000;
const FRESH: Duration = Duration::from_secs(5);

struct Kept {
    words: Arc<Vec<Word>>,
    at: Instant,
    changes: i64,
}

/// The words of each index, kept while the database is open. Reading them takes a tenth of a
/// second for 80,000 words, too long for each search: a busy large table lags by a few seconds,
/// for words written with a mistake only (the exact ones are found by the index itself).
#[derive(Default)]
pub(crate) struct Words(BTreeMap<String, Kept>);

impl Words {
    /// `changes` counts what was written so far; `None` inside writes about to be undone.
    fn of(
        &mut self,
        conn: &Connection,
        table: &str,
        changes: Option<i64>,
    ) -> Result<Arc<Vec<Word>>> {
        if let Some(kept) = self.0.get(table)
            && (Some(kept.changes) == changes
                || (kept.words.len() > SMALL && kept.at.elapsed() < FRESH))
        {
            return Ok(Arc::clone(&kept.words));
        }
        let words = conn
            .prepare(&format!(
                "SELECT term, doc FROM {} WHERE length(term) BETWEEN 2 AND 40 LIMIT {MAX_WORDS}",
                quote(&format!("{}words", index_of(table)))
            ))?
            .query_map([], |row| {
                let text: String = row.get(0)?;
                Ok(Word {
                    length: text.chars().count(),
                    rows: row.get(1)?,
                    singular: singular(&text),
                    letters: letters(&text),
                    text,
                })
            })?
            .collect::<Result<Vec<_>>>()?;
        let words = Arc::new(words);
        if let Some(changes) = changes {
            self.0.insert(
                table.to_owned(),
                Kept {
                    words: Arc::clone(&words),
                    at: Instant::now(),
                    changes,
                },
            );
        }
        Ok(words)
    }
}

/// Without accents or capitals, as the index keeps a word.
fn fold(value: &str) -> String {
    value
        .to_lowercase()
        .replace('œ', "oe")
        .replace('æ', "ae")
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect()
}

/// A French or English plural without its mark: `chevaux` and `cheval`, `notes` and `note`.
fn singular(word: &str) -> String {
    if word.chars().count() < 4 {
        return word.to_owned();
    }
    if word.ends_with("eaux") {
        return word.strip_suffix('x').unwrap_or(word).to_owned();
    }
    if let Some(stem) = word.strip_suffix("aux") {
        return format!("{stem}al");
    }
    word.strip_suffix(['s', 'x']).unwrap_or(word).to_owned()
}

/// The letters a to z a word has, one bit each: two words far apart are told so at once.
fn letters(word: &str) -> u32 {
    word.bytes()
        .filter(u8::is_ascii_lowercase)
        .fold(0, |bits, letter| bits | 1 << (letter - b'a'))
}

/// How many mistakes lie between two words: a letter more, less, or another, or two exchanged;
/// `None` beyond `max`. With `start`, between `a` and the nearest beginning of `b`.
fn mistakes(a: &[char], b: &[char], max: usize, start: bool) -> Option<usize> {
    if a.len() > b.len() + max || (!start && b.len() > a.len() + max) {
        return None;
    }
    let mut before: Vec<usize> = Vec::new();
    let mut last: Vec<usize> = (0..=b.len()).collect();
    let mut above: Option<char> = None;
    for (i, &x) in a.iter().enumerate() {
        let mut row = Vec::with_capacity(last.len());
        let mut left = i + 1;
        row.push(left);
        let mut least = left;
        // The letter of `b` before this one, and the cost two letters back in both words.
        let mut previous: Option<char> = None;
        let mut two_back: Option<usize> = None;
        for (j, (&y, pair)) in b.iter().zip(last.windows(2)).enumerate() {
            let &[corner, up] = pair else { continue };
            let mut cost = (up + 1).min(left + 1).min(corner + usize::from(x != y));
            if above == Some(y)
                && previous == Some(x)
                && let Some(two_back) = two_back
            {
                cost = cost.min(two_back + 1);
            }
            row.push(cost);
            least = least.min(cost);
            left = cost;
            previous = Some(y);
            two_back = before.get(j).copied();
        }
        if least > max {
            return None;
        }
        before = last;
        last = row;
        above = Some(x);
    }
    let cost = if start {
        last.iter().min()
    } else {
        last.last()
    };
    cost.copied().filter(|cost| *cost <= max)
}

/// The mistakes allowed in a word, by its length. None in a number or a reference.
fn allowed(word: &str, length: usize) -> usize {
    if length < 4 || word.contains(|c: char| c.is_ascii_digit()) {
        0
    } else if length < 8 {
        1
    } else {
        2
    }
}

/// Words of the table searched for one word asked for, at each step.
const NEAREST: usize = 30;

fn nearest(mut found: Vec<&Word>) -> Vec<String> {
    found.sort_by_key(|w| (Reverse(w.rows), w.text.as_str()));
    found
        .into_iter()
        .take(NEAREST)
        .map(|w| w.text.clone())
        .collect()
}

/// One word asked for, or words between quotes, which are searched as they are.
struct Asked {
    text: String,
    exact: bool,
    last: bool,
    /// The words one and two mistakes away, once looked for.
    close: Option<(Vec<String>, Vec<String>)>,
}

const MAX_ASKED: usize = 16;

fn asked(input: &str) -> Vec<Asked> {
    let term = |text: String, exact: bool| Asked {
        text,
        exact,
        last: false,
        close: None,
    };
    let mut terms = Vec::new();
    for (i, part) in input.split('"').enumerate() {
        let folded = fold(part);
        let words = folded
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty());
        if i % 2 == 1 {
            let words: Vec<&str> = words.collect();
            if !words.is_empty() {
                terms.push(term(words.join(" "), true));
            }
        } else {
            terms.extend(words.map(|word| term(word.to_owned(), false)));
        }
    }
    terms.truncate(MAX_ASKED);
    // The word being typed: its beginning is enough.
    if let Some(last) = terms.last_mut() {
        last.last = !last.exact;
    }
    terms
}

/// The steps of a search, from the words as written to two mistakes.
const STEPS: usize = 5;
const MISTAKES_FROM: usize = 3;

impl Asked {
    /// The words one and two mistakes away.
    fn mistaken(&self, words: &[Word]) -> (Vec<String>, Vec<String>) {
        let wanted: Vec<char> = self.text.chars().collect();
        let length = wanted.len();
        let max = allowed(&self.text, length);
        if max == 0 {
            return (Vec::new(), Vec::new());
        }
        let (mut one, mut two) = (Vec::new(), Vec::new());
        let bits = letters(&self.text);
        for w in words {
            if w.length + max < length || (!self.last && w.length > length + max) {
                continue;
            }
            let missing = (bits & !w.letters).count_ones() as usize;
            if missing > max {
                continue;
            }
            let whole =
                w.length <= length + max && (w.letters & !bits).count_ones() as usize <= max;
            let start = self.last && w.length > length && missing <= 1;
            if !whole && !start {
                continue;
            }
            let letters: Vec<char> = w.text.chars().collect();
            let mut count = None;
            if whole {
                count = mistakes(&wanted, &letters, max, false);
            }
            if count.is_none() && start {
                count = mistakes(&wanted, &letters, 1, true);
            }
            match count {
                Some(1) => one.push(w),
                Some(2) => two.push(w),
                _ => {}
            }
        }
        (nearest(one), nearest(two))
    }

    /// What to search for this word at each step, besides what the steps before gave.
    fn widened(
        &mut self,
        step: usize,
        typos: bool,
        words: &mut dyn FnMut() -> Result<Arc<Vec<Word>>>,
    ) -> Result<Vec<String>> {
        let word = self.text.as_str();
        if self.exact {
            return Ok(if step == 0 {
                vec![word.to_owned()]
            } else {
                vec![]
            });
        }
        let length = word.chars().count();
        Ok(match step {
            0 => {
                let mut exact = vec![word.to_owned()];
                if typos {
                    let base = singular(word);
                    let known = words()?;
                    exact.extend(nearest(
                        known
                            .iter()
                            .filter(|w| w.singular == base && w.text != word)
                            .collect(),
                    ));
                }
                exact
            }
            1 if length >= if self.last { 2 } else { 3 } => vec![format!("{word}*")],
            2 if typos && length >= 3 => {
                let known = words()?;
                nearest(
                    known
                        .iter()
                        .filter(|w| !w.text.starts_with(word) && w.text.contains(word))
                        .collect(),
                )
            }
            MISTAKES_FROM.. if typos => {
                if self.close.is_none() {
                    self.close = Some(self.mistaken(&words()?));
                }
                let (one, two) = self.close.clone().unwrap_or_default();
                if step == MISTAKES_FROM { one } else { two }
            }
            _ => vec![],
        })
    }
}

/// Words between quotes for FTS5; none has a quote or a `*` of its own.
fn phrase(word: &str) -> String {
    match word.strip_suffix('*') {
        Some(start) => format!("\"{start}\"*"),
        None => format!("\"{word}\""),
    }
}

/// The rows that answer a search, the best first. The index must be there ([`build`]).
pub(crate) fn search(
    conn: &Connection,
    wanted: &Search<'_>,
    words: &mut Words,
    changes: Option<i64>,
) -> Result<Found> {
    let mut found = Found::default();
    let mut terms = asked(wanted.text);
    if terms.is_empty() {
        return Ok(found);
    }
    let index = quote(&index_of(wanted.table));
    let on = quote(wanted.table);
    let weights: Vec<String> = wanted.fields.iter().map(|(_, w)| w.to_string()).collect();
    let (filter, values) = match &wanted.filter {
        Some((sql, values)) => (format!(" AND ({sql})"), values.as_slice()),
        None => (String::new(), [].as_slice()),
    };
    let sql = format!(
        "SELECT {on}.\"id\" FROM {index} JOIN {on} ON {on}.rowid = {index}.rowid
         WHERE {index} MATCH ?{filter}
         ORDER BY bm25({index}, {}), {index}.rowid LIMIT ",
        weights.join(", ")
    );
    let mut known = || words.of(conn, wanted.table, changes);
    let mut together: Vec<Vec<String>> = terms.iter().map(|_| Vec::new()).collect();
    for step in 0..STEPS {
        if found.hits.len() >= wanted.limit {
            break;
        }
        let mut more = false;
        for (term, all) in terms.iter_mut().zip(&mut together) {
            let added = term.widened(step, wanted.typos, &mut known)?;
            more |= !added.is_empty();
            found.words.extend(added.iter().cloned());
            all.extend(added);
        }
        if !more || together.iter().any(Vec::is_empty) {
            continue;
        }
        let groups: Vec<String> = together
            .iter()
            .map(|all| {
                let phrases: Vec<String> = all.iter().map(|w| phrase(w)).collect();
                format!("({})", phrases.join(" OR "))
            })
            .collect();
        let params = std::iter::once(Sql::Text(groups.join(" AND "))).chain(values.iter().cloned());
        let mut statement = conn.prepare(&format!("{sql}{}", wanted.limit + found.hits.len()))?;
        let ids = statement
            .query_map(rusqlite::params_from_iter(params), |row| {
                row.get::<_, Sql>(0)
            })?
            .collect::<Result<Vec<_>>>()?;
        for id in ids {
            if found.hits.len() >= wanted.limit {
                break;
            }
            if !found.hits.iter().any(|hit| hit.id == id) {
                found.hits.push(Hit {
                    id,
                    approximate: step >= MISTAKES_FROM,
                });
            }
        }
    }
    Ok(found)
}
