//! What a History entry keeps of the body a request sent (#353): a body that is all
//! text up to History's 10 MB cap, as before; one that isn't (a binary body, or a
//! multipart body with a file part that isn't text) its echo alone, masked, never its
//! bytes made text. Recorded as a tab's send is (`Pending::finish`) against a mock
//! server, into a store in a temporary folder.

use std::path::Path;
use std::sync::Arc;

use httpdesk_core::exec::{self, ClientPool, ExecSettings, SentRequest};
use httpdesk_core::history::{self, Finished};
use httpdesk_core::send::{self, Attempt, Outgoing, Scripts, SendContext};
use httpdesk_core::session::Session;
use httpdesk_core::vars::MASK;
use httpdesk_core::*;
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A recorded send's stored request: as written in the store, and as an opened entry reads it.
struct Recorded {
    stored: serde_json::Value,
    opened: SentRequest,
    /// The store's files, whole.
    store: Vec<u8>,
}

/// The environment `local`, its `token` a Secret (in the private file).
const ENV: &str = r#"{ "local": { "token": "" } }"#;

/// Sends request 0 of `text`, in file `api.http` of workspace `root`, in environment
/// `local`, with `answers` to its prompts, and records it in a store of its own.
async fn record(root: &Path, text: &str, token: &str, answers: &[(&str, &str)]) -> Recorded {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(200)).mount(&server).await;
    let text = text.replace("{base}", &server.uri());
    std::fs::write(root.join("http-client.env.json"), ENV).unwrap();
    let private = serde_json::json!({ "local": { "token": token } }).to_string();
    std::fs::write(root.join("http-client.private.env.json"), private).unwrap();
    let file = root.join("api.http");
    std::fs::write(&file, &text).unwrap();

    let session = Arc::new(Session::default());
    let key = "api#0".to_string();
    session.prompt_answers().answer(&key, answers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
    let ctx = SendContext {
        root: Some(root.to_path_buf()),
        environment: Some("local".into()),
        settings: ExecSettings::default(),
        scripts: Scripts::Run,
        session,
        clients: ClientPool::default(),
        auth: Default::default(),
        sender: Default::default(),
    };
    let mut out = Outgoing::all_in(&file, &parse(&text)).remove(0);
    out.request_key = Some(key);

    let store_dir = tempfile::tempdir().unwrap();
    let store = history::Store::open(&store_dir.path().join(history::FILE_NAME)).unwrap();
    let attempt = Attempt::for_history();
    let pending = history::Pending::begin(Some(root), &out).unwrap();
    let sent = send::send_attempt(&ctx, out, |_| {}, &attempt).await.unwrap();
    let id = store.record(&pending.finish(&attempt, Finished::Sent(&sent)).unwrap()).unwrap();
    let opened = store.get(root, id).unwrap().unwrap().request;
    drop(store);

    let conn = rusqlite::Connection::open(store_dir.path().join(history::FILE_NAME)).unwrap();
    let stored: String = conn.query_row("SELECT request FROM entries WHERE id = ?1", [id], |r| r.get(0)).unwrap();
    drop(conn);
    let store =
        std::fs::read_dir(store_dir.path()).unwrap().flat_map(|f| std::fs::read(f.unwrap().path()).unwrap()).collect();
    Recorded { stored: serde_json::from_str(&stored).unwrap(), opened, store }
}

