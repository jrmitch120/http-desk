//! A request whose only edit is to its headers is saved with only those lines
//! changed: every other byte of the request stays as written (#303).

use httpdesk_core::*;

/// A request the canonical renderer would restyle: `//` comments, a header without a
/// space, a multi-line query, a turned-off line, comments in the header area, a body.
const HAND_WRITTEN: &str = "### Search
// finds things
GET https://example.com/search
    ?q=cats
    &page=2
Accept:application/json
# the tenant
X-Tenant: acme
#~ X-Debug: 1
X-Trace: on

{\"a\":1}

### Next
GET https://example.com/next
";

#[test]
fn changing_a_headers_value_changes_only_its_line() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items[1].value = "globex".into();
    assert_eq!(try_serialize(&f).unwrap(), HAND_WRITTEN.replace("X-Tenant: acme", "X-Tenant: globex"));
}

#[test]
fn an_added_header_goes_after_the_last_header_line() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items.push(KeyValue::new("X-New", "1"));
    assert_eq!(try_serialize(&f).unwrap(), HAND_WRITTEN.replace("X-Trace: on\n", "X-Trace: on\nX-New: 1\n"));
}

#[test]
fn a_removed_header_takes_only_its_line() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items.retain(|h| h.name != "X-Trace");
    assert_eq!(try_serialize(&f).unwrap(), HAND_WRITTEN.replace("X-Trace: on\n", ""));
}

#[test]
fn a_removed_header_takes_its_description_lines_with_it() {
    // `# @header` lines are the header's own: they go with it, every other line stays.
    let text = "// finds things\n# @header X-Tenant: who we are\n# @header X-Tenant: in two lines\n# @header accept: the format\nGET https://x\n    ?q=cats\nAccept:application/json\nx-tenant: acme\n";
    let mut f = parse(text);
    assert_eq!(f.requests[0].headers.items[1].description, "who we are\nin two lines");
    f.requests[0].headers.items.retain(|h| h.name != "x-tenant");
    assert_eq!(
        try_serialize(&f).unwrap(),
        text.replace("# @header X-Tenant: who we are\n# @header X-Tenant: in two lines\n", "")
            .replace("x-tenant: acme\n", "")
    );
}

#[test]
fn a_described_header_repeated_keeps_its_description_while_one_stays() {
    // The description reads onto the first of the name: removing a later one leaves it.
    let text = "# @header X-Tenant: who we are\nGET https://x\n    ?q=cats\nX-Tenant: acme\nX-Tenant: globex\n";
    let mut f = parse(text);
    f.requests[0].headers.items.truncate(1);
    assert_eq!(try_serialize(&f).unwrap(), text.replace("X-Tenant: globex\n", ""));
}

#[test]
fn turning_a_header_off_or_on_changes_only_its_line() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items[0].enabled = false;
    f.requests[0].headers.items[2].enabled = true;
    let expected =
        HAND_WRITTEN.replace("Accept:application/json", "#~ Accept: application/json").replace("#~ X-Debug", "X-Debug");
    assert_eq!(try_serialize(&f).unwrap(), expected);
}

#[test]
fn a_comment_above_a_removed_header_stays_where_it_was() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items.retain(|h| h.name != "X-Tenant");
    assert_eq!(try_serialize(&f).unwrap(), HAND_WRITTEN.replace("X-Tenant: acme\n", ""));
}

#[test]
fn a_comment_stays_above_its_header_when_one_is_added_before_it() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items.insert(1, KeyValue::new("X-Before", "1"));
    assert_eq!(
        try_serialize(&f).unwrap(),
        HAND_WRITTEN.replace("Accept:application/json\n", "Accept:application/json\nX-Before: 1\n")
    );
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items.insert(0, KeyValue::new("X-First", "1"));
    assert_eq!(
        try_serialize(&f).unwrap(),
        HAND_WRITTEN.replace("Accept:application/json\n", "X-First: 1\nAccept:application/json\n")
    );
}

#[test]
fn repeated_headers_are_each_handled_by_position() {
    let text = "GET https://x\nX-A: 1\nX-A: 2\nX-A: 3\n";
    let mut f = parse(text);
    f.requests[0].headers.items[1].value = "two".into();
    assert_eq!(try_serialize(&f).unwrap(), "GET https://x\nX-A: 1\nX-A: two\nX-A: 3\n");

    let mut f = parse(text);
    f.requests[0].headers.items.remove(1);
    assert_eq!(try_serialize(&f).unwrap(), "GET https://x\nX-A: 1\nX-A: 3\n");

    let mut f = parse(text);
    f.requests[0].headers.items.remove(0);
    f.requests[0].headers.items[1].value = "three".into();
    assert_eq!(try_serialize(&f).unwrap(), "GET https://x\nX-A: 2\nX-A: three\n");
}

