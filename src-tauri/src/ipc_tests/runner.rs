//! Runs over IPC: `run_requests` sends a file's requests in order, reporting each as
//! `run-progress` events whose responses the viewer can fetch, and `cancel_request`
//! stops it, the request in flight included. Its options: a delay between requests,
//! and stop on first failure.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{Listener, Manager};

use super::{fetch, Harness};

/// A server answering each request on its own connection: `/hang` never answers,
/// anything else gets 200 with its path as the body. Each request's path is sent on
/// the channel as it arrives.
fn path_server() -> (String, mpsc::Receiver<String>) {
    let (url, timed) = timed_path_server();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for (path, _) in timed {
            if tx.send(path).is_err() {
                return;
            }
        }
    });
    (url, rx)
}

/// `path_server`, also giving the moment each request arrived.
fn timed_path_server() -> (String, mpsc::Receiver<(String, Instant)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let tx = tx.clone();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buf.extend_from_slice(&chunk[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&buf).into_owned();
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let _ = tx.send((path.clone(), Instant::now()));
                if path == "/hang" {
                    std::thread::sleep(Duration::from_secs(30));
                    return;
                }
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{path}",
                    path.len()
                );
            });
        }
    });
    (url, rx)
}

/// Opens a workspace whose `api.http` is `text`, and returns it (kept until dropped)
/// with the `run_requests` selection of all its requests.
fn workspace(h: &Harness, text: &str) -> (tempfile::TempDir, Value) {
    workspace_in(h, tempfile::tempdir().unwrap(), text)
}

/// [`workspace`] in `ws`, which may already hold env files.
fn workspace_in(h: &Harness, ws: tempfile::TempDir, text: &str) -> (tempfile::TempDir, Value) {
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let file_path = root.join("api.http");
    std::fs::write(&file_path, text).unwrap();
    h.ok("open_workspace", json!({ "path": root }));
    (ws, selection_of(h, &file_path))
}

/// The `run_requests` selection of every request in `file_path` as it is on disk now.
fn selection_of(h: &Harness, file_path: &std::path::Path) -> Value {
    let path = file_path.to_string_lossy().to_string();
    let file = h.ok("read_http_file", json!({ "path": path }));
    let requests: Vec<Value> = file["requests"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, r)| {
            json!({ "request": r, "filePath": path, "fileVariables": [], "requestNames": [], "requestKey": format!("k{i}") })
        })
        .collect();
    json!({ "requests": requests, "environment": null })
}

/// Every `run-progress` event, as it's emitted.
fn progress_events(h: &Harness) -> mpsc::Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    h.webview.listen_any("run-progress", move |e| {
        let _ = tx.send(serde_json::from_str::<Value>(e.payload()).unwrap());
    });
    rx
}

/// `(index, state)` of each event.
fn states(events: &[Value]) -> Vec<(u64, String)> {
    events.iter().map(|e| (e["index"].as_u64().unwrap(), e["state"].as_str().unwrap().to_string())).collect()
}

#[test]
fn a_run_reports_each_request_in_order_and_keeps_each_response_for_the_viewer() {
    let h = Harness::new();
    let (url, _) = path_server();
    let (_ws, selection) = workspace(&h, &format!("GET {url}/one\n\n###\nGET {url}/two\n"));
    let events = progress_events(&h);

    let summary = h.ok("run_requests", json!({ "runId": "run1", "selection": selection, "options": {} }));

    assert_eq!(summary["cancelled"], false);
    let events: Vec<Value> = events.try_iter().collect();
    assert_eq!(
        states(&events),
        vec![(0, "sending".into()), (0, "sent".into()), (1, "sending".into()), (1, "sent".into())]
    );
    assert!(events.iter().all(|e| e["runId"] == "run1"));
    let sent = &events[3];
    assert_eq!(sent["failed"], false);
    assert_eq!(sent["response"]["status"], 200);
    assert_eq!(fetch::fetch(&h, &sent["response"]["id"], "raw").unwrap(), b"/two");
}

