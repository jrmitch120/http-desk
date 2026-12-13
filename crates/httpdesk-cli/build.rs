//! Builds `httpdesk guide`'s text: the prose in `src/guide.md`, with each
//! `<!-- generated: … -->` line replaced by a table made from that table's single
//! source, so the guide always matches the program it comes with:
//!
//! - `directives`: the parser's `KNOWN_DIRECTIVES`, each with which editors read it
//!   (the portability `TABLE`) and what it does ([`DIRECTIVES`] below).
//!
//! Lines between `<!-- connected -->` and `<!-- end -->` are only for a Terminal whose
//! HttpDesk answers (the live commands); those between `<!-- not connected -->` and
//! `<!-- end -->` only for anywhere else. So there are two guides, `$OUT_DIR/guide.md`
//! and `$OUT_DIR/guide-connected.md`, which `src/guide.rs` compiles in.

use std::path::Path;

use httpdesk_text::parser::KNOWN_DIRECTIVES;
use httpdesk_text::portability::{Support, TABLE};

/// How to write each known directive and what it does. The build fails when the
/// parser knows a directive this doesn't describe, or this describes one it doesn't.
const DIRECTIVES: &[(&str, &str, &str)] = &[
    ("name", "# @name id", "Names the request for Request variables (`{{id.response…}}`). Unique per file."),
    ("no-redirect", "# @no-redirect", "Don't follow redirects."),
    ("no-log", "# @no-log", "Never recorded in HttpDesk's History. Use it on requests that carry credentials."),
    ("no-cookie-jar", "# @no-cookie-jar", "Don't send the Session's cookies or keep the ones that come back."),
    ("no-auto-encoding", "# @no-auto-encoding", "Send the URL as written, without encoding it."),
    ("timeout", "# @timeout 30", "How long to wait for the response: seconds, or `500 ms`, `2 m`."),
    ("connection-timeout", "# @connection-timeout 5", "How long to wait to connect, written as `@timeout`."),
    ("use-os-credentials", "# @use-os-credentials", "Rider signs in as the OS user. HttpDesk keeps the line and doesn't act on it."),
    ("note", "# @note", "VS Code asks for confirmation before sending. HttpDesk keeps the line and doesn't ask."),
    (
        "prompt",
        "# @prompt name [description]",
        "Asks the user for `{{name}}` when the request is sent; the answer is never written to disk. Good for one-off secrets such as an OTP.",
    ),
    (
        "httpdesk-disabled",
        "# @httpdesk-disabled query, headers",
        "Switches off a whole section (`query`, `headers` or both); see \"Switching things off\".",
    ),
    (
        "httpdesk-auth",
        "# @httpdesk-auth apikey header X-API-Key",
        "Shows that header (or `query` param) as an API key on HttpDesk's Auth tab; see \"Auth\".",
    ),
    ("param", "# @param name: text", "Help text for a query param; see \"Descriptions of params and headers\"."),
    ("header", "# @header Name: text", "Help text for a header; see \"Descriptions of params and headers\"."),
];

fn main() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let core = manifest.join("../httpdesk-core");
    let prose = read(&manifest.join("src/guide.md"));

    let mut guide = String::new();
    for line in prose.split_inclusive('\n') {
        match line.trim().strip_prefix("<!-- generated: ").and_then(|l| l.strip_suffix(" -->")) {
            Some("directives") => guide.push_str(&directives()),
            Some("dynamic variables") => {
                guide.push_str(&dynamic_variables(&read(&core.join("dynamic-variables.json"))))
            }
            Some("script api") => guide.push_str(&script_api(
                &read(&core.join("src/script/api.json")),
                &read(&core.join("src/script/prelude.js")),
            )),
            Some(other) => panic!("src/guide.md asks for a generated table `{other}` that build.rs doesn't make"),
            None => guide.push_str(line),
        }
    }
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).to_path_buf();
    std::fs::write(out.join("guide.md"), only(&guide, false)).unwrap();
    std::fs::write(out.join("guide-connected.md"), only(&guide, true)).unwrap();
}

/// The guide for a Terminal whose app answers (`connected`) or for anywhere else: the
/// lines marked for the other dropped, and the marks with them.
fn only(guide: &str, connected: bool) -> String {
    let mut kept = String::new();
    // Whether the lines here are for `connected`; none outside a marked part.
    let mut part: Option<bool> = None;
    for line in guide.split_inclusive('\n') {
        match line.trim() {
            "<!-- connected -->" => part = Some(true),
            "<!-- not connected -->" => part = Some(false),
            "<!-- end -->" => {
                assert!(part.is_some(), "src/guide.md has an `<!-- end -->` that ends nothing");
                part = None
            }
            _ if part.is_none_or(|part| part == connected) => kept.push_str(line),
            _ => {}
        }
    }
    assert!(part.is_none(), "src/guide.md has a connected or not-connected part with no `<!-- end -->`");
    kept
}

