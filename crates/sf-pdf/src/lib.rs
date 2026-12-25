//! Makes a PDF from HTML and its styles. Text and bytes in, bytes out, with no file, network nor
//! clock, so that a server and the WebAssembly module of the cloud write the same PDF.
//!
//! Takumi lays the page out and writes it. This crate keeps to a small question of our own (`Ask`),
//! so that another engine could answer it.

use std::{collections::HashMap, sync::Arc};

use serde::Deserialize;
use takumi_core::{
    Fonts,
    html::{FromHtmlOptions, parse_html},
    layout::node::Node,
    resources::{cache::Cache, font::FontResource, image::ImageSource},
    style::{FontFamily, Lang, StyleSheet},
};
use takumi_pdf::{
    Attachment, AttachmentRelationship, MeasureOptions, PageMargin, PageOptions, PdfDate, PdfError,
    PdfMetadata, PdfOptions, PdfStandard,
};

/// Forgeron Text, under the OFL (`fonts/OFL.txt`): what a document is written in unless it brings
/// its own fonts.
static FORGERON_TEXT: &[u8] = include_bytes!("../fonts/ForgeronText.ttf");
const FORGERON: &str = "Forgeron Text";
const PX_PER_MM: f32 = 96.0 / 25.4;
/// Between a header or a footer and what is near it: the edge of the paper, the document.
const BAND_SPACE: f32 = 8.0 * PX_PER_MM;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
pub enum Size {
    A3,
    #[default]
    A4,
    A5,
    Letter,
}

/// A file inside the PDF, as electronic invoices have.
#[derive(Debug, Clone, Deserialize)]
pub struct Attached {
    pub name: String,
    pub content_type: String,
    pub content: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub relationship: Relationship,
}

/// How the attached file relates to the pages.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Relationship {
    Source,
    Data,
    Alternative,
    #[default]
    Supplement,
}

const fn margin() -> f32 {
    15.0
}

#[derive(Debug, Clone, Deserialize)]
pub struct Ask {
    pub html: String,
    /// Drawn in the top and the bottom margin of every page. An element of the class `pageNumber`
    /// or `totalPages` gets the number.
    #[serde(default)]
    pub header: Option<String>,
    #[serde(default)]
    pub footer: Option<String>,
    #[serde(default)]
    pub size: Size,
    #[serde(default)]
    pub landscape: bool,
    /// In millimetres, on the four sides. A header or a footer that is higher takes the room it needs.
    #[serde(default = "margin")]
    pub margin: f32,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    /// A PDF/A-3a, kept for years: checked as it is written.
    #[serde(default)]
    pub archive: bool,
    #[serde(default)]
    pub attachments: Vec<Attached>,
    /// When it is made, in seconds since 1970.
    #[serde(default)]
    pub at: i64,
}