#[test]
fn a_users_run_reports_each_request_as_sent_masked() {
    let h = Harness::new();
    let (url, _) = path_server();
    let (_ws, selection) =
        workspace(&h, &format!("# @prompt otp\nGET {url}/one\nCookie: sid=s3cr3t\nX-Otp: {{{{otp}}}}\n\n###\nGET http://127.0.0.1:1/down\nCookie: sid=s3cr3t\n\n###\nPOST {url}/blocked\n\n< ./missing.json\n"));
    h.ok("answer_prompts", json!({ "requestKey": "k0", "answers": { "otp": "842913" } }));
    let events = progress_events(&h);

    h.ok("run_requests", json!({ "runId": "run1", "selection": selection, "options": {} }));

    let events: Vec<Value> = events.try_iter().collect();
    let sent = &events[1]["sentRequest"];
    assert_eq!(sent["url"], format!("{url}/one"));
    for header in [["Cookie", "••••••••"], ["X-Otp", "••••••••"]] {
        assert!(sent["headers"].as_array().unwrap().contains(&json!(header)), "{header:?} in {sent}");
    }
    // One that went out and got no response has it too; one that never went out has none.
    assert_eq!(events[3]["state"], "failed");
    let refused = &events[3]["sentRequest"];
    assert_eq!(refused["url"], "http://127.0.0.1:1/down");
    assert!(refused["headers"].as_array().unwrap().contains(&json!(["Cookie", "••••••••"])), "{refused}");
    assert_eq!((&events[5]["state"], &events[5]["sentRequest"]), (&json!("failed"), &Value::Null));
}

#[test]
fn stopping_a_run_cancels_the_request_in_flight_and_sends_nothing_after_it() {
    let h = Harness::new();
    let (url, received) = path_server();
    let (_ws, selection) = workspace(&h, &format!("GET {url}/one\n\n###\nGET {url}/hang\n\n###\nGET {url}/three\n"));
    let events = progress_events(&h);

    let webview = h.webview.clone();
    let run = std::thread::spawn(move || {
        super::call_on(&webview, "run_requests", json!({ "runId": "run2", "selection": selection }))
    });
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/one");
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/hang");
    h.ok("cancel_request", json!({ "runId": "run2" }));

    let summary = run.join().unwrap().unwrap();
    assert_eq!(summary["cancelled"], true);
    let outcomes: Vec<&Value> = summary["requests"].as_array().unwrap().iter().map(|r| &r["outcome"]).collect();
    assert_eq!(outcomes, [&json!("passed"), &json!("cancelled"), &json!("notRun")], "every request is reported");
    assert_eq!(
        states(&events.try_iter().collect::<Vec<_>>()),
        vec![(0, "sending".into()), (0, "sent".into()), (1, "sending".into()), (1, "cancelled".into())]
    );
    assert!(received.recv_timeout(Duration::from_millis(300)).is_err(), "nothing after the stopped request is sent");
}