/// The file at `path`, rebuilding the guide when it changes.
fn read(path: &Path) -> String {
    println!("cargo:rerun-if-changed={}", path.display());
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// Text for a Markdown table cell: a `|` would end the cell.
fn cell(text: &str) -> String {
    text.replace('|', "\\|")
}

/// Every dynamic variable, as `dynamic-variables.json` lists it: how to write it, with
/// its arguments, and what it gives.
fn dynamic_variables(json: &str) -> String {
    let listed: serde_json::Value = serde_json::from_str(json).expect("dynamic-variables.json");
    let mut table = String::from("| Variable | Gives |\n|---|---|\n");
    for v in listed["variables"].as_array().expect("variables") {
        let (name, args) = (v["name"].as_str().unwrap(), v["args"].as_str().unwrap());
        // `$env.` takes a name straight after it, `$random.integer` its arguments in parentheses.
        let written = if args.is_empty() || name.ends_with('.') || args.starts_with('(') {
            format!("{name}{args}")
        } else {
            format!("{name} {args}")
        };
        table.push_str(&format!("| `{{{{{}}}}}` | {} |\n", cell(&written), cell(v["description"].as_str().unwrap())));
    }
    table.push_str("\nArguments in `[ ]` are optional; the others are required.\n");
    table
}

/// The script API `api.json` lists, then everything the prelude throws "isn't
/// supported in HttpDesk" for: a function (`unsupported`), every member of an object
/// (`unsupportedNamespace`), any member of a partly supported object beyond those
/// listed (`partlySupported`), and the uses it names itself (`UnsupportedApiError`).
fn script_api(json: &str, prelude: &str) -> String {
    let listed: serde_json::Value = serde_json::from_str(json).expect("api.json");
    let mut table = String::from("| API | |\n|---|---|\n");
    for e in listed.as_array().expect("api.json is a list") {
        let (name, detail, info) =
            (e["name"].as_str().unwrap(), e["detail"].as_str().unwrap(), e["info"].as_str().unwrap());
        let row = if detail.starts_with('(') {
            format!("| `{name}{detail}` | {} |\n", cell(info))
        } else {
            format!("| `{name}` | `{}`: {} |\n", cell(detail), cell(info))
        };
        table.push_str(&row);
    }

    let called = |call: &str| -> Vec<&str> {
        let call = format!("{call}(\"");
        let mut names: Vec<&str> = Vec::new();
        for (at, _) in prelude.match_indices(&call) {
            let rest = &prelude[at + call.len()..];
            let name = &rest[..rest.find('"').expect("a closing quote")];
            if !names.contains(&name) {
                names.push(name);
            }
        }
        names
    };
    let quoted = |names: &[&str]| names.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
    let functions = called("unsupported");
    let partly = called("partlySupported");
    // A namespace that is also partly supported (`request`, outside a pre-request
    // script) is covered by the partly supported line and the prose.
    let namespaces: Vec<&str> = called("unsupportedNamespace").into_iter().filter(|n| !partly.contains(n)).collect();
    let uses = called("UnsupportedApiError");
    assert!(
        !functions.is_empty() && !namespaces.is_empty() && !partly.is_empty(),
        "prelude.js: no unsupported APIs found"
    );

    table.push_str("\nAnything else throws \"… isn't supported in HttpDesk\". Don't use it:\n\n");
    table.push_str(&format!("- {}\n", quoted(&functions)));
    table.push_str(&format!("- every member of {}\n", quoted(&namespaces)));
    table.push_str(&format!("- any other member of {}\n", quoted(&partly)));
    for u in uses {
        let (api, how) = u.split_once(' ').unwrap_or((u, ""));
        table.push_str(&format!("- `{api}` {how}\n"));
    }
    table
}

/// The known directives: how to write each, which editors read it, what it does.
fn directives() -> String {
    for (name, ..) in DIRECTIVES {
        assert!(KNOWN_DIRECTIVES.contains(name), "build.rs describes @{name}, which the parser doesn't know");
    }
    let mut table = String::from("| Directive | Rider / VS Code | Effect |\n|---|---|---|\n");
    for name in KNOWN_DIRECTIVES {
        let (_, usage, effect) = DIRECTIVES.iter().find(|(n, ..)| n == name).unwrap_or_else(|| {
            panic!("the parser knows @{name}: say how to write it and what it does in build.rs's DIRECTIVES")
        });
        let label = format!("# @{name}");
        let row = TABLE
            .iter()
            .find(|r| r.label.split(", ").any(|l| l == label))
            .unwrap_or_else(|| panic!("the portability TABLE has no row for {label}"));
        let read_by = match row.support {
            Support::Portable => "both",
            Support::JetbrainsOnly => "Rider only",
            Support::VscodeOnly => "VS Code only",
            Support::HttpdeskOnly => "neither (HttpDesk's own)",
        };
        table.push_str(&format!("| `{usage}` | {read_by} | {effect} |\n"));
    }
    table
}
