//! `httpdesk check --env <name>`: Undefined variables, Circular references and duplicate
//! `# @name`s, for one environment, resolved as a send resolves them.

use crate::support::Workspace;

#[test]
fn each_undefined_variable_is_an_error_at_its_line_and_column() {
    let ws = Workspace::fixture("environments");
    let run = ws.httpdesk(&["check", "--env", "dev", "undefined.http"]);
    assert_eq!(
        run.lines(),
        [
            "undefined.http:4:27: error undefined-variable: {{region}} is undefined in environment dev",
            "undefined.http:6:10: error undefined-variable: {{trace}} is undefined in environment dev",
            "undefined.http:9:20: error undefined-variable: {{bookId}} is undefined in environment dev",
        ]
    );
    assert_eq!(run.code, 1);
}