/// Set header… (#308) on a request that repeats the header, the first turned off: the first
/// takes the value, turned on, in its own casing; the others go. Nothing else changes.
#[test]
fn set_header_on_a_repeated_turned_off_header_changes_only_its_lines() {
    let text = "### R\r\n// note\r\nGET https://x\r\n#~ x-tenant: old\r\nAccept:  */*\r\n# later\r\nX-TENANT: older\r\n\r\n{}\r\n";
    let mut f = parse(text);
    let items = &mut f.requests[0].headers.items;
    items[0].value = "{{tenant}}".into();
    items[0].enabled = true;
    items.remove(2);
    assert_eq!(
        try_serialize(&f).unwrap(),
        "### R\r\n// note\r\nGET https://x\r\nx-tenant: {{tenant}}\r\nAccept:  */*\r\n# later\r\n\r\n{}\r\n"
    );
}

#[test]
fn a_header_added_to_a_request_without_headers_goes_after_its_request_line() {
    let text = "### A\r\n// note\r\nPOST https://x\r\n    ?a=1\r\n\r\nbody\r\n";
    let mut f = parse(text);
    f.requests[0].headers.items.push(KeyValue::new("Accept", "*/*"));
    assert_eq!(try_serialize(&f).unwrap(), text.replace("?a=1\r\n", "?a=1\r\nAccept: */*\r\n"));

    // And after the Authorization line when there is one.
    let text = "GET https://x\n#\tcomment\nAuthorization: Bearer t\n";
    let mut f = parse(text);
    f.requests[0].headers.items.push(KeyValue::new("Accept", "*/*"));
    assert_eq!(try_serialize(&f).unwrap(), format!("{text}Accept: */*\n"));

    // At the end of a file without a final line break.
    let mut f = parse("GET https://x\nA: 1");
    f.requests[0].headers.items.push(KeyValue::new("B", "2"));
    assert_eq!(try_serialize(&f).unwrap(), "GET https://x\nA: 1\nB: 2");
}

#[test]
fn crlf_and_mixed_ending_files_keep_their_endings() {
    let crlf = HAND_WRITTEN.replace('\n', "\r\n");
    let mut f = parse(&crlf);
    f.requests[0].headers.items[1].value = "globex".into();
    f.requests[0].headers.items.push(KeyValue::new("X-New", "1"));
    let expected =
        crlf.replace("X-Tenant: acme", "X-Tenant: globex").replace("X-Trace: on\r\n", "X-Trace: on\r\nX-New: 1\r\n");
    assert_eq!(try_serialize(&f).unwrap(), expected);

    // A mostly-LF file with a CRLF request: the request's lines keep theirs, and the new one takes the request's.
    let text = "### A\r\nGET https://x\r\nA: 1\nB: 2\r\n\r\n### B\nGET https://y\n\n### C\nGET https://z\n";
    let mut f = parse(text);
    assert!(f.mixed_endings);
    f.requests[0].headers.items[0].value = "one".into();
    f.requests[0].headers.items.push(KeyValue::new("C", "3"));
    assert_eq!(
        try_serialize(&f).unwrap(),
        "### A\r\nGET https://x\r\nA: one\nB: 2\r\nC: 3\r\n\r\n### B\nGET https://y\n\n### C\nGET https://z\n"
    );
}

#[test]
fn turned_off_header_sections_keep_their_markers() {
    let text = "# @httpdesk-disabled headers\nGET https://x\n#~ A: 1\n#~~ B: 2\n";
    let mut f = parse(text);
    f.requests[0].headers.items[0].value = "one".into();
    f.requests[0].headers.items.push(KeyValue::new("C", "3"));
    assert_eq!(try_serialize(&f).unwrap(), format!("{}#~ C: 3\n", text.replace("A: 1", "A: one")));
}

#[test]
fn a_header_edit_alongside_another_edit_rewrites_the_request() {
    let mut f = parse(HAND_WRITTEN);
    f.requests[0].headers.items[1].value = "globex".into();
    f.requests[0].url = "https://example.com/find".into();
    let out = try_serialize(&f).unwrap();
    assert!(
        out.starts_with(
            "### Search\n# finds things\nGET https://example.com/find?q=cats&page=2\nAccept: application/json\n"
        ),
        "{out}"
    );
    assert_eq!(parse(&out).requests[0].header("X-Tenant").unwrap().value, "globex");
}

#[test]
fn a_request_nobody_edited_is_saved_as_written() {
    assert_eq!(try_serialize(&parse(HAND_WRITTEN)).unwrap(), HAND_WRITTEN);
}
