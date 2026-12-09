//! `httpdesk guide`: HttpDesk's syntax for agents, printed by the installed program.

use crate::support::Workspace;

#[test]
fn guide_prints_the_guide_and_exits_0_without_the_app() {
    let ws = Workspace::new();
    let run = ws.httpdesk(&["guide"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    assert!(run.stdout.starts_with("# Writing .http files for HttpDesk"), "{}", run.stdout);
    assert!(run.stderr.is_empty(), "{}", run.stderr);
}

#[test]
fn guide_says_to_run_check_and_that_it_cannot_send() {
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    assert!(guide.contains("Run `httpdesk check`"), "{guide}");
    assert!(guide.contains("can't send requests from here"), "{guide}");
}

#[test]
fn guide_lists_every_directive_the_parser_knows() {
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    let known = httpdesk_core::parser::KNOWN_DIRECTIVES;
    assert!(known.len() > 10);
    for name in known {
        assert!(guide.contains(&format!("| `# @{name}")), "no row for @{name} in the guide's directives:\n{guide}");
    }
}

/// The guide's ```http examples, unindented.
fn http_examples(guide: &str) -> Vec<String> {
    let mut examples = Vec::new();
    let mut current: Option<(usize, String)> = None;
    for line in guide.lines() {
        let fence = line.trim_start();
        match &mut current {
            None if fence == "```http" => current = Some((line.len() - fence.len(), String::new())),
            Some(_) if fence == "```" => examples.push(current.take().unwrap().1),
            Some((indent, text)) => {
                text.push_str(line.get(*indent..).unwrap_or(""));
                text.push('\n');
            }
            None => {}
        }
    }
    examples
}

#[test]
fn guide_examples_parse_with_no_problems() {
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    let examples = http_examples(&guide);
    assert!(examples.len() >= 8, "{examples:#?}");
    for example in examples {
        let parsed = httpdesk_core::parse_with_problems(&example);
        assert_eq!(parsed.problems, [], "{example}");
        assert!(!parsed.file.requests.is_empty(), "{example}");
    }
}

/// Each `#~` line of the guide's examples reads as a switched-off item: not as a
/// comment, an unrecognised line or text that is sent.
#[test]
fn guide_switched_off_examples_read_as_switched_off_items() {
    use httpdesk_core::BodyMode;
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    let mut switched_off = 0;
    for example in http_examples(&guide) {
        for req in httpdesk_core::parse(&example).requests {
            let source = req.raw.clone().unwrap_or_default();
            let off: Vec<&str> = source.lines().map(str::trim).filter(|l| l.starts_with("#~")).collect();
            if off.is_empty() {
                continue;
            }
            switched_off += off.len();
            let items_off = req.query.items.iter().chain(&req.headers.items).filter(|i| !i.enabled).count();
            assert!(
                items_off > 0 || !req.auth.enabled || !req.body.enabled || req.body.text.contains("#~"),
                "nothing switched off in {}: {req:#?}",
                req.name
            );
            for line in off {
                let read_as_text = |t: &str| t.lines().any(|l| l.trim() == line);
                assert!(
                    !req.comments.iter().any(|c| read_as_text(&format!("#{c}"))),
                    "{line} is a comment in {}",
                    req.name
                );
                assert!(
                    !req.extra_lines.iter().any(|x| read_as_text(&x.text)),
                    "{line} is unrecognised in {}",
                    req.name
                );
                // A body holds switched-off form fields and multipart parts as `#~` lines; any other body sends them.
                if req.body.enabled && read_as_text(&req.body.text) {
                    assert!(
                        matches!(req.body.mode, BodyMode::FormUrlEncoded | BodyMode::Multipart),
                        "{line} is sent in {}'s body",
                        req.name
                    );
                }
            }
        }
    }
    assert!(switched_off >= 10, "{switched_off} switched-off lines");
}

/// The core's list of dynamic variables, which autocomplete and the README read too.
fn dynamic_variables() -> Vec<(String, String)> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../httpdesk-core/dynamic-variables.json");
    let listed: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let variables = listed["variables"].as_array().unwrap();
    variables.iter().map(|v| (v["name"].as_str().unwrap().into(), v["args"].as_str().unwrap().into())).collect()
}

#[test]
fn guide_lists_every_dynamic_variable_with_its_arguments() {
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    let variables = dynamic_variables();
    assert!(variables.len() > 15);
    for (name, args) in variables {
        let row = guide.lines().find(|l| l.starts_with(&format!("| `{{{{{name}")));
        let row = row.unwrap_or_else(|| panic!("no row for {name} in the guide's dynamic variables:\n{guide}"));
        assert!(row.contains(&args), "{name}'s row doesn't show its arguments {args}: {row}");
    }
}

/// The script API the Scripts editor completes (`script/api.json`), and every name the
/// prelude throws "isn't supported in HttpDesk" for.
fn script_api() -> (Vec<String>, Vec<String>) {
    let core = concat!(env!("CARGO_MANIFEST_DIR"), "/../httpdesk-core/src/script/");
    let listed: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(format!("{core}api.json")).unwrap()).unwrap();
    let supported = listed.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect();
    let prelude = std::fs::read_to_string(format!("{core}prelude.js")).unwrap();
    let mut unsupported = Vec::new();
    for call in ["unsupported(\"", "unsupportedNamespace(\"", "partlySupported(\"", "UnsupportedApiError(\""] {
        for (at, _) in prelude.match_indices(call) {
            let rest = &prelude[at + call.len()..];
            unsupported.push(rest[..rest.find('"').unwrap()].to_string());
        }
    }
    (supported, unsupported)
}

#[test]
fn guide_lists_the_script_api_and_what_isnt_supported() {
    let guide = Workspace::new().httpdesk(&["guide"]).stdout;
    let (supported, unsupported) = script_api();
    assert!(supported.len() > 10 && unsupported.len() > 5, "{supported:?} {unsupported:?}");
    for name in supported {
        assert!(guide.contains(&format!("| `{name}")), "no row for {name} in the guide's script API:\n{guide}");
    }
    let throws = guide.split("isn't supported in HttpDesk").nth(1).expect("the guide names the error");
    for name in unsupported {
        // An API text such as "request.variables.set with an array (iterations)" names it first.
        let api = name.split(' ').next().unwrap();
        assert!(throws.contains(&format!("`{api}")), "the guide doesn't say {name} throws:\n{throws}");
    }
}
