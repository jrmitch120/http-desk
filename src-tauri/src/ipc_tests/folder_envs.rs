//! Per-directory environment files (ADR-0004) over IPC: each request is sent and
//! previewed with the environments its own folder chain defines.

use serde_json::{json, Value};

use super::{capture_server, Harness};

/// The first request of the `.http` file at `path`, as the frontend sends it.
fn send_args(h: &Harness, path: &std::path::Path, environment: &str) -> Value {
    let path = path.to_string_lossy().to_string();
    let file = h.ok("read_http_file", json!({ "path": path }));
    json!({ "runId": path, "request": file["requests"][0], "filePath": path, "fileVariables": [], "environment": environment })
}

#[test]
fn requests_in_sibling_folders_send_with_their_own_folders_environment() {
    let h = Harness::new();
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let (users_server, users_received) = capture_server();
    let (billing_server, billing_received) = capture_server();
    std::fs::write(root.join("http-client.env.json"), json!({ "$shared": { "version": "v1" } }).to_string()).unwrap();
    for (dir, server) in [("users", &users_server), ("billing", &billing_server)] {
        std::fs::create_dir(root.join(dir)).unwrap();
        std::fs::write(root.join(dir).join("api.http"), "GET {{baseUrl}}/{{version}}/list\n").unwrap();
        std::fs::write(
            root.join(dir).join("http-client.env.json"),
            json!({ "dev": { "baseUrl": server } }).to_string(),
        )
        .unwrap();
    }
    h.ok("open_workspace", json!({ "path": root }));

    for (dir, server, received) in
        [("users", &users_server, &users_received), ("billing", &billing_server, &billing_received)]
    {
        let args = send_args(&h, &root.join(dir).join("api.http"), "dev");
        let shown = h.ok("preview_request", args.clone());
        assert_eq!(shown["url"], format!("{server}/v1/list"), "{dir} previews with its own dev");
        let sent = h.ok("send_request", args);
        assert_eq!(sent["status"], 200);
        let raw = received.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        assert!(raw.starts_with("GET /v1/list HTTP/1.1"), "{dir}: {raw}");
        assert_eq!(sent["warnings"], json!([]));
    }

    // The frontend gets each folder's environments, for picking a request's own.
    let folders = h.ok("load_folder_environments", json!({}));
    let dirs: Vec<_> = folders.as_array().unwrap().iter().map(|f| f["dir"].as_str().unwrap()).collect();
    assert_eq!(dirs, ["billing", "users"]);
    assert_eq!(folders[1]["set"]["environments"][0]["variables"][0]["value"], json!(users_server));
    assert_eq!(folders[1]["set"]["shared"][0]["name"], "version");
}

#[test]
fn an_environment_the_folder_doesnt_define_sends_with_no_environment_and_says_so() {
    let h = Harness::new();
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let (server, received) = capture_server();
    std::fs::create_dir_all(root.join("api/users")).unwrap();
    std::fs::create_dir(root.join("billing")).unwrap();
    let file = root.join("api/users/users.http");
    std::fs::write(&file, format!("GET {server}/users?v={{{{version}}}}\nX-Host: {{{{host}}}}\n")).unwrap();
    std::fs::write(root.join("http-client.env.json"), json!({ "$shared": { "version": "v1" } }).to_string()).unwrap();
    // `staging` exists, but only for billing: it's never borrowed.
    std::fs::write(root.join("billing/http-client.env.json"), json!({ "staging": { "host": "billing" } }).to_string())
        .unwrap();
    h.ok("open_workspace", json!({ "path": root }));

    let args = send_args(&h, &file, "staging");
    let warning = "Environment \"staging\" isn't defined for api/users/, so it's sent with no environment";
    let shown = h.ok("preview_request", args.clone());
    assert_eq!(shown["url"], format!("{server}/users?v=v1"), "$shared still applies");
    assert_eq!(shown["warnings"][0], warning);

    let sent = h.ok("send_request", args);
    received.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    assert_eq!(sent["warnings"], json!([warning, "Undefined variables: host"]));
}

