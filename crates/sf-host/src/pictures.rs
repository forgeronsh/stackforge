//! `blob.resize`: a picture of the app's files, made smaller.

use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use sf_image::{Fit, Format, ImageError, Resize};

use crate::store::{NewFile, disk_error};
use crate::{Host, Resource, lock};

impl Host {
    pub(crate) fn blob_resize(&self, resource: &Resource, args: &Value) -> OpResult {
        let text = |name: &str| args.get(name).and_then(Value::as_str);
        let number = |name: &str| args.get(name).and_then(Value::as_u64);
        let side = |name: &str| number(name).and_then(|n| u32::try_from(n).ok());
        let ask = Resize {
            width: side("width"),
            height: side("height"),
            fit: if text("fit") == Some("cover") {
                Fit::Cover
            } else {
                Fit::Inside
            },
            format: match text("format") {
                Some("jpeg") => Some(Format::Jpeg),
                Some("png") => Some(Format::Png),
                Some("webp") => Some(Format::Webp),
                _ => None,
            },
            quality: number("quality")
                .and_then(|n| u8::try_from(n).ok())
                .unwrap_or(80),
        };
        let key = text("key").unwrap_or_default();
        let one = lock(&self.pictures);
        // The store is not held while the picture is worked on.
        let found = lock(&self.store).read(&resource.name, key)?;
        let mut file = found.ok_or_else(|| {
            HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` does not exist."),
            )
        })?;
        let length = usize::try_from(file.size)
            .ok()
            .filter(|_| file.size <= limits::IMAGE_BYTES)
            .ok_or_else(|| {
                HostError::new(
                    ErrorKind::TooLarge,
                    format!(
                        "A picture is read up to {} bytes: this one is {}.",
                        limits::IMAGE_BYTES,
                        file.size
                    ),
                )
            })?;
        let bytes = file.read(0, length).map_err(|e| disk_error(&e))?;
        // A decoder that trips over a file made to do so costs this call, not the server.
        let small = catch_unwind(AssertUnwindSafe(|| sf_image::resize(bytes, &ask)))
            .unwrap_or(Err(ImageError::Damaged))
            .map_err(|error| {
                let kind = match error {
                    ImageError::TooLarge { .. } | ImageError::TooHeavy => ErrorKind::TooLarge,
                    ImageError::Unknown | ImageError::Damaged => ErrorKind::ConstraintFailed,
                };
                HostError::new(kind, error.to_string())
            })?;
        drop(one);

        let content_type = Some(small.format.media_type());
        let size = small.bytes.len() as u64;
        if let Some(files) = &resource.files {
            files.check(size, content_type)?;
        }
        self.room_for_files(size)?;
        let mut incoming = self.receive_file()?;
        incoming.write(&small.bytes).map_err(|e| disk_error(&e))?;
        let kept = lock(&self.store).keep(
            incoming,
            &NewFile {
                resource: &resource.name,
                key: text("to").unwrap_or_default(),
                content_type,
                metadata: args.get("metadata"),
                if_match: None,
                only_new: false,
            },
            &self.setup.clock.now(),
        )?;
        Ok(json!({ "object": kept.get("object"), "width": small.width, "height": small.height }))
    }
}
