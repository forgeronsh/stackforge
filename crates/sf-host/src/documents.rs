//! `blob.pdf`: a document of the app, written as a PDF among its files.

use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use sf_pdf::{Ask, Files, Refusal};

use crate::store::{NewFile, disk_error};
use crate::{Host, Resource, lock};

const PDF: Option<&str> = Some("application/pdf");

impl Host {
    pub(crate) fn blob_pdf(&self, resource: &Resource, args: &Value) -> OpResult {
        let now = self.setup.clock.now();
        let mut ask: Ask = serde_json::from_value(args.clone())
            .map_err(|error| HostError::new(ErrorKind::MalformedCall, error.to_string()))?;
        ask.at = now
            .parse::<jiff::Timestamp>()
            .map_or(0, jiff::Timestamp::as_second);
        // What the app declared, before the work: a type it does not accept is never written.
        if let Some(files) = &resource.files {
            files.check(0, PDF)?;
        }

        let one = lock(&self.documents);
        let mut left = limits::DOCUMENT_FILES_BYTES;
        let files = Files {
            images: self.document_files(resource, args, "images", &mut left)?,
            fonts: self.document_files(resource, args, "fonts", &mut left)?,
        };
        // A document that trips the engine costs this call, not the server.
        let pdf = catch_unwind(AssertUnwindSafe(|| sf_pdf::write(&ask, files)))
            .unwrap_or_else(|_| {
                Err(Refusal::Wrong(
                    "The document cannot be laid out.".to_owned(),
                ))
            })
            .map_err(|refusal| match refusal {
                Refusal::Wrong(why) => HostError::new(ErrorKind::ConstraintFailed, why),
                Refusal::TooLarge(why) => HostError::new(ErrorKind::TooLarge, why),
            })?;
        drop(one);

        let size = pdf.len() as u64;
        if let Some(files) = &resource.files {
            files.check(size, PDF)?;
        }
        self.room_for_files(size)?;
        let mut incoming = self.receive_file()?;
        incoming.write(&pdf).map_err(|e| disk_error(&e))?;
        let kept = lock(&self.store).keep(
            incoming,
            &NewFile {
                resource: &resource.name,
                key: args.get("to").and_then(Value::as_str).unwrap_or_default(),
                content_type: PDF,
                metadata: args.get("metadata"),
                if_match: None,
                only_new: false,
            },
            &now,
        )?;
        Ok(json!({ "object": kept.get("object") }))
    }

    /// The files of the app that the document names; `left`, the bytes it may still read.
    fn document_files(
        &self,
        resource: &Resource,
        args: &Value,
        list: &str,
        left: &mut u64,
    ) -> Result<Vec<(String, Vec<u8>)>, HostError> {
        let keys = args.get(list).and_then(Value::as_array);
        let keys = keys.into_iter().flatten().filter_map(Value::as_str);
        keys.map(|key| {
            let mut file = lock(&self.store)
                .read(&resource.name, key)?
                .ok_or_else(|| {
                    HostError::new(
                        ErrorKind::PreconditionFailed,
                        format!("The blob `{key}` does not exist."),
                    )
                })?;
            let too_large = || {
                HostError::new(
                    ErrorKind::TooLarge,
                    format!(
                        "The images and the fonts of a document hold {} bytes at most.",
                        limits::DOCUMENT_FILES_BYTES
                    ),
                )
            };
            *left = left.checked_sub(file.size).ok_or_else(too_large)?;
            let length = usize::try_from(file.size).map_err(|_| too_large())?;
            let bytes = file.read(0, length).map_err(|e| disk_error(&e))?;
            Ok((key.to_owned(), bytes))
        })
        .collect()
    }
}