#[test]
fn the_environments_modal_saves_the_auth_configurations_of_the_set_it_sends() {
    let h = Harness::new();
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    let env_file = root.join("http-client.env.json");
    let hand_written = json!({ "Type": "OAuth2", "Grant Type": "Password", "Username": "u", "X-Unknown": [1] });
    std::fs::write(
        &env_file,
        json!({ "dev": { "host": "h", "Security": { "Auth": { "legacy": hand_written, "old": { "Type": "OAuth2" } } } } })
            .to_string(),
    )
    .unwrap();
    h.ok("open_workspace", json!({ "path": root }));

    // As loaded: each configuration whole, keys HttpDesk doesn't know included.
    let mut set = h.ok("load_environments", json!({}));
    assert_eq!(
        set["environments"][0]["authConfigurations"],
        json!([{ "name": "legacy", "value": hand_written }, { "name": "old", "value": { "Type": "OAuth2" } }])
    );

    // The form's edits: one deleted, one created with its client secret as a Secret.
    let created = json!({
        "Type": "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://id.example/token",
        "Client ID": "my-client", "Client Secret": "{{clientSecret}}"
    });
    set["environments"][0]["authConfigurations"] =
        json!([{ "name": "legacy", "value": hand_written }, { "name": "api", "value": created }]);
    let secret = json!({ "name": "clientSecret", "value": "s3cr3t", "secret": true });
    set["environments"][0]["variables"].as_array_mut().unwrap().push(secret);
    h.ok("save_environments", json!({ "set": set }));

    let read =
        |path: &std::path::Path| -> Value { serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap() };
    assert_eq!(
        read(&env_file),
        json!({ "dev": { "host": "h", "Security": { "Auth": { "legacy": hand_written, "api": created } } } })
    );
    assert_eq!(read(&root.join("http-client.private.env.json")), json!({ "dev": { "clientSecret": "s3cr3t" } }));
}

/// #272 made a saved set's Auth configurations authoritative. The OpenAPI import saves the
/// root's set after merging its variables in, so it must carry them: both an environment
/// it adds variables to and one it doesn't touch keep their `Security.Auth` as written.
#[test]
fn an_openapi_import_keeps_the_auth_configurations_of_the_env_file_it_merges_into() {
    let h = Harness::new();
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    h.ok("open_workspace", json!({ "path": root }));
    let spec = root.join("spec.yaml");
    std::fs::write(
        &spec,
        "openapi: 3.0.3\ninfo: {title: Mini, version: '1'}\nservers: [{url: 'https://api.mini.dev'}]\npaths:\n  /ping:\n    get:\n      operationId: ping\n      responses: {'200': {description: ok}}\n",
    )
    .unwrap();
    let source = spec.to_string_lossy().to_string();
    h.ok("openapi_load", json!({ "source": source }));
    let generate = |dry_run: bool| {
        h.ok(
            "openapi_generate",
            json!({ "source": source, "options": { "operationIds": [], "grouping": "single", "baseUrlVariable": "baseUrl", "singleFileName": "api" },
                    "outputDir": root, "overwrite": true, "dryRun": dry_run }),
        )
    };
    // The environments the import writes to, so the file can have them already.
    let imported: Vec<String> = serde_json::from_value(generate(true)["environments"].clone()).unwrap();
    assert!(!imported.is_empty());

    let api = json!({ "Type": "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://id.example/token", "Client ID": "c", "X-Unknown": [1] });
    let security = json!({ "Auth": { "api": api, "note": "not a configuration" }, "Other": true });
    let mut file = serde_json::Map::new();
    file.insert("untouched".into(), json!({ "host": "h", "Security": security }));
    for name in &imported {
        file.insert(name.clone(), json!({ "mine": "kept", "Security": security }));
    }
    let env_file = root.join("http-client.env.json");
    std::fs::write(&env_file, Value::Object(file).to_string()).unwrap();
    let private_file = root.join("http-client.private.env.json");
    std::fs::write(
        &private_file,
        json!({ "untouched": { "secret": "s", "Security": { "Auth": { "p": {} } } } }).to_string(),
    )
    .unwrap();

    assert_eq!(generate(false)["written"], true);

    let read =
        |path: &std::path::Path| -> Value { serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap() };
    let saved = read(&env_file);
    assert_eq!(saved["untouched"], json!({ "host": "h", "Security": security }));
    for name in &imported {
        assert_eq!(saved[name]["Security"], security, "{name}");
        assert_eq!(saved[name]["mine"], "kept");
        assert_eq!(saved[name]["baseUrl"], "https://api.mini.dev", "the import did write to {name}");
    }
    assert_eq!(read(&private_file)["untouched"]["Security"], json!({ "Auth": { "p": {} } }));
}