/// The files the document shows and is written with, already read.
#[derive(Debug, Default)]
pub struct Files {
    /// By the `src` that names them.
    pub images: Vec<(String, Vec<u8>)>,
    pub fonts: Vec<(String, Vec<u8>)>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum Refusal {
    #[error("{0}")]
    Wrong(String),
    #[error("{0}")]
    TooLarge(String),
}

fn wrong(what: &str, error: impl std::fmt::Display) -> Refusal {
    Refusal::Wrong(format!("{what}: {error}"))
}

/// Writes the PDF.
///
/// # Errors
/// What the document asks that a PDF cannot hold, in words for the author of the app.
pub fn write(ask: &Ask, files: Files) -> Result<Vec<u8>, Refusal> {
    if ask.archive && ask.language.is_none() {
        return Err(Refusal::Wrong(
            "A PDF made for archives says the `language` of its text.".to_owned(),
        ));
    }
    let mut fonts = Fonts::default();
    let mut families = Vec::new();
    for (name, bytes) in files.fonts {
        let found = fonts
            .register(FontResource::new(bytes))
            .map_err(|error| wrong(&format!("The font `{name}` cannot be read"), error))?;
        families.extend(found.iter().map(|family| family.name.to_string()));
    }
    fonts
        .register(FontResource::new(FORGERON_TEXT))
        .map_err(|error| wrong("Forgeron Text cannot be read", error))?;
    families.push(FORGERON.to_owned());

    let mut images = HashMap::new();
    for (name, bytes) in files.images {
        let image = ImageSource::from_bytes(&bytes)
            .map_err(|error| wrong(&format!("The image `{name}` cannot be read"), error))?;
        images.insert(Arc::<str>::from(name), image);
    }

    let mut css = Vec::new();
    let mut node = |html: &str| -> Result<Node, Refusal> {
        // The fonts have one narrow space at most: the one French numbers are written with is drawn
        // as the space that does not break.
        let html = html.replace('\u{202f}', "\u{a0}");
        let parsed = parse_html(&html, FromHtmlOptions::default())
            .map_err(|error| wrong("The document cannot be read", error))?;
        css.extend(parsed.css);
        Ok(parsed.node)
    };
    let body = node(&ask.html)?;
    // They are drawn across the paper: within the same sides as the document.
    let side = ask.margin * PX_PER_MM;
    let mut band = |html: &Option<String>| {
        html.as_ref()
            .map(|html| {
                node(&format!(
                    "<div style=\"width:100%;box-sizing:border-box;padding:0 {side}px\">{html}</div>"
                ))
            })
            .transpose()
    };
    let header = band(&ask.header)?;
    let footer = band(&ask.footer)?;
    let stylesheet = Arc::new(StyleSheet::parse_owned_list_loosy(css));

    let lang = match &ask.language {
        None => None,
        Some(tag) => Some(
            Lang::parse(tag)
                .map_err(|_| Refusal::Wrong(format!("`{tag}` is not a language: write `fr`.")))?,
        ),
    };
    let mut page = page_of(ask);
    let cache = Cache::default();
    let font_families = Some(FontFamily::from_names(families));
    let look = |part: &Node| {
        MeasureOptions::builder()
            .fonts(&fonts)
            .node(part.clone())
            .stylesheet(Arc::clone(&stylesheet))
            .images(images.clone())
            .cache(cache.clone())
            .page(page_of(ask))
            .font_families(font_families.clone())
            .lang(lang)
            .build()
    };
    for part in [Some(&body), header.as_ref(), footer.as_ref()]
        .into_iter()
        .flatten()
    {
        let needs = takumi_pdf::needs(look(part)).map_err(refusal)?;
        if let Some(name) = needs
            .images
            .iter()
            .find(|name| !images.contains_key(name.as_str()))
        {
            return Err(Refusal::Wrong(format!(
                "The image `{name}` is not read: a document shows the files of the app, by the `src` of an `<img>`, and reaches no address."
            )));
        }
    }
    for (band, margin) in [
        (&header, &mut page.margin.top),
        (&footer, &mut page.margin.bottom),
    ] {
        if let Some(band) = band {
            let height = takumi_pdf::measure(look(band)).map_err(refusal)?.height;
            *margin = PageMargin::Px(side.max(height + BAND_SPACE));
        }
    }

    let options = PdfOptions::builder()
        .fonts(&fonts)
        .node(body)
        .stylesheet(stylesheet)
        .images(images)
        .cache(cache)
        .page(page)
        .font_families(font_families)
        .lang(lang)
        .outline(true)
        .producer("Stackforge".to_owned())
        .metadata(PdfMetadata {
            title: ask.title.clone(),
            authors: ask.author.iter().cloned().collect(),
            creation_date: Some(date_of(ask.at)),
            ..PdfMetadata::default()
        })
        .standard(if ask.archive {
            PdfStandard::A3a
        } else {
            PdfStandard::None
        })
        .attachments(ask.attachments.iter().map(attachment).collect());
    let mut options = options.build();
    options.header = header;
    options.footer = footer;
    takumi_pdf::render(options).map_err(refusal)
}

fn refusal(error: PdfError) -> Refusal {
    match error {
        PdfError::TooManyPages(pages) => {
            Refusal::TooLarge(format!("The document takes more than {pages} pages."))
        }
        PdfError::UncoveredCharacters(characters) => Refusal::Wrong(format!(
            "No font of the document draws {characters}: give one that does in `fonts`."
        )),
        error => Refusal::Wrong(format!("The document cannot be written: {error}")),
    }
}

fn page_of(ask: &Ask) -> PageOptions {
    let page = match ask.size {
        Size::A3 => PageOptions::A3,
        Size::A4 => PageOptions::A4,
        Size::A5 => PageOptions::A5,
        Size::Letter => PageOptions::LETTER,
    };
    let page = if ask.landscape {
        page.landscape()
    } else {
        page
    };
    page.with_margin(ask.margin * PX_PER_MM)
}

fn attachment(file: &Attached) -> Attachment {
    Attachment {
        name: file.name.clone(),
        data: file.content.clone().into_bytes(),
        mime_type: Some(file.content_type.clone()),
        description: Some(
            file.description
                .clone()
                .unwrap_or_else(|| file.name.clone()),
        ),
        relationship: match file.relationship {
            Relationship::Source => AttachmentRelationship::Source,
            Relationship::Data => AttachmentRelationship::Data,
            Relationship::Alternative => AttachmentRelationship::Alternative,
            Relationship::Supplement => AttachmentRelationship::Supplement,
        },
        modification_date: None,
    }
}

/// The day of a time in seconds since 1970 (Howard Hinnant's `civil_from_days`), in UTC.
fn date_of(at: i64) -> PdfDate {
    let (days, second) = (at.div_euclid(86_400), at.rem_euclid(86_400));
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    let small = |n: i64| u8::try_from(n).unwrap_or_default();
    PdfDate {
        year: u16::try_from(year).unwrap_or(1970),
        month: small(month),
        day: small(day),
        hour: small(second / 3600),
        minute: small(second / 60 % 60),
        second: small(second % 60),
    }
}
