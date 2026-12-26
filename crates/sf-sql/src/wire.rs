//! Bytes in and out: what both protocols share under their messages.

use std::io::{ErrorKind as IoKind, Read, Write};

use sf_core::host::{ErrorKind, HostError, limits};

/// A connection to a database, which can turn to TLS once both sides agreed to.
pub trait Channel: Read + Write + Send {
    /// Speaks TLS from here on.
    ///
    /// # Errors
    /// When the server proves nothing the caller trusts.
    fn start_tls(&mut self) -> std::io::Result<()>;

    /// Whether what is written now is encrypted.
    fn encrypted(&self) -> bool;
}

pub(crate) fn unavailable(why: &str) -> HostError {
    HostError::new(ErrorKind::Unavailable, why)
}

/// The server said something its protocol does not have at this point.
pub(crate) fn unexpected() -> HostError {
    unavailable("The database gave an answer that is not in its protocol.")
}

pub(crate) fn too_large() -> HostError {
    HostError::new(
        ErrorKind::TooLarge,
        format!(
            "The answer is larger than {} rows or {} bytes: ask for less, with a `limit`.",
            limits::CONNECTOR_ROWS,
            limits::HTTP_BODY_BYTES
        ),
    )
}

pub(crate) fn lost(error: &std::io::Error) -> HostError {
    match error.kind() {
        IoKind::TimedOut | IoKind::WouldBlock => {
            HostError::new(ErrorKind::Timeout, "The database did not answer in time.")
        }
        IoKind::InvalidData => unavailable("The certificate of the database is not trusted."),
        _ => unavailable("The connection to the database was lost."),
    }
}

/// The two ways of a connection, and what was read ahead.
pub(crate) struct Wire<C> {
    pub(crate) channel: C,
    ahead: Vec<u8>,
    at: usize,
    /// Bytes read since the statement began.
    pub(crate) received: usize,
}

impl<C: Channel> Wire<C> {
    pub(crate) const fn new(channel: C) -> Self {
        Self {
            channel,
            ahead: Vec::new(),
            at: 0,
            received: 0,
        }
    }

    pub(crate) fn send(&mut self, bytes: &[u8]) -> Result<(), HostError> {
        self.channel
            .write_all(bytes)
            .and_then(|()| self.channel.flush())
            .map_err(|e| lost(&e))
    }

    /// The next `size` bytes. Past the limit of an answer, none.
    pub(crate) fn take(&mut self, size: usize) -> Result<Vec<u8>, HostError> {
        self.received = self.received.saturating_add(size);
        if self.received > limits::HTTP_BODY_BYTES {
            return Err(too_large());
        }
        while self.ahead.len() - self.at < size {
            self.ahead.drain(..self.at);
            self.at = 0;
            let mut chunk = [0_u8; 16_384];
            let read = match self.channel.read(&mut chunk) {
                Ok(0) => return Err(unavailable("The connection to the database was lost.")),
                Ok(read) => read,
                Err(e) if e.kind() == IoKind::Interrupted => continue,
                Err(e) => return Err(lost(&e)),
            };
            self.ahead
                .extend_from_slice(chunk.get(..read).unwrap_or_default());
        }
        let end = self.at + size;
        let taken = self.ahead.get(self.at..end).unwrap_or_default().to_vec();
        self.at = end;
        Ok(taken)
    }

    /// Turns to TLS. What came before it in clear was read already, or somebody added it.
    pub(crate) fn start_tls(&mut self) -> Result<(), HostError> {
        if self.at != self.ahead.len() {
            return Err(unexpected());
        }
        self.channel.start_tls().map_err(|e| lost(&e))
    }
}

/// Reads a message, field by field.
pub(crate) struct Fields<'a>(pub(crate) &'a [u8]);

impl<'a> Fields<'a> {
    pub(crate) fn take(&mut self, size: usize) -> Result<&'a [u8], HostError> {
        let (taken, rest) = self.0.split_at_checked(size).ok_or_else(unexpected)?;
        self.0 = rest;
        Ok(taken)
    }

    pub(crate) fn array<const N: usize>(&mut self) -> Result<[u8; N], HostError> {
        self.take(N)?.try_into().map_err(|_| unexpected())
    }

    pub(crate) fn byte(&mut self) -> Result<u8, HostError> {
        self.array::<1>().map(|[b]| b)
    }

    /// The bytes before the next zero, which is passed.
    pub(crate) fn until_zero(&mut self) -> Result<&'a [u8], HostError> {
        let end = self.0.iter().position(|b| *b == 0).ok_or_else(unexpected)?;
        let taken = self.take(end)?;
        self.byte()?;
        Ok(taken)
    }

    pub(crate) fn text(&mut self) -> Result<String, HostError> {
        Ok(String::from_utf8_lossy(self.until_zero()?).into_owned())
    }
}