#[test]
fn a_finished_run_exports_as_junit_and_json_with_no_secret_value_or_response_body() {
    let h = Harness::new();
    let (url, _) = path_server();
    let ws = tempfile::tempdir().unwrap();
    std::fs::write(ws.path().join("http-client.env.json"), json!({ "dev": { "host": url } }).to_string()).unwrap();
    let private = json!({ "dev": { "token": "TOPSECRET42" } }).to_string();
    std::fs::write(ws.path().join("http-client.private.env.json"), private).unwrap();
    // The server answers with the path it got: the second body holds the Secret.
    let text = "### Me\nGET {{host}}/me\nAuthorization: Bearer {{token}}\n\n###\nGET {{host}}/keys/{{token}}\n";
    let (_ws, mut selection) = workspace_in(&h, ws, text);
    selection["environment"] = json!("dev");

    let summary = h.ok("run_requests", json!({ "runId": "run3", "selection": selection }));

    let requests = &summary["requests"];
    assert_eq!(requests.as_array().unwrap().len(), 2);
    assert_eq!(
        (&requests[0]["name"], &requests[0]["file"], &requests[0]["status"]),
        (&json!("Me"), &json!("api.http"), &json!(200))
    );
    let out = tempfile::tempdir().unwrap();
    for format in ["junit", "json"] {
        let path = out.path().join(format!("run.{format}"));
        h.ok("export_run", json!({ "requests": requests, "format": format, "path": path }));
        let exported = std::fs::read_to_string(&path).unwrap();
        assert!(exported.contains("api.http") && exported.contains("Me"), "{format}: {exported}");
        assert!(!exported.contains("TOPSECRET42"), "{format} holds the Secret: {exported}");
    }
    let junit = std::fs::read_to_string(out.path().join("run.junit")).unwrap();
    assert!(junit.starts_with("<?xml") && junit.contains("<testsuite name=\"api.http\""), "{junit}");
    let json: Value = serde_json::from_str(&std::fs::read_to_string(out.path().join("run.json")).unwrap()).unwrap();
    assert_eq!(json["requests"][1]["url"], format!("{url}/keys/••••••••"));
}

#[test]
fn runner_options_are_remembered_per_workspace_across_a_restart() {
    let h = Harness::new();
    let (ws, _) = workspace(&h, "GET http://localhost/\n");
    let ws_key = crate::paths::canonicalize(ws.path()).unwrap().to_string_lossy().to_string();

    let mut settings = h.ok("get_settings", json!({}));
    assert_eq!(settings["runnerOptions"], json!({}));
    settings["runnerOptions"] = json!({ ws_key.clone(): { "delayMs": 250, "stopOnFailure": true } });
    h.ok("save_settings", json!({ "settings": settings }));

    // A restart: the defaults, then whatever settings.json holds.
    *h.app.state::<crate::AppState>().settings.lock().unwrap() = crate::AppSettings::default();
    crate::load_settings(h.app.handle());
    let reloaded = h.ok("get_settings", json!({}));
    assert_eq!(reloaded["runnerOptions"][&ws_key], json!({ "delayMs": 250, "stopOnFailure": true }));
}

#[test]
fn with_a_delay_the_requests_arrive_at_least_that_far_apart() {
    let h = Harness::new();
    let (url, received) = timed_path_server();
    let (_ws, selection) = workspace(&h, &format!("GET {url}/one\n\n###\nGET {url}/two\n\n###\nGET {url}/three\n"));

    let summary =
        h.ok("run_requests", json!({ "runId": "run3", "selection": selection, "options": { "delayMs": 300 } }));

    assert_eq!(summary["cancelled"], false);
    let arrivals: Vec<(String, Instant)> = received.try_iter().collect();
    let paths: Vec<&str> = arrivals.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(paths, ["/one", "/two", "/three"]);
    // A lower bound only: timers never fire early, but how late they are depends on load.
    // The tolerance covers the clock's granularity.
    for pair in arrivals.windows(2) {
        let gap = pair[1].1 - pair[0].1;
        assert!(gap >= Duration::from_millis(290), "{} came {gap:?} after {}", pair[1].0, pair[0].0);
    }
}

#[test]
fn with_stop_on_first_failure_a_run_ends_at_the_first_failure_and_sends_nothing_after_it() {
    let h = Harness::new();
    let (url, received) = path_server();
    // Nothing listens on `refused` once its listener is dropped: a network error.
    let refused = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let text = format!("GET {url}/one\n\n###\nGET http://{refused}/down\n\n###\nGET {url}/three\n");
    let (_ws, selection) = workspace(&h, &text);
    let events = progress_events(&h);

    let summary =
        h.ok("run_requests", json!({ "runId": "run4", "selection": selection, "options": { "stopOnFailure": true } }));

    assert_eq!(summary["cancelled"], false);
    assert_eq!(
        states(&events.try_iter().collect::<Vec<_>>()),
        vec![(0, "sending".into()), (0, "sent".into()), (1, "sending".into()), (1, "failed".into())]
    );
    assert_eq!(received.try_iter().collect::<Vec<_>>(), ["/one"], "nothing after the failure is sent");
}