/// #276: with the import's "Generate Auth configurations" choice on, the spec's `oauth2`
/// scheme is written to the shared file as the environment's `Security.Auth`, the client
/// secret's variable to the private file, and the request reads the configuration's token.
/// Without the choice (as the dialog sends it by default) none of that is written.
#[test]
fn an_openapi_import_writes_auth_configurations_only_when_the_choice_is_on() {
    let spec_text = "openapi: 3.0.3\ninfo: {title: Mini, version: '1'}\nservers: [{url: 'https://api.mini.dev'}]\npaths:\n  /ping:\n    get:\n      operationId: ping\n      security: [{machine: [ping]}]\n      responses: {'200': {description: ok}}\ncomponents:\n  securitySchemes:\n    machine:\n      type: oauth2\n      flows: {clientCredentials: {tokenUrl: 'https://id.mini.dev/token', scopes: {}}}\n";
    let import = |auth_configurations: Option<bool>| {
        let h = Harness::new();
        let ws = tempfile::tempdir().unwrap();
        let root = crate::paths::canonicalize(ws.path()).unwrap();
        h.ok("open_workspace", json!({ "path": root }));
        let spec = root.join("spec.yaml");
        std::fs::write(&spec, spec_text).unwrap();
        let source = spec.to_string_lossy().to_string();
        h.ok("openapi_load", json!({ "source": source }));
        let mut options = json!({ "operationIds": [], "grouping": "single", "baseUrlVariable": "baseUrl", "singleFileName": "api", "paramDescriptions": true });
        if let Some(on) = auth_configurations {
            options["authConfigurations"] = json!(on);
        }
        let report = h.ok(
            "openapi_generate",
            json!({ "source": source, "options": options, "outputDir": root, "overwrite": true, "dryRun": false }),
        );
        assert_eq!(report["written"], true);
        let read =
            |name: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(root.join(name)).unwrap()).unwrap() };
        let http = std::fs::read_to_string(root.join("api.http")).unwrap();
        (read("http-client.env.json"), read("http-client.private.env.json"), http, report["warnings"].clone())
    };

    let (shared, private, http, _) = import(Some(true));
    assert_eq!(
        shared["default"],
        json!({
            "baseUrl": "https://api.mini.dev",
            "clientId": "",
            "Security": { "Auth": { "machine": {
                "Type": "OAuth2",
                "Grant Type": "Client Credentials",
                "Token URL": "https://id.mini.dev/token",
                "Client ID": "{{clientId}}",
                "Client Secret": "{{clientSecret}}",
                "Scope": "ping"
            } } }
        })
    );
    assert_eq!(private["default"], json!({ "clientSecret": "" }));
    assert!(http.contains("Authorization: Bearer {{$auth.token(\"machine\")}}"), "{http}");

    for off in [None, Some(false)] {
        let (shared, private, http, warnings) = import(off);
        assert_eq!(shared["default"], json!({ "baseUrl": "https://api.mini.dev" }));
        assert_eq!(private["default"], json!({ "accessToken": "" }));
        assert!(http.contains("Authorization: Bearer {{accessToken}}"), "{http}");
        assert_eq!(warnings, json!([]));
    }
}

