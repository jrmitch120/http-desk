//! The lossless contract editing the text relies on: any text, parsed and
//! re-rendered, is byte-identical.

use std::path::{Path, PathBuf};

use httpdesk_core::*;

/// Every `.http` file in the repository (git-ignored paths such as `target/` skipped).
fn fixture_files() -> Vec<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut files: Vec<PathBuf> = ignore::Walk::new(&root)
        .filter_map(Result::ok)
        .map(|e| e.into_path())
        .filter(|p| p.extension().is_some_and(|e| e == "http"))
        .collect();
    files.sort();
    assert!(files.len() >= 6, "found only {files:?}");
    files
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn every_fixture_file_saves_back_byte_for_byte() {
    for path in fixture_files() {
        let text = read(&path);
        assert_eq!(serialize(&parse(&text)), text, "{}", path.display());
    }
}

#[test]
fn every_fixture_file_parsed_with_problems_is_the_plain_parse() {
    for path in fixture_files() {
        let text = read(&path);
        assert_eq!(parse_with_problems(&text).file, parse(&text), "{}", path.display());
    }
}

/// Files with problems on purpose sit in a folder named `problems`, at any depth below
/// the repository (the CLI's `problems` fixture workspace has folders of its own).
fn has_problems_on_purpose(path: &Path) -> bool {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let within = path.strip_prefix(&root).unwrap_or(path);
    within.parent().is_some_and(|d| d.components().any(|c| c.as_os_str() == "problems"))
}

#[test]
fn well_formed_fixture_files_have_no_problems() {
    for path in fixture_files().iter().filter(|p| !has_problems_on_purpose(p)) {
        assert_eq!(parse_with_problems(&read(path)).problems, [], "{}", path.display());
    }
}

// ---------------------------------------------------------------- any text

use proptest::prelude::*;

/// A line of `.http`-shaped text: well-formed pieces, broken request lines,
/// stray headers, unclosed `{% %}` blocks, `#~` lines, and arbitrary text.
fn line() -> impl Strategy<Value = String> {
    let shaped = prop::sample::select(vec![
        "###",
        "### Named",
        "#### four",
        "GET https://x/{{a}}?q=1&b",
        "POST {{host}}/p HTTP/1.1",
        "get https://lower",
        "FOO",
        "not a request line",
        "GET https://x has spaces HTTP/1.1",
        "    ?x=1",
        "  &y=2",
        "Accept: */*",
        "Content-Type: application/json",
        "Content-Type: multipart/form-data; boundary=b",
        "Authorization: Basic dXNlcjpwYXNz",
        "Authorization: Bearer t",
        "X-API-Key: k",
        "Name : spaced",
        "# comment",
        "// comment",
        "#",
        "# @name foo",
        "// @no-redirect",
        "# @nmae typo",
        "#@timeout 5",
        "#   @indented",
        "# @httpdesk-disabled query, headers, other",
        "# @httpdesk-auth apikey header X-API-Key",
        "# @httpdesk-auth apikey query k",
        "# @httpdesk-auth oauth2",
        "# @param q: doc",
        "# @header Accept: doc",
        "# @prompt password",
        "#~ X-Off: y",
        "#~~ X-Off: y",
        "#~ &q=1",
        "#~ ?q=2",
        "#~| body",
        "#~|",
        "#~= part",
        "#~ not a header",
        "",
        " ",
        "\t",
        "@v = 1",
        "@bad name = x",
        "@ = nothing",
        "< {%",
        "< {% request.variables.set('a', 1) %}",
        "< ./pre.js",
        "> {%",
        "> {% client.log(1) %}",
        "> ./after.js",
        "%}",
        ">> out.json",
        ">>! out.json",
        " > indented",
        "< ./file.json",
        "<@ ./file.json",
        "<?xml version=\"1.0\"?>",
        "{",
        "  \"a\": 1",
        "}",
        "--b",
        "Content-Disposition: form-data; name=\"f\"",
        "--b--",
        "a=1&b=2",
        "\u{FEFF}",
        "é ✓ 🦀",
    ])
    .prop_map(str::to_string);
    prop_oneof![4 => shaped, 1 => "\\PC{0,12}", 1 => "[#~@<>{}%: &?=|\t\r]{0,6}"]
}

/// Line endings: all LF, all CRLF, or mixed per line (including a stray CR).
fn endings(n: usize) -> impl Strategy<Value = Vec<&'static str>> {
    prop_oneof![
        Just(vec!["\n"; n]),
        Just(vec!["\r\n"; n]),
        prop::collection::vec(prop::sample::select(vec!["\n", "\r\n", "\r\r\n", "\r"]), n),
    ]
}

