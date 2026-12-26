//! The files of an app beyond one JSON call: the addresses `blob.url` and `blob.upload` hand
//! out, and what the front does for whoever holds one. The bytes go between the network and the
//! disk piece by piece, and the store is held only to note what arrived.

use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, ResourceKind, limits};

use crate::disk::{Incoming, IncomingPart, StoredFile};
use crate::files::{FileGrant, FileLimits, FileUrls};
use crate::store::{NewFile, disk_error};
use crate::uploads::Finish;
use crate::{Host, Resource, clock, lock};

fn media_of(content_type: &str) -> String {
    content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_lowercase()
}

impl Host {
    pub(crate) fn file_limits(&self, resource: &str) -> Option<&FileLimits> {
        self.setup
            .resources
            .iter()
            .find(|r| r.kind == ResourceKind::Blob && r.name == resource)
            .and_then(|r| r.files.as_ref())
    }

    /// Lets this host hand out addresses for its files (`blob.url`); the front that serves them
    /// checks them with [`Host::open_file_url`].
    pub fn serve_file_urls(&mut self, urls: FileUrls) {
        self.file_urls = Some(urls);
    }

    /// What the address `token` allows, when this host signed it and it has not expired.
    #[must_use]
    pub fn open_file_url(&self, token: &str) -> Option<FileGrant> {
        let now = jiff::Timestamp::now().as_second();
        self.file_urls.as_ref()?.open(token, now)
    }

