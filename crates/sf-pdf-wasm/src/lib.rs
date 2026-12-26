//! sf-pdf for JavaScript, by numbers alone: `input(length)` gives where to write what is asked (its
//! JSON, then the bytes of its files), `write(length of the JSON)` says 0 or why not, and `output()`
//! is where the PDF, or the reason, is.

use std::cell::RefCell;

use serde::Deserialize;
use sf_pdf::{Ask, Files, Refusal};

/// A file of the document: its name, and how many bytes of the input are its own.
type Listed = (String, usize);

#[derive(Deserialize)]
struct Asked {
    #[serde(flatten)]
    ask: Ask,
    images: Vec<Listed>,
    fonts: Vec<Listed>,
}

thread_local! {
    static INPUT: RefCell<Vec<u8>> = RefCell::default();
    static OUTPUT: RefCell<Vec<u8>> = RefCell::default();
}

/// Room for `length` bytes.
#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn input(length: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        *input = vec![0; length];
        input.as_mut_ptr()
    })
}

fn answer(input: &[u8], json: usize) -> Result<Vec<u8>, Refusal> {
    let damaged = || Refusal::Wrong("The call to the PDF module is damaged.".to_owned());
    let (json, mut rest) = input.split_at_checked(json).ok_or_else(damaged)?;
    let asked: Asked = serde_json::from_slice(json).map_err(|error| {
        Refusal::Wrong(format!("The call to the PDF module is damaged: {error}"))
    })?;
    let mut take = |listed: Vec<Listed>| {
        listed
            .into_iter()
            .map(|(name, size)| {
                let (mine, others) = rest.split_at_checked(size).ok_or_else(damaged)?;
                rest = others;
                Ok((name, mine.to_vec()))
            })
            .collect::<Result<Vec<_>, Refusal>>()
    };
    let files = Files {
        images: take(asked.images)?,
        fonts: take(asked.fonts)?,
    };
    sf_pdf::write(&asked.ask, files)
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn write(json: usize) -> u32 {
    let input = INPUT.take();
    let (output, failed) = match answer(&input, json) {
        Ok(pdf) => (pdf, 0),
        Err(Refusal::Wrong(why)) => (why.into_bytes(), 1),
        Err(Refusal::TooLarge(why)) => (why.into_bytes(), 2),
    };
    OUTPUT.set(output);
    failed
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output_length() -> usize {
    OUTPUT.with_borrow(Vec::len)
}
