//! Makes a picture smaller. Bytes in, bytes out, with no file nor clock, so that a server and the
//! WebAssembly module of the cloud give the same picture.
//!
//! What a phone hides in a photo (the place, the camera) does not follow; its colours do, and it
//! is turned the way it was held. A picture is never made larger than it is.

use std::io::{self, Cursor};

use fast_image_resize as fir;
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, RgbImage, RgbaImage,
    codecs::{
        jpeg::JpegEncoder,
        png::{PngDecoder, PngEncoder},
        webp::{WebPDecoder, WebPEncoder},
    },
    metadata::Orientation,
};
use jpeg_decoder::{CodingProcess, PixelFormat};

/// What is held at once: with the bytes of the file, under the 128 MB of a Worker.
const MOST_PIXELS: u64 = 12_500_000;
/// With 16 bits a colour, where a pixel is held twice, as it was and as it is written.
const MOST_DEEP_PIXELS: u64 = 4_000_000;
/// A JPEG is read smaller than it is, without holding it whole.
const MOST_JPEG_PIXELS: u64 = 100_000_000;
const NOT_A_JPEG: &str = " in a PNG or a WebP";
/// The longest side of what is written.
pub const MOST_SIDE: u32 = 4096;
/// What is written: a picture for a page is a hundred times lighter.
const MOST_WRITTEN: usize = 16 * 1024 * 1024;
/// In WebP, whose encoder holds the picture twice more.
const MOST_WEBP_PIXELS: u64 = 6_000_000;
/// A colour profile is a few hundred bytes; one for printing, megabytes.
const MOST_PROFILE: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    /// The whole picture, inside the width and the height.
    Inside,
    /// The width and the height filled, what goes past them cut on both sides.
    Cover,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Jpeg,
    Png,
    Webp,
}

impl Format {
    #[must_use]
    pub const fn media_type(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Png => "image/png",
            Self::Webp => "image/webp",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Resize {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fit: Fit,
    /// `None`: a PNG when the picture lets something show through, a JPEG otherwise.
    pub format: Option<Format>,
    /// Of a JPEG, from 1 to 100.
    pub quality: u8,
}

#[derive(Debug)]
pub struct Resized {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub format: Format,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ImageError {
    #[error("This file is not a JPEG, PNG or WebP picture.")]
    Unknown,
    #[error("This picture is damaged.")]
    Damaged,
    #[error("This picture is {width} by {height}: {most} million pixels at most are read{why}.")]
    TooLarge {
        width: u32,
        height: u32,
        most: u64,
        why: &'static str,
    },
    #[error("This picture is too heavy to be written so: ask for a smaller one, or for a JPEG.")]
    TooHeavy,
}

struct Picture {
    pixels: DynamicImage,
    orientation: Orientation,
    profile: Option<Vec<u8>>,
}

/// The picture, made smaller.
///
/// # Errors
/// What is not a picture that is read here, or is too large to be.
pub fn resize(file: Vec<u8>, ask: &Resize) -> Result<Resized, ImageError> {
    let bytes = file.as_slice();
    let picture = if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        read_jpeg(bytes, ask)?
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        // Its size is read first: the decoder says of a huge one that it is damaged.
        if let (Some(width), Some(height)) = (side_at(bytes, 16), side_at(bytes, 20)) {
            check(width, height, MOST_PIXELS, NOT_A_JPEG)?;
        }
        read_other(PngDecoder::new(Cursor::new(bytes)))?
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        read_other(WebPDecoder::new(Cursor::new(bytes)))?
    } else {
        return Err(ImageError::Unknown);
    };
    // Nothing reads the file any more, and what follows needs the room.
    drop(file);
    let Picture {
        pixels,
        orientation,
        profile,
    } = picture;
    // Worked out on the picture as it is seen, then done on the pixels as they are kept.
    let turned = is_turned(orientation);
    let seen = swap_if(turned, (pixels.width(), pixels.height()));
    let plan = plan(seen, ask);
    let mut small = shrink(
        pixels,
        swap_if(turned, plan.size),
        swap_if(turned, plan.kept),
    )?;
    small.apply_orientation(orientation);
    write(small, ask, profile.as_deref())
}

fn side_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes
        .get(at..)?
        .first_chunk()
        .map(|&b| u32::from_be_bytes(b))
}

const fn is_turned(orientation: Orientation) -> bool {
    matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    )
}