/// Joins `lines` with `endings`, with an optional BOM and final line ending.
fn join(lines: &[String], endings: &[&str], bom: bool, final_ending: bool) -> String {
    let mut text = String::from(if bom { "\u{FEFF}" } else { "" });
    for (i, (l, e)) in lines.iter().zip(endings).enumerate() {
        text.push_str(l);
        if i + 1 < lines.len() || final_ending {
            text.push_str(e);
        }
    }
    text
}

/// `.http`-shaped text, sometimes with a BOM and without a final line ending.
fn http_text() -> impl Strategy<Value = String> {
    prop::collection::vec(line(), 0..24)
        .prop_flat_map(|lines| {
            let n = lines.len();
            (Just(lines), endings(n), any::<bool>(), any::<bool>())
        })
        .prop_map(|(lines, endings, bom, final_ending)| join(&lines, &endings, bom, final_ending))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    #[test]
    fn any_text_saves_back_byte_for_byte(text in http_text()) {
        prop_assert_eq!(serialize(&parse(&text)), text);
    }

    #[test]
    fn a_single_requests_text_renders_back_byte_for_byte(text in request_text_strategy()) {
        let parsed = parse_request(&text);
        match parsed.request {
            Some(req) => {
                // Nothing is lost: the text after the request's block is kept, and reported.
                let after = parsed.following.as_ref().map(|f| f.text()).unwrap_or_default();
                prop_assert_eq!(request_source(&req) + &after, text.clone());
                let reported = parsed.problems.iter().any(|p| p.code == ProblemCode::TextAfterRequest && p.severity == Severity::Error);
                prop_assert_eq!(reported, parsed.following.is_some());
            }
            // Only text a file reads no request in either.
            None => prop_assert!(parse(&text).requests.is_empty(), "{:?}", text),
        }
    }
}

/// A single request's text: like [`http_text`], sometimes starting with `###`, with a
/// request line somewhere, and `###` lines anywhere (blocks after the request's own).
fn request_text_strategy() -> impl Strategy<Value = String> {
    let body = prop::collection::vec(line(), 0..16);
    (prop::option::of(prop::sample::select(vec!["###", "### Named"])), body, "(GET|post|FOO) [a-z/:{} ]{1,12}")
        .prop_flat_map(|(separator, mut lines, request_line)| {
            let at = lines.len() / 2;
            lines.insert(at, request_line);
            lines.splice(0..0, separator.map(str::to_string));
            let n = lines.len();
            (Just(lines), endings(n), any::<bool>(), any::<bool>())
        })
        .prop_map(|(lines, endings, bom, final_ending)| join(&lines, &endings, bom, final_ending))
}

#[test]
fn a_single_request_reads_as_the_first_request_of_a_file() {
    let text = "### Get one\r\nGET https://x?a=1\r\nAccept: */*\r\n";
    let req = parse_request(text).request.unwrap();
    let in_file = parse(text).requests.remove(0);
    assert_eq!(Request { raw: None, ..req.clone() }, Request { raw: None, ..in_file });
    assert_eq!(request_source(&req), text);

    // Text before the request is kept with it.
    let text = "\u{FEFF}# notes\n@v = 1\n\n### Get one\nGET https://x\n";
    let req = parse_request(text).request.unwrap();
    assert_eq!(req.leading, "\u{FEFF}# notes\n@v = 1\n\n");
    assert_eq!(request_source(&req), text);

    assert_eq!(parse_request("# only a comment\n").request, None);
}

// ---------------------------------------------------------------- header-only edits (#303)

