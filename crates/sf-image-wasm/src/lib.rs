//! sf-image for JavaScript, by numbers alone: `input(length)` gives where to write the file,
//! `resize(...)` says 0 or why not, and `output()` is where the picture, or the reason, is.

use std::cell::RefCell;

use sf_image::{Fit, Format, ImageError, Resize};

#[derive(Default)]
struct State {
    input: Vec<u8>,
    output: Vec<u8>,
    width: u32,
    height: u32,
    format: u32,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

const FORMATS: [Format; 3] = [Format::Jpeg, Format::Png, Format::Webp];

/// Room for a file of `length` bytes.
#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn input(length: usize) -> *mut u8 {
    STATE.with_borrow_mut(|state| {
        state.input = vec![0; length];
        state.input.as_mut_ptr()
    })
}

/// A width or a height of 0 is one that was not given; a format of 0, the one that suits.
#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn resize(width: u32, height: u32, cover: u32, format: usize, quality: u32) -> u32 {
    let ask = Resize {
        width: (width > 0).then_some(width),
        height: (height > 0).then_some(height),
        fit: if cover == 1 { Fit::Cover } else { Fit::Inside },
        format: format.checked_sub(1).and_then(|n| FORMATS.get(n).copied()),
        quality: u8::try_from(quality).unwrap_or(100),
    };
    STATE.with_borrow_mut(|state| {
        let file = std::mem::take(&mut state.input);
        match sf_image::resize(file, &ask) {
            Ok(done) => {
                state.output = done.bytes;
                state.width = done.width;
                state.height = done.height;
                state.format = match done.format {
                    Format::Jpeg => 1,
                    Format::Png => 2,
                    Format::Webp => 3,
                };
                0
            }
            Err(error) => {
                state.output = error.to_string().into_bytes();
                if matches!(error, ImageError::TooLarge { .. } | ImageError::TooHeavy) {
                    2
                } else {
                    1
                }
            }
        }
    })
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    STATE.with_borrow(|state| state.output.as_ptr())
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output_length() -> usize {
    STATE.with_borrow(|state| state.output.len())
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output_width() -> u32 {
    STATE.with_borrow(|state| state.width)
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output_height() -> u32 {
    STATE.with_borrow(|state| state.height)
}

#[expect(unsafe_code, reason = "the name JavaScript calls")]
#[unsafe(no_mangle)]
pub extern "C" fn output_format() -> u32 {
    STATE.with_borrow(|state| state.format)
}