const fn swap_if<T: Copy>(swap: bool, (a, b): (T, T)) -> (T, T) {
    if swap { (b, a) } else { (a, b) }
}

struct Plan {
    /// Of what is written.
    size: (u32, u32),
    /// The part of the picture that is kept, around its middle.
    kept: (f64, f64),
}

fn plan((width, height): (u32, u32), ask: &Resize) -> Plan {
    let (w, h) = (f64::from(width), f64::from(height));
    let most = f64::from(MOST_SIDE);
    let side = |asked: Option<u32>| asked.map_or(most, |a| f64::from(a).min(most));
    let (to_w, to_h) = (side(ask.width), side(ask.height));
    let cover = ask.fit == Fit::Cover && ask.width.is_some() && ask.height.is_some();
    let kept = if cover {
        let scale = (w / to_w).min(h / to_h);
        (to_w * scale, to_h * scale)
    } else {
        (w, h)
    };
    let scale = (to_w / kept.0).min(to_h / kept.1).min(1.0);
    Plan {
        size: (whole(kept.0 * scale), whole(kept.1 * scale)),
        kept,
    }
}

/// A length in pixels, one at least.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "between 1 and MOST_SIDE"
)]
fn whole(length: f64) -> u32 {
    length.round().clamp(1.0, f64::from(MOST_SIDE)) as u32
}

fn check(width: u32, height: u32, most: u64, why: &'static str) -> Result<(), ImageError> {
    if u64::from(width) * u64::from(height) <= most {
        return Ok(());
    }
    Err(ImageError::TooLarge {
        width,
        height,
        most: most / 1_000_000,
        why,
    })
}

fn read_jpeg(bytes: &[u8], ask: &Resize) -> Result<Picture, ImageError> {
    let mut decoder = jpeg_decoder::Decoder::new(bytes);
    let damaged = |_| ImageError::Damaged;
    decoder.read_info().map_err(damaged)?;
    let info = decoder.info().ok_or(ImageError::Damaged)?;
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    // One that sharpens as it loads is held whole while it is read.
    if info.coding_process == CodingProcess::DctProgressive {
        check(width, height, MOST_PIXELS, " in a progressive JPEG")?;
    }
    check(width, height, MOST_JPEG_PIXELS, "")?;
    let orientation = decoder
        .exif_data()
        .and_then(Orientation::from_exif_chunk)
        .unwrap_or(Orientation::NoTransforms);
    // Read at twice the size that is asked at least, which leaves enough to shrink it well.
    let turned = is_turned(orientation);
    let target = plan(swap_if(turned, (width, height)), ask);
    let ratio = f64::from(target.size.0) / target.kept.0;
    let mut read = (
        f64::from(width) * ratio * 2.0,
        f64::from(height) * ratio * 2.0,
    );
    // Half as much, and half again, until it can be held: what is written is no larger then.
    let (width, height) = loop {
        let (width, height) = decoder
            .scale(jpeg_side(read.0), jpeg_side(read.1))
            .map_err(damaged)?;
        if u64::from(width) * u64::from(height) <= MOST_PIXELS {
            break (u32::from(width), u32::from(height));
        }
        if read.0 < 1.0 {
            return Err(ImageError::Damaged);
        }
        read = (f64::from(width) / 2.0, f64::from(height) / 2.0);
    };
    let raw = decoder.decode().map_err(damaged)?;
    let profile = decoder.icc_profile();
    let pixels = match info.pixel_format {
        PixelFormat::RGB24 => raw,
        PixelFormat::L8 => raw.iter().flat_map(|&l| [l, l, l]).collect(),
        PixelFormat::L16 => raw
            .as_chunks()
            .0
            .iter()
            .flat_map(|&pair| {
                let [high, _] = u16::from_ne_bytes(pair).to_be_bytes();
                [high; 3]
            })
            .collect(),
        PixelFormat::CMYK32 => from_cmyk(&raw),
    };
    let pixels = RgbImage::from_raw(width, height, pixels).ok_or(ImageError::Damaged)?;
    Ok(Picture {
        pixels: DynamicImage::ImageRgb8(pixels),
        orientation,
        profile: rgb_profile(profile),
    })
}

