//! The file of a backup: entries, gzip, then AES-256-GCM in chunks.
//!
//! ```text
//! "SFBACKUP1\n" · salt (32 bytes) · chunks
//! chunk  = length and last bit (u32, big endian) · ciphertext · tag (16 bytes)
//! nonce  = the chunk's number (11 bytes, big endian) · 1 for the last chunk, else 0
//! key    = HKDF-SHA256(salt, recovery key, "stackforge-backup/1")
//! stream = gzip of entries
//! entry  = length of its head (u32, big endian) · head (JSON) · the file's bytes
//! ```
//!
//! The chunks' numbers and the last bit make a cut, reordered or lengthened file fail to open.

use std::io::{Error, ErrorKind, Read, Result, Write};

use base64::Engine as _;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use serde::{Deserialize, Serialize};

const MAGIC: &[u8] = b"SFBACKUP1\n";
const INFO: &[u8] = b"stackforge-backup/1";
const CHUNK: usize = 1024 * 1024;
const TAG: usize = 16;
const SALT: usize = 32;
const LAST: u32 = 1 << 31;
/// The largest head of an entry.
const HEAD: u32 = 1024 * 1024;

/// The key that opens a server's backups. Kept by the people of the Organization: without it a
/// backup is noise.
#[derive(Clone)]
pub struct RecoveryKey([u8; 32]);

impl std::fmt::Debug for RecoveryKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RecoveryKey(..)")
    }
}

const PREFIX: &str = "sfrk_";

impl RecoveryKey {
    /// Draws one.
    ///
    /// # Errors
    /// When the system gives no random bytes.
    pub fn draw() -> std::result::Result<Self, getrandom::Error> {
        let mut key = [0; 32];
        getrandom::fill(&mut key)?;
        Ok(Self(key))
    }

    /// The text people keep.
    #[must_use]
    pub fn text(&self) -> String {
        let body = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(self.0);
        format!("{PREFIX}{body}")
    }

    /// Reads that text back.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let body = text.trim().strip_prefix(PREFIX)?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(body)
            .ok()?;
        Some(Self(bytes.try_into().ok()?))
    }

    fn cipher(&self, salt: &[u8]) -> Result<LessSafeKey> {
        let bad = |_| Error::other("cannot derive the backup's key");
        let mut key = [0; 32];
        ring::hkdf::Salt::new(ring::hkdf::HKDF_SHA256, salt)
            .extract(&self.0)
            .expand(&[INFO], &AES_256_GCM)
            .map_err(bad)?
            .fill(&mut key)
            .map_err(bad)?;
        UnboundKey::new(&AES_256_GCM, &key)
            .map(LessSafeKey::new)
            .map_err(bad)
    }
}

fn nonce(number: u64, last: bool) -> Nonce {
    let [a, b, c, d, e, f, g, h] = number.to_be_bytes();
    let nonce: [u8; NONCE_LEN] = [0, 0, 0, a, b, c, d, e, f, g, h, u8::from(last)];
    Nonce::assume_unique_for_key(nonce)
}

/// Encrypts what is written to it.
struct Sealer<W: Write> {
    out: W,
    key: LessSafeKey,
    number: u64,
    pending: Vec<u8>,
}

impl<W: Write> Sealer<W> {
    fn new(mut out: W, key: &RecoveryKey) -> Result<Self> {
        let mut salt = [0; SALT];
        getrandom::fill(&mut salt).map_err(Error::other)?;
        out.write_all(MAGIC)?;
        out.write_all(&salt)?;
        Ok(Self {
            out,
            key: key.cipher(&salt)?,
            number: 0,
            pending: Vec::with_capacity(CHUNK + TAG),
        })
    }

    fn chunk(&mut self, last: bool) -> Result<()> {
        self.key
            .seal_in_place_append_tag(nonce(self.number, last), Aad::empty(), &mut self.pending)
            .map_err(|_| Error::other("cannot encrypt the backup"))?;
        let length = u32::try_from(self.pending.len()).map_err(Error::other)?;
        self.out
            .write_all(&(length | if last { LAST } else { 0 }).to_be_bytes())?;
        self.out.write_all(&self.pending)?;
        self.pending.clear();
        self.number = self.number.saturating_add(1);
        Ok(())
    }

    fn finish(mut self) -> Result<W> {
        self.chunk(true)?;
        Ok(self.out)
    }
}

impl<W: Write> Write for Sealer<W> {
    fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        // Closed only when more comes: the last chunk is known at the end.
        if self.pending.len() >= CHUNK {
            self.chunk(false)?;
        }
        let room = CHUNK.saturating_sub(self.pending.len()).min(bytes.len());
        let (now, _later) = bytes.split_at(room);
        self.pending.extend_from_slice(now);
        Ok(room)
    }

    fn flush(&mut self) -> Result<()> {
        Ok(())
    }
}

fn damaged(why: &str) -> Error {
    Error::new(ErrorKind::InvalidData, why.to_owned())
}

