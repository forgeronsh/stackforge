//! The channel to a database over TCP.

use std::io::{Error, ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, RootCertStore, StreamOwned};

/// Whose certificate a database may show.
#[derive(Clone)]
pub enum Trust {
    /// One of these authorities signed it, for the name that was called.
    Authorities(Arc<RootCertStore>),
    /// Anyone's: a database inside the network, which its operator opened. Most have a
    /// certificate they made themselves.
    Anyone,
}

/// rustls with ring, as every client of the workspace: see the reason in sf-identity.
#[expect(
    deprecated,
    reason = "ring has no post-quantum key exchange yet; aws-lc-rs is refused by the dependency review"
)]
fn crypto() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// A TCP connection, then TLS on it.
pub struct Net {
    stream: Stream,
    name: ServerName<'static>,
    trust: Trust,
}

enum Stream {
    Clear(TcpStream),
    Tls(Box<StreamOwned<ClientConnection, TcpStream>>),
    /// The TLS handshake failed.
    Closed,
}

impl Net {
    /// Connects to one of the `addresses` of `host`, already checked. No read and no write waits
    /// longer than `timeout`.
    ///
    /// # Errors
    /// When none answers.
    pub fn connect(
        host: &str,
        addresses: &[SocketAddr],
        trust: Trust,
        timeout: Duration,
    ) -> std::io::Result<Self> {
        let name = ServerName::try_from(host.to_owned()).map_err(Error::other)?;
        let mut last = Error::from(ErrorKind::NotFound);
        for address in addresses {
            match TcpStream::connect_timeout(address, timeout / 3) {
                Ok(stream) => {
                    stream.set_read_timeout(Some(timeout))?;
                    stream.set_write_timeout(Some(timeout))?;
                    stream.set_nodelay(true)?;
                    return Ok(Self {
                        stream: Stream::Clear(stream),
                        name,
                        trust,
                    });
                }
                Err(error) => last = error,
            }
        }
        Err(last)
    }
}

impl Net {
    /// Whether nothing came since the last answer: a server that ends a connection says so.
    pub fn is_quiet(&self) -> bool {
        let socket = match &self.stream {
            Stream::Clear(stream) => stream,
            Stream::Tls(stream) => &stream.sock,
            Stream::Closed => return false,
        };
        if socket.set_nonblocking(true).is_err() {
            return false;
        }
        let came = socket.peek(&mut [0]);
        socket.set_nonblocking(false).is_ok()
            && came.is_err_and(|e| e.kind() == ErrorKind::WouldBlock)
    }
}

impl crate::Channel for Net {
    fn start_tls(&mut self) -> std::io::Result<()> {
        let provider = crypto();
        let config = ClientConfig::builder_with_provider(Arc::clone(&provider))
            .with_safe_default_protocol_versions()
            .map_err(Error::other)?;
        let config = match &self.trust {
            Trust::Authorities(roots) => config.with_root_certificates(Arc::clone(roots)),
            Trust::Anyone => config
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(Anyone(provider))),
        }
        .with_no_client_auth();
        let session =
            ClientConnection::new(Arc::new(config), self.name.clone()).map_err(Error::other)?;
        let Stream::Clear(stream) = std::mem::replace(&mut self.stream, Stream::Closed) else {
            return Err(Error::from(ErrorKind::NotConnected));
        };
        let mut tls = StreamOwned::new(session, stream);
        while tls.conn.is_handshaking() {
            tls.conn.complete_io(&mut tls.sock)?;
        }
        self.stream = Stream::Tls(Box::new(tls));
        Ok(())
    }

    fn encrypted(&self) -> bool {
        matches!(self.stream, Stream::Tls(_))
    }
}

impl Read for Net {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        match &mut self.stream {
            Stream::Clear(stream) => stream.read(buffer),
            Stream::Tls(stream) => stream.read(buffer),
            Stream::Closed => Err(Error::from(ErrorKind::NotConnected)),
        }
    }
}

impl Write for Net {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        match &mut self.stream {
            Stream::Clear(stream) => stream.write(bytes),
            Stream::Tls(stream) => stream.write(bytes),
            Stream::Closed => Err(Error::from(ErrorKind::NotConnected)),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match &mut self.stream {
            Stream::Clear(stream) => stream.flush(),
            Stream::Tls(stream) => stream.flush(),
            Stream::Closed => Err(Error::from(ErrorKind::NotConnected)),
        }
    }
}

/// Encrypts without knowing for whom ([`Trust::Anyone`]).
#[derive(Debug)]
struct Anyone(Arc<CryptoProvider>);

impl ServerCertVerifier for Anyone {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