/// As [`whole`], for a side of a picture to read.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "between 1 and the largest side of a JPEG"
)]
fn jpeg_side(length: f64) -> u16 {
    length.ceil().clamp(1.0, f64::from(u16::MAX)) as u16
}

fn from_cmyk(raw: &[u8]) -> Vec<u8> {
    raw.as_chunks()
        .0
        .iter()
        .flat_map(|&[c, m, y, k]: &[u8; 4]| {
            let light = |ink: u8| {
                let light = u16::from(255 - ink) * u16::from(255 - k) / 255;
                u8::try_from(light).unwrap_or(u8::MAX)
            };
            [light(c), light(m), light(y)]
        })
        .collect()
}

/// A profile that says what the red, green and blue of a picture are; one for grey or for inks
/// says nothing of the pixels that are written.
fn rgb_profile(profile: Option<Vec<u8>>) -> Option<Vec<u8>> {
    profile.filter(|p| p.len() <= MOST_PROFILE && p.get(16..20) == Some(b"RGB "))
}

fn read_other<D: ImageDecoder>(
    decoder: Result<D, image::ImageError>,
) -> Result<Picture, ImageError> {
    let damaged = |_| ImageError::Damaged;
    let mut decoder = decoder.map_err(damaged)?;
    let (width, height) = decoder.dimensions();
    if decoder.color_type().bytes_per_pixel() > 4 {
        check(width, height, MOST_DEEP_PIXELS, " with 16 bits a colour")?;
    }
    check(width, height, MOST_PIXELS, NOT_A_JPEG)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let profile = decoder.icc_profile().ok().flatten();
    let pixels = DynamicImage::from_decoder(decoder).map_err(damaged)?;
    let pixels = if pixels.color().has_alpha() {
        DynamicImage::ImageRgba8(pixels.into_rgba8())
    } else {
        DynamicImage::ImageRgb8(pixels.into_rgb8())
    };
    Ok(Picture {
        pixels,
        orientation,
        profile: rgb_profile(profile),
    })
}

fn shrink(
    pixels: DynamicImage,
    (width, height): (u32, u32),
    (kept_width, kept_height): (f64, f64),
) -> Result<DynamicImage, ImageError> {
    let from = (pixels.width(), pixels.height());
    if from == (width, height) {
        return Ok(pixels);
    }
    let (kind, room) = match pixels {
        DynamicImage::ImageRgba8(_) => (fir::PixelType::U8x4, 4),
        _ => (fir::PixelType::U8x3, 3),
    };
    let damaged = ImageError::Damaged;
    let source = fir::images::ImageRef::new(from.0, from.1, pixels.as_bytes(), kind)
        .map_err(|_| ImageError::Damaged)?;
    let mut bytes = vec![0; width as usize * height as usize * room];
    let mut target = fir::images::Image::from_slice_u8(width, height, &mut bytes, kind)
        .map_err(|_| ImageError::Damaged)?;
    let options = fir::ResizeOptions::new()
        .resize_alg(fir::ResizeAlg::Convolution(fir::FilterType::Lanczos3))
        .crop(
            (f64::from(from.0) - kept_width).max(0.0) / 2.0,
            (f64::from(from.1) - kept_height).max(0.0) / 2.0,
            kept_width,
            kept_height,
        );
    fir::Resizer::new()
        .resize(&source, &mut target, &options)
        .map_err(|_| ImageError::Damaged)?;
    drop(target);
    if room == 4 {
        RgbaImage::from_raw(width, height, bytes).map(DynamicImage::ImageRgba8)
    } else {
        RgbImage::from_raw(width, height, bytes).map(DynamicImage::ImageRgb8)
    }
    .ok_or(damaged)
}