/// Decrypts what is read from it: no byte comes out before its chunk is checked.
struct Opener<R: Read> {
    from: R,
    key: LessSafeKey,
    number: u64,
    clear: std::io::Cursor<Vec<u8>>,
    ended: bool,
}

impl<R: Read> Opener<R> {
    fn new(mut from: R, key: &RecoveryKey) -> Result<Self> {
        let mut magic = [0; MAGIC.len()];
        from.read_exact(&mut magic)
            .map_err(|_| damaged("not a Stackforge backup"))?;
        if magic != MAGIC {
            return Err(damaged("not a Stackforge backup"));
        }
        let mut salt = Vec::with_capacity(SALT);
        from.by_ref().take(SALT as u64).read_to_end(&mut salt)?;
        if salt.len() != SALT {
            return Err(damaged("the backup is cut"));
        }
        Ok(Self {
            from,
            key: key.cipher(&salt)?,
            number: 0,
            clear: std::io::Cursor::default(),
            ended: false,
        })
    }

    fn chunk(&mut self) -> Result<()> {
        let mut head = [0; 4];
        self.from
            .read_exact(&mut head)
            .map_err(|_| damaged("the backup is cut"))?;
        let head = u32::from_be_bytes(head);
        let last = head & LAST != 0;
        let length = usize::try_from(head & !LAST).map_err(Error::other)?;
        if !(TAG..=CHUNK + TAG).contains(&length) {
            return Err(damaged("the backup is damaged"));
        }
        let mut bytes = vec![0; length];
        self.from
            .read_exact(&mut bytes)
            .map_err(|_| damaged("the backup is cut"))?;
        let clear = self
            .key
            .open_in_place(nonce(self.number, last), Aad::empty(), &mut bytes)
            .map_err(|_| {
                damaged(if self.number == 0 {
                    "this recovery key does not open this backup, or it is damaged"
                } else {
                    "the backup is damaged"
                })
            })?
            .len();
        bytes.truncate(clear);
        self.clear = std::io::Cursor::new(bytes);
        self.number = self.number.saturating_add(1);
        self.ended = last;
        if last && self.from.read(&mut [0])? != 0 {
            return Err(damaged("the backup has something after its end"));
        }
        Ok(())
    }
}

impl<R: Read> Read for Opener<R> {
    fn read(&mut self, into: &mut [u8]) -> Result<usize> {
        loop {
            let read = self.clear.read(into)?;
            if read > 0 || self.ended || into.is_empty() {
                return Ok(read);
            }
            self.chunk()?;
        }
    }
}

/// What an entry of the archive is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Entry {
    /// First: whose backup it is.
    About(About),
    /// A file outside the state folder, that the server's configuration names.
    Outside { path: String, size: u64 },
    /// A file of the state folder, by its path in it.
    File { path: String, size: u64 },
    /// A link of the state folder to another place in it.
    Link { path: String, to: String },
    /// Last: nothing is missing.
    End { entries: u64 },
}

impl Entry {
    fn size(&self) -> u64 {
        match self {
            Self::Outside { size, .. } | Self::File { size, .. } => *size,
            Self::About(_) | Self::Link { .. } | Self::End { .. } => 0,
        }
    }
}

/// Whose backup it is, and of when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct About {
    /// The server's id (C9, `inst_…`).
    pub instance: String,
    pub organization: String,
    /// The version of Stackforge that made it.
    pub version: String,
    /// When its data was cut, in Unix seconds.
    pub created: i64,
    /// The state folder it was made from.
    pub state: String,
}

pub(crate) struct Writer<W: Write> {
    out: flate2::write::GzEncoder<Sealer<W>>,
    entries: u64,
}

impl<W: Write> Writer<W> {
    pub(crate) fn new(out: W, key: &RecoveryKey) -> Result<Self> {
        Ok(Self {
            out: flate2::write::GzEncoder::new(Sealer::new(out, key)?, flate2::Compression::fast()),
            entries: 0,
        })
    }

    /// Writes an entry, whose bytes `from` gives: exactly the size it says.
    pub(crate) fn add(&mut self, entry: &Entry, from: &mut dyn Read) -> Result<()> {
        let head = serde_json::to_vec(entry)?;
        let length = u32::try_from(head.len()).map_err(Error::other)?;
        self.out.write_all(&length.to_be_bytes())?;
        self.out.write_all(&head)?;
        let copied = std::io::copy(&mut from.take(entry.size()), &mut self.out)?;
        if copied != entry.size() {
            return Err(Error::other(format!("{entry:?} changed while it was read")));
        }
        self.entries = self.entries.saturating_add(1);
        Ok(())
    }

    pub(crate) fn finish(mut self) -> Result<W> {
        let end = Entry::End {
            entries: self.entries,
        };
        self.add(&end, &mut std::io::empty())?;
        self.out.finish()?.finish()
    }
}

