//! The core's reference check (`references::reference_problems`, what `httpdesk check`
//! reports) against the cases in `fixtures/reference-cases.json`, which
//! `src/lib/referenceParity.test.ts` also runs the page's check through (the Problems
//! panel's list): if either drifts from the expected answers, its side fails.

use std::collections::HashMap;

use httpdesk_core::references::{reference_problems, Outside};
use serde::Deserialize;

#[derive(Deserialize)]
struct Cases {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    case: String,
    /// The file's text, line by line.
    lines: Vec<String>,
    /// The environment the file's folder gets.
    #[serde(default)]
    environment: HashMap<String, String>,
    /// The names of the Global variables that are set.
    #[serde(default)]
    globals: Vec<String>,
    /// What the core and the page both report: line, column, message.
    problems: Vec<(usize, usize, String)>,
    /// What the core reports besides.
    #[serde(default)]
    core_only: Vec<(usize, usize, String)>,
}

#[test]
fn the_core_reference_check_gives_the_shared_answers() {
    let text =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/reference-cases.json")).unwrap();
    let cases: Cases = serde_json::from_str(&text).unwrap();
    assert!(!cases.cases.is_empty());
    for c in cases.cases {
        let file = httpdesk_core::parse(&(c.lines.join("\n") + "\n"));
        let outside =
            Outside { environment: c.environment, globals: c.globals.into_iter().collect(), ..Default::default() };
        let found: Vec<(usize, usize, String)> =
            reference_problems(&file, &outside).iter().map(|p| (p.line, p.column, p.message())).collect();
        let mut expected: Vec<_> = c.problems.into_iter().chain(c.core_only).collect();
        expected.sort();
        assert_eq!(found, expected, "{}", c.case);
    }
}
