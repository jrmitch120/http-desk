//! Body files the tests that send them share (`exec.rs`, `history_request_body.rs`,
//! each starting with `mod bodies;`). Not a test crate of its own.

/// `size` bytes of a PDF: not text (`exec::decode_text` finds none, whatever the
/// content type), and noise, so a store that compresses can't make it small.
pub fn pdf_bytes(size: usize) -> Vec<u8> {
    let mut bytes = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec();
    let mut x: u32 = 0x9e37_79b9;
    bytes.extend((0..size - bytes.len()).map(|_| {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        (x as u8) | 0x80
    }));
    bytes
}