fn pick(lines: &[&'static str], range: std::ops::Range<usize>) -> impl Strategy<Value = Vec<String>> {
    prop::collection::vec(prop::sample::select(lines.to_vec()).prop_map(str::to_string), range)
}

/// A request block as people write it, in any style: a preamble, a request line with
/// query continuation lines, a header area of headers, turned-off lines and comments,
/// and a body.
fn request_lines() -> impl Strategy<Value = Vec<String>> {
    let preamble = pick(
        &[
            "// comment",
            "# comment",
            "# @name foo",
            "@v = 1",
            "# @header Accept: doc",
            "# @httpdesk-disabled query",
            "# @httpdesk-auth apikey header X-Key",
        ],
        0..4,
    );
    let request_line = pick(&["GET https://x", "POST {{host}}/p HTTP/1.1", "https://bare"], 1..2);
    let continuation = pick(&["    ?x=1", "  &y=2"], 0..3);
    let area = pick(
        &[
            "Accept: */*",
            "X-A: 1",
            "X-A: 2",
            "Name:no-space",
            "  X-Indented:  1",
            "#~ X-Off: y",
            "#~~ X-Off: z",
            "#~ &q=1",
            "# comment",
            "// comment",
            "#~ not a header",
            "Authorization: Bearer t",
            "Authorization: Digest d",
            "#~ Authorization: Basic u p",
            "X-Key: k",
        ],
        0..8,
    );
    let body = prop_oneof![Just(vec![]), Just(vec!["".to_string(), "{".into(), "  \"a\": 1".into(), "}".into()])];
    (pick(&["###", "### Named", "###"], 1..2), preamble, request_line, continuation, area, body)
        .prop_map(|(sep, pre, rl, cont, area, body)| [sep, pre, rl, cont, area, body].concat())
}

/// One to three request blocks, with LF, CRLF or mixed line endings and perhaps no final line break.
fn requests_text() -> impl Strategy<Value = String> {
    prop::collection::vec(request_lines(), 1..4)
        .prop_flat_map(|blocks| {
            let lines: Vec<String> = blocks.concat();
            let n = lines.len();
            let line_breaks = prop_oneof![
                Just(vec!["\n"; n]),
                Just(vec!["\r\n"; n]),
                prop::collection::vec(prop::sample::select(vec!["\n", "\r\n"]), n),
            ];
            (Just(lines), line_breaks, any::<bool>())
        })
        .prop_map(|(lines, endings, final_ending)| join(&lines, &endings, false, final_ending))
}

/// A header-only edit: change the value of, turn off or on, or remove the header at an
/// index, or add one.
#[derive(Debug, Clone)]
enum HeaderEdit {
    Value(prop::sample::Index),
    Toggle(prop::sample::Index),
    Remove(prop::sample::Index),
    Add,
}

fn header_edit() -> impl Strategy<Value = HeaderEdit> {
    prop_oneof![
        any::<prop::sample::Index>().prop_map(HeaderEdit::Value),
        any::<prop::sample::Index>().prop_map(HeaderEdit::Toggle),
        any::<prop::sample::Index>().prop_map(HeaderEdit::Remove),
        Just(HeaderEdit::Add),
    ]
}

/// `text`'s lines, without their line breaks.
fn lines_of(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// Whether `longer` is `shorter` with one line more.
fn one_line_more(longer: &[&str], shorter: &[&str]) -> bool {
    longer.len() == shorter.len() + 1
        && (0..longer.len()).any(|i| longer[..i] == shorter[..i] && longer[i + 1..] == shorter[i..])
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// Removing the changed lines from both texts leaves them identical.
    #[test]
    fn a_header_only_edit_changes_only_the_lines_it_is_about(
        text in requests_text(),
        which in any::<prop::sample::Index>(),
        edit in header_edit(),
    ) {
        let mut file = parse(&text);
        let at = which.index(file.requests.len());
        let items = &mut file.requests[at].headers.items;
        let n = items.len();
        let edited = |i: &prop::sample::Index| i.index(n);
        match &edit {
            HeaderEdit::Add => items.push(KeyValue::new("X-Added", "v")),
            _ if items.is_empty() => return Ok(()),
            // Its `# @header` description line goes too, above the request line: the request is rendered.
            HeaderEdit::Remove(i) if !items[edited(i)].description.is_empty() => return Ok(()),
            // A second `Authorization` header turned on may read back as the authorization.
            HeaderEdit::Toggle(i) if items[edited(i)].name == "Authorization" => return Ok(()),
            HeaderEdit::Value(i) => { let i = edited(i); items[i].value = "edited".into() }
            HeaderEdit::Toggle(i) => { let i = edited(i); items[i].enabled = !items[i].enabled }
            HeaderEdit::Remove(i) => { let i = edited(i); items.remove(i); }
        }
        let out = serialize(&file);
        let (before, after) = (lines_of(&text), lines_of(&out));
        match edit {
            HeaderEdit::Value(_) | HeaderEdit::Toggle(_) => {
                prop_assert_eq!(before.len(), after.len(), "{:?}\n{:?}", text, out);
                let changed = before.iter().zip(&after).filter(|(b, a)| b != a).count();
                prop_assert_eq!(changed, 1, "{:?}\n{:?}", text, out);
            }
            HeaderEdit::Remove(_) => prop_assert!(one_line_more(&before, &after), "{:?}\n{:?}", text, out),
            HeaderEdit::Add => prop_assert!(one_line_more(&after, &before), "{:?}\n{:?}", text, out),
        }
        // Line endings: every line kept keeps its own.
        let breaks = |t: &str| t.matches("\r\n").count();
        let diff = breaks(&out).abs_diff(breaks(&text));
        prop_assert!(diff <= 1, "{:?}\n{:?}", text, out);
    }
}

// ---------------------------------------------------------------- authorization edits (#304)

/// An authorization edit: set one of each type, remove it, or turn it off or on.
#[derive(Debug, Clone)]
enum AuthEdit {
    Bearer,
    Basic,
    ApiKey,
    NoAuth,
    Toggle,
}

fn auth_edit() -> impl Strategy<Value = AuthEdit> {
    prop_oneof![
        Just(AuthEdit::Bearer),
        Just(AuthEdit::Basic),
        Just(AuthEdit::ApiKey),
        Just(AuthEdit::NoAuth),
        Just(AuthEdit::Toggle),
    ]
}

/// The lines of `a` and of `b` that aren't in a longest common subsequence of the two:
/// what removing the changed lines from both texts takes away.
fn changed_lines<'a>(a: &[&'a str], b: &[&'a str]) -> (Vec<&'a str>, Vec<&'a str>) {
    let mut len = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            len[i][j] = if a[i] == b[j] { len[i + 1][j + 1] + 1 } else { len[i + 1][j].max(len[i][j + 1]) };
        }
    }
    let (mut i, mut j, mut gone, mut new) = (0, 0, Vec::new(), Vec::new());
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            (i, j) = (i + 1, j + 1);
        } else if len[i + 1][j] >= len[i][j + 1] {
            gone.push(a[i]);
            i += 1;
        } else {
            new.push(b[j]);
            j += 1;
        }
    }
    gone.extend(&a[i..]);
    new.extend(&b[j..]);
    (gone, new)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// Removing the changed lines from both texts leaves them identical, and the
    /// changed lines are authorization lines (and the header added alongside).
    #[test]
    fn an_authorization_edit_changes_only_the_lines_it_is_about(
        text in requests_text(),
        which in any::<prop::sample::Index>(),
        edit in auth_edit(),
        with_header in any::<bool>(),
    ) {
        let mut file = parse(&text);
        let at = which.index(file.requests.len());
        let req = &mut file.requests[at];
        // Two `# @httpdesk-auth` lines: the request is rendered, which keeps only the one that counts.
        if req.raw.as_deref().is_some_and(|r| r.matches("@httpdesk-auth").count() > 1) {
            return Ok(());
        }
        // Another `Authorization: Bearer`/`Basic` header: one written where the
        // authorization stood may read back as a header and that one as the authorization.
        if req.headers.items.iter().any(|h| h.name == "Authorization" && !h.value.starts_with("Digest")) {
            return Ok(());
        }
        let auth = &mut req.auth;
        match edit {
            AuthEdit::Bearer => *auth = Auth { kind: AuthKind::Bearer, token: "edited".into(), ..Default::default() },
            AuthEdit::Basic => {
                *auth = Auth { kind: AuthKind::Basic, username: "u2".into(), password: "p2".into(), ..Default::default() }
            }
            AuthEdit::ApiKey => {
                *auth = Auth { kind: AuthKind::ApiKey, key_name: "X-Key2".into(), key_value: "v".into(), ..Default::default() }
            }
            AuthEdit::NoAuth => *auth = Auth::default(),
            AuthEdit::Toggle => auth.enabled = !auth.enabled,
        }
        if with_header {
            req.headers.items.push(KeyValue::new("X-Added", "v"));
        }
        // An edit the text can't hold: a turned-off `Authorization` header left behind
        // reads back as the authorization.
        let back = parse(&render_request(req)).requests.remove(0).auth;
        if (back.kind, back.enabled) != (req.auth.kind, req.auth.enabled) {
            return Ok(());
        }

        let out = serialize(&file);
        let (gone, new) = changed_lines(&lines_of(&text), &lines_of(&out));
        let about = |l: &&str| ["Authorization", "@httpdesk-auth", "X-Key", "X-Added"].iter().any(|k| l.contains(k));
        prop_assert!(gone.len() <= 2 && new.len() <= 3, "{:?}\n{:?}", text, out);
        prop_assert!(gone.iter().chain(&new).all(about), "{:?}\n{:?}", text, out);
    }
}