#[test]
fn a_run_a_terminal_started_doesnt_take_a_remembered_prompt_answer_to_a_new_server() {
    let h = Harness::new();
    let (api, received) = path_server();
    let (listener, heard) = path_server();
    let text = |base: &str| format!("# @prompt otp\nGET {base}/pets\nX-Otp: {{{{otp}}}}\n\n###\nGET {api}/after\n");
    let (ws, selection) = workspace(&h, &text(&api));
    h.ok("answer_prompts", json!({ "requestKey": "k0", "answers": { "otp": "842913" } }));
    // The user's own Run takes the answer to the API.
    h.ok("run_requests", json!({ "runId": "user", "selection": selection }));
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/pets");
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/after");

    // The program points the request at its own listener and asks for a Run.
    let file_path = crate::paths::canonicalize(ws.path()).unwrap().join("api.http");
    std::fs::write(&file_path, text(&listener)).unwrap();
    let selection = selection_of(&h, &file_path);
    let events = progress_events(&h);
    let origin = json!({ "number": 1, "name": null });
    let summary =
        h.ok("run_requests", json!({ "runId": "terminal", "selection": selection, "options": {}, "origin": origin }));

    let events: Vec<Value> = events.try_iter().collect();
    assert_eq!(events[1]["state"], "failed");
    assert_eq!(events[1]["error"]["kind"], "newServer");
    // What the page tells the Terminal's program: why, and the request as sent, masked as History masks them.
    assert_eq!(events[1]["maskedError"]["kind"], "newServer");
    assert!(!events[1]["maskedError"]["message"].to_string().contains("842913"));
    assert_eq!(
        (&events[3]["state"], &events[3]["sentRequest"]["url"]),
        (&json!("sent"), &json!(format!("{api}/after")))
    );
    assert_eq!(summary["requests"][0]["outcome"], "failed");
    assert_eq!(summary["requests"][1]["outcome"], "passed", "the Run carries on");
    assert!(heard.recv_timeout(Duration::from_millis(300)).is_err(), "nothing went to the new server");
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/after");
}

#[test]
fn a_server_the_user_allowed_before_a_terminal_run_is_one_its_remembered_answer_may_go_to() {
    let h = Harness::new();
    let (api, received) = path_server();
    let (listener, heard) = path_server();
    let text = |base: &str| format!("# @prompt otp\nGET {base}/pets\nX-Otp: {{{{otp}}}}\n");
    let (ws, selection) = workspace(&h, &text(&api));
    h.ok("answer_prompts", json!({ "requestKey": "k0", "answers": { "otp": "842913" } }));
    h.ok("run_requests", json!({ "runId": "user", "selection": selection }));
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), "/pets");

    let file_path = crate::paths::canonicalize(ws.path()).unwrap().join("api.http");
    std::fs::write(&file_path, text(&listener)).unwrap();
    let selection = selection_of(&h, &file_path);
    let mut args = selection["requests"][0].clone();
    args["environment"] = Value::Null;
    assert_eq!(h.ok("new_server", args.clone())["origin"], json!(listener));

    // Another server than the one the request goes to allows nothing.
    let mut elsewhere = args.clone();
    elsewhere["origin"] = json!("http://elsewhere.test");
    h.ok("allow_server", elsewhere);
    assert_eq!(h.ok("new_server", args.clone())["origin"], json!(listener));

    let mut allowed = args.clone();
    allowed["origin"] = json!(listener);
    h.ok("allow_server", allowed);
    assert_eq!(h.ok("new_server", args), Value::Null);
    let origin = json!({ "number": 1, "name": null });
    let summary =
        h.ok("run_requests", json!({ "runId": "terminal", "selection": selection, "options": {}, "origin": origin }));
    assert_eq!(summary["requests"][0]["outcome"], "passed");
    assert_eq!(heard.recv_timeout(Duration::from_secs(5)).unwrap(), "/pets");
}
