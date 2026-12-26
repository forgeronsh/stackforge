//! How a provider bills a text message (`sms.send`). `sms.ts` of `@stackforge/host-core` counts
//! the same; `fixtures/sms/` says what is expected of both.

/// The GSM alphabet (3GPP TS 23.038), then what takes two places in it.
const GSM: &str = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡\
                   ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_TWICE: &str = "\u{c}^{}\\[~]|€";

/// How a text leaves: in the GSM alphabet or not, and in how many messages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SmsParts {
    pub gsm: bool,
    pub parts: usize,
}

#[must_use]
pub fn sms_parts(text: &str) -> SmsParts {
    let size = text.chars().try_fold(0_usize, |size, c| {
        let places = if GSM.contains(c) {
            1
        } else if GSM_TWICE.contains(c) {
            2
        } else {
            return None;
        };
        Some(size.saturating_add(places))
    });
    let split = |size: usize, alone: usize, each: usize| {
        if size <= alone {
            1
        } else {
            size.div_ceil(each)
        }
    };
    match size {
        Some(size) => SmsParts {
            gsm: true,
            parts: split(size, 160, 153),
        },
        None => SmsParts {
            gsm: false,
            parts: split(text.encode_utf16().count(), 70, 67),
        },
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn a_text_is_counted_as_in_the_cloud() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../fixtures/sms/cases.json")).unwrap();
        for case in cases["parts"].as_array().unwrap() {
            let SmsParts { gsm, parts } = sms_parts(case["text"].as_str().unwrap());
            let expected = (case["gsm"].as_bool(), case["parts"].as_u64());
            assert_eq!((Some(gsm), u64::try_from(parts).ok()), expected, "{case}");
        }
    }
}