/// `size` bytes of a PDF: not text, and not compressible into nothing.
fn pdf_bytes(size: usize) -> Vec<u8> {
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

#[tokio::test]
async fn a_binary_body_file_is_kept_as_its_echo_line_not_its_bytes_made_text() {
    let ws = tempfile::tempdir().unwrap();
    let size = 2 * 1024 * 1024;
    std::fs::write(ws.path().join("a.pdf"), pdf_bytes(size)).unwrap();

    let r = record(ws.path(), "POST {base}/upload\nContent-Type: application/pdf\n\n< ./a.pdf\n", "unused", &[]).await;

    let echo = format!("< ./a.pdf ({size} bytes)");
    assert_eq!(r.stored["bodyEcho"], echo.as_str());
    assert_eq!(r.stored["bodyPreview"], serde_json::Value::Null, "no text taken from its bytes");
    assert_eq!(r.stored["bodySize"], size, "the bytes sent");
    assert_eq!(r.stored.get("bodyTruncated"), None, "the cap didn't cut a text body");
    assert!(r.store.len() < size / 4, "the store grew by the echo, not the file: {} bytes", r.store.len());
    assert!(!String::from_utf8_lossy(&r.store).contains("%PDF"), "the store holds the file's bytes");

    assert_eq!((r.opened.body_echo.as_deref(), r.opened.body_preview.as_deref()), (Some(echo.as_str()), None));
    assert_eq!((r.opened.body_size, r.opened.body_truncated), (size, false));
}

#[tokio::test]
async fn a_multipart_upload_keeps_its_echo_text_parts_as_sent_the_file_part_as_one_line_secrets_and_answers_masked() {
    let ws = tempfile::tempdir().unwrap();
    std::fs::write(ws.path().join("scan.png"), pdf_bytes(300 * 1024)).unwrap();
    let text = "# @prompt otp\nPOST {base}/upload\nContent-Type: multipart/form-data; boundary=B\n\n\
                --B\nContent-Disposition: form-data; name=\"meta\"\n\n{\"token\":\"{{token}}\",\"otp\":\"{{otp}}\"}\n\
                --B\nContent-Disposition: form-data; name=\"file\"; filename=\"scan.png\"\nContent-Type: image/png\n\n\
                < ./scan.png\n--B--\n";

    let r = record(ws.path(), text, "tok-7Qz9", &[("otp", "842913")]).await;

    let echo = format!(
        "--B\r\nContent-Disposition: form-data; name=\"meta\"\r\n\r\n{{\"token\":\"{MASK}\",\"otp\":\"{MASK}\"}}\r\n\
         --B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"scan.png\"\r\nContent-Type: image/png\r\n\r\n\
         < ./scan.png (307200 bytes)\r\n--B--\r\n"
    );
    assert_eq!(r.stored["bodyEcho"], echo.as_str());
    assert_eq!(r.stored["bodyPreview"], serde_json::Value::Null);
    assert!(r.opened.body_size > 300 * 1024, "the bytes sent: {}", r.opened.body_size);
    assert_eq!(r.opened.body_echo.as_deref(), Some(echo.as_str()));
    let store = String::from_utf8_lossy(&r.store);
    assert!(!store.contains("tok-7Qz9") && !store.contains("842913"), "the store holds a masked value");
    assert!(r.store.len() < 300 * 1024 / 4, "the file part isn't in the store: {} bytes", r.store.len());
}

#[tokio::test]
async fn a_secret_across_the_echos_cut_is_masked_before_the_echo_is_cut() {
    let ws = tempfile::tempdir().unwrap();
    std::fs::write(ws.path().join("a.bin"), pdf_bytes(1000)).unwrap();
    // The text part's value starts 4 bytes before the echo's 64 KB cut.
    let head = "--B\nContent-Disposition: form-data; name=\"a\"\n\n";
    let head_echo = head.replace('\n', "\r\n").len();
    let padding = "p".repeat(exec::BODY_PREVIEW - 4 - head_echo);
    let text = format!(
        "POST {{base}}/upload\nContent-Type: multipart/form-data; boundary=B\n\n{head}{padding}{{{{token}}}}\n\
         --B\nContent-Disposition: form-data; name=\"f\"; filename=\"a.bin\"\nContent-Type: application/octet-stream\n\n\
         < ./a.bin\n--B--\n"
    );

    let r = record(ws.path(), &text, "tok-7Qz9-straddling", &[]).await;

    let stored = r.stored["bodyEcho"].as_str().unwrap();
    assert!(stored.contains("… ("), "the echo is cut: {}", &stored[stored.len() - 40..]);
    assert!(!stored.contains("tok-"), "a part of the Secret survives the cut");
    assert!(!String::from_utf8_lossy(&r.store).contains("tok-"), "the store holds a part of the Secret");
}

#[tokio::test]
async fn a_text_body_is_still_kept_past_64_kb_and_not_marked_truncated_under_the_cap() {
    let ws = tempfile::tempdir().unwrap();
    let body = "abcdefghij".repeat(10 * 1024);
    std::fs::write(ws.path().join("big.txt"), &body).unwrap();
    // A multipart body whose parts are all text is text too.
    let multipart =
        "--B\nContent-Disposition: form-data; name=\"f\"; filename=\"big.txt\"\nContent-Type: text/plain\n\n\
                     < ./big.txt\n--B--\n";

    for (content_type, lines) in [("text/plain", "< ./big.txt\n"), ("multipart/form-data; boundary=B", multipart)] {
        let text = format!("POST {{base}}/upload\nContent-Type: {content_type}\n\n{lines}");
        let r = record(ws.path(), &text, "unused", &[]).await;

        let stored = r.stored["bodyPreview"].as_str().unwrap();
        assert!(stored.len() >= body.len() && stored.contains(&body), "{content_type}: kept whole, past 64 KB");
        assert_eq!(r.stored.get("bodyTruncated"), None, "{content_type}");
        assert!(r.opened.body_preview.unwrap().len() < body.len(), "{content_type}: read back as the live preview");
        assert_eq!(r.opened.body_size, stored.len(), "{content_type}: the bytes sent");
    }
}