/// #88: the Environments modal loads and saves one folder's own pair (`dir`, relative to
/// the root). Saving a nested folder leaves the root's files untouched, keeps Secrets in
/// that folder's private file (git-ignored there), and isn't reported back as an
/// external change.
#[test]
fn saving_a_nested_folders_environments_leaves_the_root_alone_and_keeps_secrets_private() {
    use tauri::Listener;
    let h = Harness::new();
    let ws = tempfile::tempdir().unwrap();
    let root = crate::paths::canonicalize(ws.path()).unwrap();
    std::fs::create_dir(root.join(".git")).unwrap();
    // Ignores only the root's private file, so api's needs a rule of its own.
    std::fs::write(root.join(".gitignore"), "/http-client.private.env.json\n").unwrap();
    std::fs::create_dir_all(root.join("api/users")).unwrap();
    std::fs::write(root.join("http-client.env.json"), json!({ "dev": { "host": "root.dev" } }).to_string()).unwrap();
    std::fs::write(root.join("http-client.private.env.json"), json!({ "dev": { "token": "root-tok" } }).to_string())
        .unwrap();
    std::fs::write(root.join("api/http-client.env.json"), json!({ "dev": { "host": "api.dev" } }).to_string()).unwrap();
    let root_files = || {
        ["http-client.env.json", "http-client.private.env.json", ".gitignore"]
            .map(|f| std::fs::read_to_string(root.join(f)).unwrap_or_default())
    };
    h.ok("open_workspace", json!({ "path": root }));
    let before = root_files();

    let (tx, rx) = std::sync::mpsc::channel::<String>();
    h.webview.listen_any("workspace-changed", move |e| {
        let _ = tx.send(e.payload().to_string());
    });
    super::changed_paths(&rx, std::time::Duration::from_millis(600));

    // The folder's own pair, not what its requests get (no root token in it).
    let mut set = h.ok("load_environments", json!({ "dir": "api" }));
    assert_eq!(
        set["environments"][0]["variables"],
        json!([{ "name": "host", "value": "api.dev", "secret": false, "jsonType": "string" }])
    );
    set["environments"][0]["variables"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "name": "token", "value": "api-tok", "secret": true }));
    let report = h.ok("save_environments", json!({ "set": set, "dir": "api" }));
    // A folder without env files gets its first pair the same way ("Add environment files here…").
    let qa = json!({ "shared": [], "environments": [{ "name": "qa", "variables": [{ "name": "key", "value": "k", "secret": true }] }], "privateFileIgnored": null });
    h.ok("save_environments", json!({ "set": qa, "dir": "api/users" }));

    assert_eq!(root_files(), before, "the root's env files and .gitignore are untouched");
    let read =
        |rel: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(root.join(rel)).unwrap()).unwrap() };
    assert_eq!(read("api/http-client.env.json"), json!({ "dev": { "host": "api.dev" } }));
    assert_eq!(read("api/http-client.private.env.json"), json!({ "dev": { "token": "api-tok" } }));
    // No `"qa": {}` in a public file there: it would hide a farther folder's public qa.
    assert!(!root.join("api/users/http-client.env.json").exists());
    assert_eq!(read("api/users/http-client.private.env.json"), json!({ "qa": { "key": "k" } }));
    assert_eq!(report["gitignoreUpdated"], true);
    assert!(std::fs::read_to_string(root.join("api/.gitignore")).unwrap().contains("http-client.private.env.json"));
    for dir in ["api", "api/users"] {
        let set = h.ok("load_environments", json!({ "dir": dir }));
        assert_eq!(set["privateFileIgnored"], true, "{dir}'s private file is git-ignored");
    }

    let own = super::changed_paths(&rx, std::time::Duration::from_secs(2));
    assert!(!own.iter().any(|p| p.contains("env.json")), "own env file saves were reported: {own:?}");

    // Only folders inside the workspace.
    assert!(h.call("save_environments", json!({ "set": qa, "dir": "../outside" })).is_err());
    assert!(h.call("load_environments", json!({ "dir": "../outside" })).is_err());
}