    /// The file an address downloads.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn read_file(&self, grant: &FileGrant) -> Result<Option<StoredFile>, HostError> {
        lock(&self.store).read(&grant.r, &grant.k)
    }

    /// The most bytes a PUT at this address may send, after a check of the declared type.
    ///
    /// # Errors
    /// `constraint_failed` when the address or the app takes another type.
    pub fn accept_file(
        &self,
        grant: &FileGrant,
        content_type: Option<&str>,
    ) -> Result<u64, HostError> {
        if let Some(wanted) = &grant.t
            && content_type.map(media_of) != Some(wanted.to_lowercase())
        {
            return Err(HostError::new(
                ErrorKind::ConstraintFailed,
                format!("This address takes {wanted} only."),
            ));
        }
        let Some(files) = self.file_limits(&grant.r) else {
            return Ok(limits::BLOB_FILE_BYTES);
        };
        files.check(0, content_type)?;
        Ok(files.max_bytes.min(limits::BLOB_FILE_BYTES))
    }

    /// A new file to receive an upload in, gone if [`Host::keep_file`] never comes.
    ///
    /// # Errors
    /// When the disk refuses it.
    pub fn receive_file(&self) -> Result<Incoming, HostError> {
        lock(&self.store)
            .disk()
            .create()
            .map_err(|e| disk_error(&e))
    }

    /// Keeps what a PUT at this address sent.
    ///
    /// # Errors
    /// `too_large` or `constraint_failed` when the app refuses the file.
    pub fn keep_file(
        &self,
        grant: &FileGrant,
        content_type: Option<&str>,
        incoming: Incoming,
    ) -> OpResult {
        if let Some(files) = self.file_limits(&grant.r) {
            files.check(incoming.size(), content_type)?;
        }
        // Long for a big file: not while holding the store.
        incoming.sync().map_err(|e| disk_error(&e))?;
        self.room_for_files(incoming.size())?;
        lock(&self.store).keep(
            incoming,
            &NewFile {
                resource: &grant.r,
                key: &grant.k,
                content_type,
                metadata: None,
                if_match: None,
                only_new: false,
            },
            &self.setup.clock.now(),
        )
    }

    /// Where the upload `id` stands; `None` when it is unknown, given up or expired.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn upload_status(&self, id: &str) -> Result<Option<Value>, HostError> {
        lock(&self.store).upload_state(id, None, &self.setup.clock.now())
    }

    /// Makes ready to receive a part of `size` bytes.
    ///
    /// # Errors
    /// `precondition_failed` when the upload is over or the part is being sent already,
    /// `malformed_call` when it is not a part of the upload, `too_large` past the app's limit.
    pub fn begin_part(&self, id: &str, part: u64, size: u64) -> Result<IncomingPart, HostError> {
        self.begin_part_of(id, None, part, size)
    }

    fn begin_part_of(
        &self,
        id: &str,
        resource: Option<&Resource>,
        part: u64,
        size: u64,
    ) -> Result<IncomingPart, HostError> {
        let store = lock(&self.store);
        let now = self.setup.clock.now();
        let files = match resource {
            Some(resource) => resource.files.as_ref(),
            // An address is of one upload, whose resource its grant names; the store knows it.
            None => store
                .upload_resource(id)?
                .and_then(|name| self.file_limits(&name)),
        };
        store.begin_part(
            id,
            resource.map(|r| r.name.as_str()),
            part,
            size,
            files,
            &now,
        )
    }

    /// Notes a part once its bytes are all there; returns its etag.
    ///
    /// # Errors
    /// `malformed_call` when bytes are missing, `precondition_failed` when the upload ended
    /// meanwhile.
    pub fn end_part(&self, incoming: &IncomingPart) -> Result<String, HostError> {
        let etag = incoming
            .seal()
            .map_err(|e| disk_error(&e))?
            .ok_or_else(|| {
                HostError::new(
                    ErrorKind::MalformedCall,
                    "The part is shorter than announced.",
                )
            })?;
        lock(&self.store).end_part(incoming, &etag, &self.setup.clock.now())?;
        Ok(etag)
    }

    /// Makes the file of its parts. Safe to repeat.
    ///
    /// # Errors
    /// `precondition_failed` while a part is missing, or when the upload is over.
    pub fn complete_upload(&self, id: &str) -> OpResult {
        self.complete_upload_of(id, None)
    }

    fn complete_upload_of(&self, id: &str, resource: Option<&str>) -> OpResult {
        let now = self.setup.clock.now();
        let ready = match lock(&self.store).prepare_finish(id, resource, &now)? {
            Finish::Done(object) => return Ok(object),
            Finish::Ready(ready) => ready,
        };
        self.room_for_files(ready.size())?;
        ready.sync().map_err(|e| disk_error(&e))?;
        lock(&self.store).finish(&ready, &now)
    }

    /// Gives an upload up; whether there was one.
    ///
    /// # Errors
    /// When the store cannot be written.
    pub fn abort_upload(&self, id: &str) -> Result<bool, HostError> {
        lock(&self.store).abort_upload(id, None, &self.setup.clock.now())
    }

    /// The ops `blob.upload*`.
    pub(crate) fn blob_upload(&self, op: &str, resource: &Resource, args: &Value) -> OpResult {
        let id = args.get("id").and_then(Value::as_str).unwrap_or_default();
        let name = resource.name.as_str();
        let now = self.setup.clock.now();
        match op {
            "blob.upload" => {
                self.room_for_files(args.get("size").and_then(Value::as_u64).unwrap_or(1))?;
                let state =
                    lock(&self.store).open_upload(name, args, resource.files.as_ref(), &now)?;
                Ok(json!({ "upload": self.addressed(name, state)? }))
            }
            "blob.upload_status" => {
                let state = lock(&self.store).upload_state(id, Some(name), &now)?;
                let upload = state.map(|s| self.addressed(name, s)).transpose()?;
                Ok(json!({ "upload": upload }))
            }
            "blob.upload_part" => {
                let body = base64::Engine::decode(
                    &base64::engine::general_purpose::STANDARD,
                    args.get("body").and_then(Value::as_str).unwrap_or_default(),
                )
                .map_err(|_| {
                    HostError::new(
                        ErrorKind::MalformedCall,
                        "Invalid call to blob.upload_part at args.body.",
                    )
                })?;
                if body.len() > limits::BLOB_JSON_BYTES {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        format!(
                            "A part sent through the host holds at most {} bytes.",
                            limits::BLOB_JSON_BYTES
                        ),
                    ));
                }
                let part = args.get("part").and_then(Value::as_u64).unwrap_or(0);
                let mut incoming =
                    self.begin_part_of(id, Some(resource), part, body.len() as u64)?;
                incoming.write(&body).map_err(|e| disk_error(&e))?;
                Ok(json!({ "etag": self.end_part(&incoming)? }))
            }
            "blob.upload_complete" => {
                Ok(json!({ "object": self.complete_upload_of(id, Some(name))? }))
            }
            _ => {
                let aborted = lock(&self.store).abort_upload(id, Some(name), &now)?;
                Ok(json!({ "aborted": aborted }))
            }
        }
    }

    /// An upload with the address a browser sends its parts to, while there is something to send.
    fn addressed(&self, resource: &str, mut state: Value) -> OpResult {
        let field = |name: &str| state.get(name).and_then(Value::as_str).unwrap_or_default();
        let open = state.get("complete") == Some(&Value::Bool(false))
            && state.get("size").is_some_and(Value::is_u64);
        let url = match &self.file_urls {
            Some(urls) if open => {
                let expires = field("expires_at")
                    .parse::<jiff::Timestamp>()
                    .map_err(|_| unreadable_clock())?;
                Some(sign(
                    urls,
                    &FileGrant {
                        r: resource.to_owned(),
                        k: field("key").to_owned(),
                        m: "UPLOAD".into(),
                        exp: expires.as_second(),
                        t: None,
                        n: None,
                        u: Some(field("id").to_owned()),
                    },
                )?)
            }
            _ => None,
        };
        if let Some(map) = state.as_object_mut() {
            map.insert("url".into(), json!(url));
        }
        Ok(state)
    }

    /// `blob.url`: an address to GET a file that exists or to PUT one the app accepts.
    pub(crate) fn blob_url(&self, resource: &Resource, args: &Value) -> OpResult {
        let Some(urls) = &self.file_urls else {
            return Err(HostError::new(
                ErrorKind::Unavailable,
                "This host hands out no file addresses.",
            ));
        };
        let text = |name: &str| args.get(name).and_then(Value::as_str);
        let key = text("key").unwrap_or_default();
        let method = text("method").unwrap_or("GET");
        let content_type = text("content_type");
        if method == "PUT" {
            if resource.read_only {
                return Err(HostError::new(
                    ErrorKind::PermissionDenied,
                    "The data domain is granted for reading only.",
                ));
            }
            if let (Some(limits), Some(_)) = (&resource.files, content_type) {
                limits.check(0, content_type)?;
            }
            // Its size is known once it is sent: a full app gets no address.
            self.room_for_files(1)?;
        } else if lock(&self.store).describe(&resource.name, key)?.is_none() {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` does not exist."),
            ));
        }
        let seconds = args
            .get("expires_seconds")
            .and_then(Value::as_i64)
            .unwrap_or(300);
        let now = self.setup.clock.now();
        let start = now
            .parse::<jiff::Timestamp>()
            .map_err(|_| unreadable_clock())?;
        let expires = start
            .checked_add(jiff::SignedDuration::from_secs(seconds))
            .map_err(|_| HostError::new(ErrorKind::Internal, "The expiry is out of range."))?;
        let url = sign(
            urls,
            &FileGrant {
                r: resource.name.clone(),
                k: key.to_owned(),
                m: method.to_owned(),
                exp: expires.as_second(),
                t: content_type.map(str::to_owned),
                n: text("filename")
                    .filter(|_| method == "GET")
                    .map(str::to_owned),
                u: None,
            },
        )?;
        Ok(json!({
            "url": url,
            "method": method,
            "expires_at": clock::format_timestamp(expires),
        }))
    }
}

fn unreadable_clock() -> HostError {
    HostError::new(ErrorKind::Internal, "The host clock cannot be read.")
}

fn sign(urls: &FileUrls, grant: &FileGrant) -> Result<String, HostError> {
    urls.sign(grant)
        .ok_or_else(|| HostError::new(ErrorKind::Internal, "The address cannot be signed."))
}
