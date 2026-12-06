//! A request whose only edit is to its authorization (alone or with its headers) is
//! saved with only those lines changed: every other byte of the request stays as
//! written (#304).

use httpdesk_core::*;

/// A request the canonical renderer would restyle, with its `Authorization` line
/// among its headers: `//` comments, headers without a space, a multi-line query,
/// comments in the header area, a turned-off line, a body.
const WITH_AUTH: &str = "### Search
// finds things
@page = 2
GET https://example.com/search
    ?q=cats
Accept:application/json
# the token
Authorization:  Bearer {{token}}
X-Tenant: acme
#~ X-Debug: 1

{\"a\":1}

### Next
GET https://example.com/next
";

/// The same request without authorization.
const WITHOUT_AUTH: &str = "### Search
// finds things
@page = 2
GET https://example.com/search
    ?q=cats
# the accept
Accept:application/json
X-Tenant: acme

{\"a\":1}
";

fn bearer(token: &str) -> Auth {
    Auth { kind: AuthKind::Bearer, token: token.into(), ..Default::default() }
}

fn api_key(name: &str, value: &str) -> Auth {
    Auth { kind: AuthKind::ApiKey, key_name: name.into(), key_value: value.into(), ..Default::default() }
}

fn saved(text: &str, edit: impl FnOnce(&mut Request)) -> String {
    let mut f = parse(text);
    edit(&mut f.requests[0]);
    try_serialize(&f).unwrap()
}

#[test]
fn a_changed_authorization_is_rewritten_where_it_stands() {
    let out = saved(WITH_AUTH, |r| r.auth.token = "{{other}}".into());
    assert_eq!(out, WITH_AUTH.replace("Authorization:  Bearer {{token}}", "Authorization: Bearer {{other}}"));

    // Another type too: Bearer to Basic.
    let out = saved(WITH_AUTH, |r| {
        r.auth =
            Auth { kind: AuthKind::Basic, username: "{{user}}".into(), password: "{{pw}}".into(), ..r.auth.clone() }
    });
    assert_eq!(out, WITH_AUTH.replace("Authorization:  Bearer {{token}}", "Authorization: Basic {{user}} {{pw}}"));
}

#[test]
fn an_authorization_set_on_a_request_without_one_goes_first_in_the_header_area() {
    // Above the comment over the first header, so the comment stays with its header.
    let out = saved(WITHOUT_AUTH, |r| r.auth = bearer("t"));
    assert_eq!(out, WITHOUT_AUTH.replace("    ?q=cats\n", "    ?q=cats\nAuthorization: Bearer t\n"));

    // With no headers: after the request line.
    let text = "### A\r\n// note\r\nPOST https://x\r\n\r\nbody\r\n";
    let out = saved(text, |r| r.auth = bearer("t"));
    assert_eq!(out, text.replace("POST https://x\r\n", "POST https://x\r\nAuthorization: Bearer t\r\n"));

    // After turned-off query params, where a full render puts it.
    let text = "GET https://x\n#~ &a=1\n";
    assert_eq!(saved(text, |r| r.auth = bearer("t")), "GET https://x\n#~ &a=1\nAuthorization: Bearer t\n");

    // A request without a final line break keeps it that way.
    assert_eq!(saved("GET https://x", |r| r.auth = bearer("t")), "GET https://x\nAuthorization: Bearer t");
}

#[test]
fn no_auth_deletes_only_the_authorization_line() {
    let out = saved(WITH_AUTH, |r| r.auth.kind = AuthKind::None);
    // The comment above it stays where it was.
    assert_eq!(out, WITH_AUTH.replace("Authorization:  Bearer {{token}}\n", ""));
}

#[test]
fn turning_authorization_off_or_on_changes_only_its_line() {
    let off = saved(WITH_AUTH, |r| r.auth.enabled = false);
    assert_eq!(off, WITH_AUTH.replace("Authorization:  Bearer {{token}}", "#~ Authorization: Bearer {{token}}"));
    let on = saved(&off, |r| r.auth.enabled = true);
    assert_eq!(on, WITH_AUTH.replace("Authorization:  Bearer {{token}}", "Authorization: Bearer {{token}}"));
}

#[test]
fn api_key_auth_changes_only_its_lines() {
    // Set: its line above the request line (where a full render puts it, after the
    // comments and before the variables), and its header first in the header area.
    let set = saved(WITHOUT_AUTH, |r| r.auth = api_key("X-Key", "{{key}}"));
    let expected = WITHOUT_AUTH
        .replace("// finds things\n", "// finds things\n# @httpdesk-auth apikey header X-Key\n")
        .replace("    ?q=cats\n", "    ?q=cats\nX-Key: {{key}}\n");
    assert_eq!(set, expected);

    // Changed: the value changes only the header line; the name both.
    let value = saved(&set, |r| r.auth.key_value = "k2".into());
    assert_eq!(value, set.replace("X-Key: {{key}}", "X-Key: k2"));
    let name = saved(&set, |r| r.auth.key_name = "X-Api-Key".into());
    assert_eq!(name, set.replace("X-Key", "X-Api-Key"));

    // Removed: both go, and nothing else.
    assert_eq!(saved(&set, |r| r.auth = Auth::default()), WITHOUT_AUTH);

    // Turned off: only its header line.
    let off = saved(&set, |r| r.auth.enabled = false);
    assert_eq!(off, set.replace("X-Key: {{key}}", "#~ X-Key: {{key}}"));

    // A request with no comment above it: the line goes first.
    assert_eq!(
        saved("GET https://x\n", |r| r.auth = api_key("X-Key", "k")),
        "# @httpdesk-auth apikey header X-Key\nGET https://x\nX-Key: k\n"
    );
    assert_eq!(
        saved("###\nGET https://x\n", |r| r.auth = api_key("X-Key", "k")),
        "###\n# @httpdesk-auth apikey header X-Key\nGET https://x\nX-Key: k\n"
    );
}

#[test]
fn switching_between_a_header_type_and_api_key_touches_only_the_authorization_lines() {
    let to_key = saved(WITH_AUTH, |r| r.auth = api_key("X-Key", "k"));
    let expected = WITH_AUTH
        .replace("// finds things\n", "// finds things\n# @httpdesk-auth apikey header X-Key\n")
        .replace("Authorization:  Bearer {{token}}", "X-Key: k");
    assert_eq!(to_key, expected);

    let back = saved(&to_key, |r| r.auth = bearer("{{token}}"));
    assert_eq!(back, WITH_AUTH.replace("Authorization:  Bearer", "Authorization: Bearer"));
}

#[test]
fn an_authorization_and_header_edit_together_is_written_in_place() {
    let out = saved(WITH_AUTH, |r| {
        r.auth.token = "t2".into();
        r.headers.items.retain(|h| h.name != "X-Tenant");
        r.headers.items.push(KeyValue::new("X-New", "1"));
    });
    let expected = WITH_AUTH
        .replace("Authorization:  Bearer {{token}}", "Authorization: Bearer t2")
        .replace("X-Tenant: acme\n#~ X-Debug: 1\n", "#~ X-Debug: 1\nX-New: 1\n");
    assert_eq!(out, expected);

    // Authorization set and a header added on a request with neither: authorization first.
    let out = saved("GET https://x\n", |r| {
        r.auth = bearer("t");
        r.headers.items.push(KeyValue::new("Accept", "*/*"));
    });
    assert_eq!(out, "GET https://x\nAuthorization: Bearer t\nAccept: */*\n");
}

#[test]
fn an_authorization_edit_alongside_another_edit_rewrites_the_request() {
    let out = saved(WITH_AUTH, |r| {
        r.auth.token = "t2".into();
        r.method = "POST".into();
    });
    assert!(
        out.starts_with("### Search\n# finds things\n@page = 2\nPOST https://example.com/search?q=cats\n"),
        "{out}"
    );
    assert_eq!(parse(&out).requests[0].auth.token, "t2");
}

/// A request with a one-line request line, which a full render would restyle elsewhere.
const ONE_LINE: &str = "### Search
// finds things
GET https://example.com/search?q=cats
Accept:application/json
# the token
Authorization:  Bearer {{token}}

{\"a\":1}
";

fn in_query(name: &str, value: &str) -> Auth {
    Auth { key_location: ApiKeyLocation::Query, ..api_key(name, value) }
}

#[test]
fn api_key_in_the_query_changes_only_its_lines() {
    // Set: its `# @httpdesk-auth` line goes after the comments above the request line, its
    // param onto the request line, where its value is; the replaced Authorization line goes.
    let out = saved(ONE_LINE, |r| r.auth = in_query("key", "{{k}}"));
    assert_eq!(
        out,
        ONE_LINE
            .replace("// finds things\n", "// finds things\n# @httpdesk-auth apikey query key\n")
            .replace("?q=cats\n", "?q=cats&key={{k}}\n")
            .replace("# the token\nAuthorization:  Bearer {{token}}\n", "# the token\n")
    );

    // Changed: only the request line, where the value is.
    let out2 = saved(&out, |r| r.auth.key_value = "{{other}}".into());
    assert_eq!(out2, out.replace("&key={{k}}", "&key={{other}}"));

    // Removed: its `# @httpdesk-auth` line and its param on the request line.
    let out3 = saved(&out, |r| r.auth = Auth::default());
    assert_eq!(out3, out.replace("# @httpdesk-auth apikey query key\n", "").replace("&key={{k}}", ""));

    // From the query to a header: the request line loses it, the header area gains it.
    let out4 = saved(&out, |r| r.auth = api_key("X-Key", "{{k}}"));
    assert_eq!(
        out4,
        out.replace("# @httpdesk-auth apikey query key", "# @httpdesk-auth apikey header X-Key")
            .replace("&key={{k}}", "")
            .replace(
                "GET https://example.com/search?q=cats\n",
                "GET https://example.com/search?q=cats\nX-Key: {{k}}\n"
            )
    );
}

#[test]
fn api_key_in_a_multi_line_query_is_rendered_as_today() {
    // The request line spans continuation lines, which only a full render rewrites.
    let out = saved(WITH_AUTH, |r| r.auth = in_query("key", "k"));
    assert!(out.contains("GET https://example.com/search?q=cats&key=k\n"), "{out}");
    assert!(out.contains("# @httpdesk-auth apikey query key\n"), "{out}");
}

#[test]
fn a_renamed_variable_in_header_and_authorization_values_is_written_in_place() {
    let text = "GET https://x\nAuthorization: Basic {{user}} {{pw}}\n# who\nX-User:{{user}}\n\nbody {{user}}\n";
    let mut f = parse(text);
    let r = &mut f.requests[0];
    r.auth.username = "{{login}}".into();
    r.headers.items[0].value = "{{login}}".into();
    assert_eq!(
        try_serialize(&f).unwrap(),
        "GET https://x\nAuthorization: Basic {{login}} {{pw}}\n# who\nX-User: {{login}}\n\nbody {{user}}\n"
    );
}

#[test]
fn crlf_requests_keep_their_endings() {
    let crlf = WITH_AUTH.replace('\n', "\r\n");
    let out = saved(&crlf, |r| r.auth.token = "t2".into());
    assert_eq!(out, crlf.replace("Authorization:  Bearer {{token}}", "Authorization: Bearer t2"));

    let crlf = WITHOUT_AUTH.replace('\n', "\r\n");
    let out = saved(&crlf, |r| r.auth = api_key("X-Key", "k"));
    let expected = crlf
        .replace("// finds things\r\n", "// finds things\r\n# @httpdesk-auth apikey header X-Key\r\n")
        .replace("    ?q=cats\r\n", "    ?q=cats\r\nX-Key: k\r\n");
    assert_eq!(out, expected);
}

#[test]
fn a_request_nobody_edited_is_saved_as_written() {
    assert_eq!(try_serialize(&parse(WITH_AUTH)).unwrap(), WITH_AUTH);
    assert_eq!(try_serialize(&parse(WITHOUT_AUTH)).unwrap(), WITHOUT_AUTH);
}

/// What Set authorization… does to a request (#306): every `Authorization` header
/// goes, and the chosen authorization is set, turned on.
fn set_authorization(r: &mut Request, auth: Auth) {
    r.headers.items.retain(|h| !h.name.trim().eq_ignore_ascii_case("authorization"));
    r.auth = Auth { enabled: true, raw: None, ..auth };
}

#[test]
fn set_authorization_over_a_hand_written_authorization_header_changes_only_authorization_lines() {
    let digest = WITH_AUTH.replace("Authorization:  Bearer {{token}}", "Authorization: Digest username=\"u\"");
    let out = saved(&digest, |r| set_authorization(r, bearer("{{token}}")));
    // The Digest line goes (its comment stays), the Bearer line goes first in the header area.
    let expected = digest
        .replace("    ?q=cats\n", "    ?q=cats\nAuthorization: Bearer {{token}}\n")
        .replace("Authorization: Digest username=\"u\"\n", "");
    assert_eq!(out, expected);
    assert_eq!(parse(&out).requests[0].headers.items.iter().filter(|h| h.name == "Authorization").count(), 0);
}

#[test]
fn set_authorization_over_a_turned_off_one_turns_it_on_where_it_stands() {
    let off = WITH_AUTH.replace("Authorization:  Bearer {{token}}", "#~ Authorization: Bearer {{old}}");
    let out = saved(&off, |r| set_authorization(r, bearer("{{token}}")));
    assert_eq!(out, WITH_AUTH.replace("Authorization:  Bearer", "Authorization: Bearer"));
}

#[test]
fn set_authorization_from_api_key_to_basic_leaves_no_api_key_line() {
    let key = saved(WITHOUT_AUTH, |r| r.auth = api_key("X-Key", "k"));
    let out = saved(&key, |r| {
        set_authorization(
            r,
            Auth {
                kind: AuthKind::Basic,
                username: "{{user}}".into(),
                password: "{{pw}}".into(),
                ..Default::default()
            },
        )
    });
    assert_eq!(out, WITHOUT_AUTH.replace("    ?q=cats\n", "    ?q=cats\nAuthorization: Basic {{user}} {{pw}}\n"));
}
