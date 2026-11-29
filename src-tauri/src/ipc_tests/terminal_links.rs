//! A link in Terminal output (#257): `open_terminal_link` opens `http` and `https`
//! URLs in the browser and nothing else. The test app has no opener plugin, so
//! what would be opened is recorded instead.

use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::Manager;

use super::Harness;

/// Records the URLs the browser is asked to open, instead of opening them.
fn recording_browser(h: &Harness) -> Arc<Mutex<Vec<String>>> {
    let opened = Arc::new(Mutex::new(Vec::new()));
    let record = opened.clone();
    h.app.state::<crate::AppState>().browser.replace(move |url| {
        record.lock().unwrap().push(url.to_string());
        Ok(())
    });
    opened
}

#[test]
fn an_http_or_https_link_is_opened_in_the_browser_as_written() {
    let h = Harness::new();
    let opened = recording_browser(&h);
    let urls = [
        "https://claude.ai/oauth/authorize?code=true&client_id=9d1c&scope=user%3Aprofile#start",
        "http://localhost:3000/pets",
        "HTTPS://Example.com/",
    ];

    for url in urls {
        h.ok("open_terminal_link", json!({ "url": url }));
    }

    assert_eq!(*opened.lock().unwrap(), urls);
}

#[test]
fn a_link_of_any_other_kind_is_refused_and_nothing_is_opened() {
    let h = Harness::new();
    let opened = recording_browser(&h);

    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "vscode://file/etc/passwd",
        "slack://open",
        "mailto:someone@example.com",
        "data:text/html,<script>alert(1)</script>",
        "ftp://example.com/file",
        "/etc/passwd",
        "C:\\Windows\\System32\\calc.exe",
        "example.com",
        "",
        // Looks like http(s) without being a web address.
        "https:",
        "https:/example.com",
        "https:///etc/passwd",
        "httpsx://example.com",
        " https://example.com",
        "file:///etc/passwd#https://example.com",
        "https://example.com/a b",
        "https://example.com/\nfile:///etc/passwd",
    ] {
        let error = h.call("open_terminal_link", json!({ "url": url })).unwrap_err();
        assert_eq!(error, json!("Only http and https links can be opened from a Terminal"), "{url:?}");
    }

    assert!(opened.lock().unwrap().is_empty(), "{:?}", opened.lock().unwrap());
}

#[test]
fn a_link_the_browser_cannot_open_says_why() {
    let h = Harness::new();
    h.app.state::<crate::AppState>().browser.replace(|_| Err("No application knows how to open the URL".into()));

    let error = h.call("open_terminal_link", json!({ "url": "https://example.com" })).unwrap_err();

    assert_eq!(error, json!("No application knows how to open the URL"));
}