/// Reads a whole archive: `each` gets every entry with its bytes. An error, from the archive or
/// from `each`, stops it. Only once this returned is the archive known to be whole.
pub(crate) fn read<R: Read>(
    from: R,
    key: &RecoveryKey,
    mut each: impl FnMut(&Entry, &mut dyn Read) -> Result<()>,
) -> Result<About> {
    let mut clear = flate2::read::GzDecoder::new(Opener::new(from, key)?);
    let mut about = None;
    let mut entries = 0_u64;
    loop {
        let mut length = [0; 4];
        clear.read_exact(&mut length)?;
        let length = u32::from_be_bytes(length);
        if length > HEAD {
            return Err(damaged("the backup is damaged"));
        }
        let mut head = vec![0; usize::try_from(length).map_err(Error::other)?];
        clear.read_exact(&mut head)?;
        let entry: Entry = serde_json::from_slice(&head)?;
        match (&entry, &about) {
            (Entry::About(first), None) => about = Some(first.clone()),
            (Entry::About(_), Some(_)) | (_, None) => {
                return Err(damaged("the backup is damaged"));
            }
            (Entry::End { entries: told }, Some(_)) => {
                if *told != entries {
                    return Err(damaged("the backup misses entries"));
                }
                break;
            }
            _ => {}
        }
        entries = entries.saturating_add(1);
        let mut bytes = (&mut clear).take(entry.size());
        each(&entry, &mut bytes)?;
        // What `each` did not want is still read, so still checked.
        let _skipped = std::io::copy(&mut bytes, &mut std::io::sink())?;
        if bytes.limit() != 0 {
            return Err(damaged("the backup is cut"));
        }
    }
    if std::io::copy(&mut clear, &mut std::io::sink())? != 0 {
        return Err(damaged("the backup has something after its end"));
    }
    let _checked = std::io::copy(&mut clear.into_inner(), &mut std::io::sink())?;
    about.ok_or_else(|| damaged("the backup is damaged"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn about() -> Entry {
        Entry::About(About {
            instance: "inst_01JF0000000000000000000000".into(),
            organization: "acme".into(),
            version: "0.0.0".into(),
            created: 1,
            state: "/var/lib/stackforge".into(),
        })
    }

    /// Bytes that gzip cannot shrink, over several chunks.
    fn noise(len: usize) -> Vec<u8> {
        let mut bytes = vec![0; len];
        getrandom::fill(&mut bytes).unwrap();
        bytes
    }

    fn archive(key: &RecoveryKey, body: &[u8]) -> Vec<u8> {
        let mut writer = Writer::new(Vec::new(), key).unwrap();
        writer.add(&about(), &mut std::io::empty()).unwrap();
        let file = Entry::File {
            path: "a".into(),
            size: body.len() as u64,
        };
        writer.add(&file, &mut &*body).unwrap();
        writer.finish().unwrap()
    }

    fn open(bytes: &[u8], key: &RecoveryKey) -> Result<Vec<u8>> {
        let mut found = Vec::new();
        read(bytes, key, |entry, from| {
            if matches!(entry, Entry::File { .. }) {
                from.read_to_end(&mut found)?;
            }
            Ok(())
        })?;
        Ok(found)
    }

    #[test]
    fn what_is_written_is_read_back() {
        let key = RecoveryKey::draw().unwrap();
        for len in [0, 1, CHUNK - 1, CHUNK, 3 * CHUNK + 7] {
            let body = noise(len);
            assert_eq!(open(&archive(&key, &body), &key).unwrap(), body, "{len}");
        }
    }

    #[test]
    fn another_key_or_a_changed_file_does_not_open() {
        let key = RecoveryKey::draw().unwrap();
        let good = archive(&key, &noise(2 * CHUNK + 5));
        let other = RecoveryKey::draw().unwrap();
        let error = open(&good, &other).unwrap_err().to_string();
        assert!(error.contains("recovery key"), "{error}");

        let start = MAGIC.len() + 32;
        let chunk = 4 + CHUNK + TAG;
        // A changed byte, a cut anywhere, a chunk taken out, two exchanged, something after.
        let mut changed = good.clone();
        changed[start + chunk + 100] ^= 1;
        assert!(open(&changed, &key).is_err());
        for cut in [start, start + chunk, start + 2 * chunk, good.len() - 1] {
            assert!(open(&good[..cut], &key).is_err(), "{cut}");
        }
        let without = [&good[..start], &good[start + chunk..]].concat();
        assert!(open(&without, &key).is_err());
        let (a, b) = (start + chunk, start + 2 * chunk);
        let swapped = [&good[..start], &good[a..b], &good[start..a], &good[b..]].concat();
        assert!(open(&swapped, &key).is_err());
        assert!(open(&[&good[..], b"x"].concat(), &key).is_err());
        // The last bit moved to an earlier chunk.
        let mut early = good[..a].to_vec();
        early[start] |= 0x80;
        assert!(open(&early, &key).is_err());
    }

    #[test]
    fn a_recovery_key_is_kept_as_text() {
        let key = RecoveryKey::draw().unwrap();
        let back = RecoveryKey::parse(&format!("{}\n", key.text())).unwrap();
        assert_eq!(back.0, key.0);
        assert!(RecoveryKey::parse("sfrk_short").is_none());
        assert!(!format!("{key:?}").contains(&key.text()));
    }
}
