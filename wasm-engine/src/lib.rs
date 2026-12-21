//! The demo engine behind the console and the playgrounds on the blog.
//!
//! It is a demonstration: it encrypts nothing and verifies nothing, and what
//! it prints says so. `static/scripts.js` carries the same four functions in
//! JavaScript for a browser that cannot load this module; change both together.

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct BlogEngine;

impl Default for BlogEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl BlogEngine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> BlogEngine {
        BlogEngine
    }

    /// 32 bytes from the browser's random source, as hexadecimal.
    pub fn genkey(&self) -> String {
        let mut key = [0u8; 32];
        match getrandom::getrandom(&mut key) {
            Ok(()) => format!("Generated 256-bit key: 0x{}", hex(&key)),
            Err(_) => "[ERROR] No random source is available.".to_string(),
        }
    }

    /// Says whether the text has the shape of a JWT. It checks no signature.
    pub fn verify(&self, token: &str) -> String {
        verify(token)
    }

    /// XORs each byte with 42. A toy that shows a transform, not encryption.
    pub fn encrypt(&self, data: &str) -> String {
        encrypt(data)
    }

    /// Passes a policy whose `"trust_score":` is 80 or more.
    pub fn evaluate(&self, policy: &str) -> String {
        evaluate(policy)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn verify(token: &str) -> String {
    let parts: Vec<&str> = token.split('.').collect();
    let well_formed =
        parts.len() == 3 && parts.iter().all(|p| !p.is_empty()) && token.starts_with("eyJ");
    if well_formed {
        "[DEMO] Shaped like a JWT (header.payload.signature). No key is held here, so no signature was checked."
            .to_string()
    } else {
        "[INVALID] Not shaped like a JWT: expected header.payload.signature.".to_string()
    }
}

fn encrypt(data: &str) -> String {
    let out: Vec<u8> = data.bytes().map(|b| b ^ 42).collect();
    format!("XOR-42 demo output (not encryption): 0x{}", hex(&out))
}

fn evaluate(policy: &str) -> String {
    if let Some(rest) = policy.split("\"trust_score\":").nth(1) {
        let rest = rest.trim_start();
        let (sign, rest) = match rest.strip_prefix('-') {
            Some(after) => ("-", after),
            None => ("", rest),
        };
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        if let Ok(score) = format!("{sign}{digits}").parse::<i32>() {
            return if score >= 80 {
                format!("[SUCCESS] Policy Passed: Trust Score {score} Verified.")
            } else {
                format!("[FAILED] Policy Rejected: Trust Score {score} below threshold (80).")
            };
        }
    }
    "[ERROR] Invalid Policy Syntax. Access Denied.".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_score_at_the_threshold_passes_and_one_below_fails() {
        assert!(evaluate(r#"{"trust_score": 80}"#).starts_with("[SUCCESS]"));
        assert!(evaluate(r#"{"trust_score": 79}"#).starts_with("[FAILED]"));
        assert!(evaluate(r#"{"trust_score": -5}"#).starts_with("[FAILED]"));
    }

    #[test]
    fn a_policy_with_no_readable_score_is_an_error() {
        assert!(evaluate("{}").starts_with("[ERROR]"));
        assert!(evaluate(r#"{"trust_score": "high"}"#).starts_with("[ERROR]"));
        assert!(evaluate(r#"{"trust_score": 99999999999}"#).starts_with("[ERROR]"));
    }

    #[test]
    fn verify_reports_shape_and_never_claims_a_signature_matched() {
        assert!(verify("eyJhbGciOi.eyJzdWIi.c2ln").starts_with("[DEMO]"));
        assert!(verify("eyJhbGciOi.eyJzdWIi").starts_with("[INVALID]"));
        assert!(verify("eyJ..").starts_with("[INVALID]"));
        assert!(verify("hello").starts_with("[INVALID]"));
        assert!(!verify("eyJhbGciOi.eyJzdWIi.c2ln").contains("Matched"));
    }

    #[test]
    fn encrypt_is_a_byte_xor_printed_as_hex() {
        assert_eq!(encrypt("*"), "XOR-42 demo output (not encryption): 0x00");
        assert_eq!(encrypt("A"), "XOR-42 demo output (not encryption): 0x6b");
    }
}
