use crate::error::AppError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPhone {
    pub normalized: String,
    pub formatted: String,
    pub fallback_jid: String,
}

/// Normalizes a Brazilian or international phone number to WhatsApp digits (e.g. `55` + DDD + number).
/// Matches `src/utils/phone.js` identically.
pub fn normalize_whatsapp_phone(input: &str) -> Result<NormalizedPhone, AppError> {
    let raw = input.trim();
    let has_explicit_plus = raw.starts_with('+');
    let mut digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    let has_international_zero_zero = digits.starts_with("00");

    // Strip international call prefix 00 if supplied
    if has_international_zero_zero {
        digits = digits[2..].to_string();
    }

    // Strip a single trunk leading 0 (e.g. 043999999999 -> 43999999999)
    if !has_explicit_plus && !has_international_zero_zero && digits.starts_with('0') {
        digits = digits[1..].to_string();
    }

    if digits.is_empty() {
        return Err(AppError::bad_request(
            "INVALID_PHONE",
            "Informe um número de WhatsApp válido com DDD.",
        ));
    }

    // Brazilian local format with DDD (10 or 11 digits, no explicit international prefix) -> prepend 55
    if !has_explicit_plus
        && !has_international_zero_zero
        && (digits.len() == 10 || digits.len() == 11)
        && !digits.starts_with("55")
    {
        digits = format!("55{digits}");
    }

    if digits.starts_with("55") && (digits.len() < 12 || digits.len() > 13) {
        return Err(AppError::bad_request(
            "INVALID_PHONE",
            "Número brasileiro inválido. Use DDD + número (ex: 43999999999).",
        ));
    }

    if digits.len() < 10 || digits.len() > 15 {
        return Err(AppError::bad_request(
            "INVALID_PHONE",
            "Número de telefone inválido. Informe entre 10 e 15 dígitos.",
        ));
    }

    let formatted = format_whatsapp_phone(&digits);
    let fallback_jid = format!("{digits}@s.whatsapp.net");

    Ok(NormalizedPhone {
        normalized: digits,
        formatted,
        fallback_jid,
    })
}

pub fn format_whatsapp_phone(digits: &str) -> String {
    if digits.is_ascii() && digits.starts_with("55") && digits.len() == 13 {
        return format!(
            "+55 ({}) {}-{}",
            &digits[2..4],
            &digits[4..9],
            &digits[9..]
        );
    }
    if digits.is_ascii() && digits.starts_with("55") && digits.len() == 12 {
        return format!(
            "+55 ({}) {}-{}",
            &digits[2..4],
            &digits[4..8],
            &digits[8..]
        );
    }
    format!("+{digits}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_brazilian_mobile_without_country_code() {
        let res = normalize_whatsapp_phone("(43) 99999-8888").unwrap();
        assert_eq!(res.normalized, "5543999998888");
        assert_eq!(res.formatted, "+55 (43) 99999-8888");
        assert_eq!(res.fallback_jid, "5543999998888@s.whatsapp.net");
    }

    #[test]
    fn normalizes_brazilian_landline_with_leading_zero() {
        let res = normalize_whatsapp_phone("043 3333-4444").unwrap();
        assert_eq!(res.normalized, "554333334444");
        assert_eq!(res.formatted, "+55 (43) 3333-4444");
        assert_eq!(res.fallback_jid, "554333334444@s.whatsapp.net");
    }

    #[test]
    fn normalizes_explicit_plus_and_00_international() {
        let us = normalize_whatsapp_phone("+1 (415) 555-2671").unwrap();
        assert_eq!(us.normalized, "14155552671");
        assert_eq!(us.formatted, "+14155552671");

        let pt = normalize_whatsapp_phone("00 351 912 345 678").unwrap();
        assert_eq!(pt.normalized, "351912345678");
        assert_eq!(pt.formatted, "+351912345678");
    }

    #[test]
    fn rejects_invalid_numbers() {
        assert!(normalize_whatsapp_phone("").is_err());
        assert!(normalize_whatsapp_phone("12345").is_err());
        assert!(normalize_whatsapp_phone("554399999").is_err());
        assert!(normalize_whatsapp_phone("+55439999999999").is_err());
        assert!(normalize_whatsapp_phone("+1234567890123456").is_err());
    }
}