fn write(
    pixels: DynamicImage,
    ask: &Resize,
    profile: Option<&[u8]>,
) -> Result<Resized, ImageError> {
    let clear = pixels
        .as_rgba8()
        .is_some_and(|p| p.pixels().any(|&image::Rgba([.., alpha])| alpha < 255));
    let format = ask
        .format
        .unwrap_or(if clear { Format::Png } else { Format::Jpeg });
    let pixels = match pixels {
        DynamicImage::ImageRgba8(p) if clear && format == Format::Jpeg => {
            DynamicImage::ImageRgb8(on_white(&p))
        }
        DynamicImage::ImageRgba8(_) if clear => pixels,
        _ => DynamicImage::ImageRgb8(pixels.into_rgb8()),
    };
    let (width, height) = (pixels.width(), pixels.height());
    if format == Format::Webp && u64::from(width) * u64::from(height) > MOST_WEBP_PIXELS {
        return Err(ImageError::TooHeavy);
    }
    let colour = if pixels.color().has_alpha() {
        ExtendedColorType::Rgba8
    } else {
        ExtendedColorType::Rgb8
    };
    let mut out = Out::default();
    match format {
        Format::Jpeg => encode(
            JpegEncoder::new_with_quality(&mut out, ask.quality.clamp(1, 100)),
            &pixels,
            colour,
            profile,
        ),
        Format::Png => encode(PngEncoder::new(&mut out), &pixels, colour, profile),
        Format::Webp => encode(
            WebPEncoder::new_lossless(&mut out),
            &pixels,
            colour,
            profile,
        ),
    }
    .map_err(|error| {
        if out.full {
            ImageError::TooHeavy
        } else {
            error
        }
    })?;
    Ok(Resized {
        bytes: out.bytes,
        width,
        height,
        format,
    })
}

/// The bytes as they are written, up to [`MOST_WRITTEN`].
#[derive(Default)]
struct Out {
    bytes: Vec<u8>,
    full: bool,
}

impl io::Write for Out {
    fn write(&mut self, piece: &[u8]) -> io::Result<usize> {
        if self.bytes.len() + piece.len() > MOST_WRITTEN {
            self.full = true;
            return Err(io::ErrorKind::FileTooLarge.into());
        }
        self.bytes.extend_from_slice(piece);
        Ok(piece.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode<E: ImageEncoder>(
    mut encoder: E,
    pixels: &DynamicImage,
    colour: ExtendedColorType,
    profile: Option<&[u8]>,
) -> Result<(), ImageError> {
    if let Some(profile) = profile {
        // Without it, the colours are a little off: no reason to give no picture.
        drop(encoder.set_icc_profile(profile.to_vec()));
    }
    encoder
        .write_image(pixels.as_bytes(), pixels.width(), pixels.height(), colour)
        .map_err(|_| ImageError::Damaged)
}

fn on_white(pixels: &RgbaImage) -> RgbImage {
    let mut out = RgbImage::new(pixels.width(), pixels.height());
    for (to, &image::Rgba([r, g, b, alpha])) in out.pixels_mut().zip(pixels.pixels()) {
        let over = |c: u8| {
            let (c, alpha) = (u16::from(c), u16::from(alpha));
            u8::try_from((c * alpha + 255 * (255 - alpha) + 127) / 255).unwrap_or(u8::MAX)
        };
        *to = image::Rgb([over(r), over(g), over(b)]);
    }
    out
}
