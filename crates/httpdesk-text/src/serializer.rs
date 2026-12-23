//! `HttpFile` → `.http` text.
//!
//! Lossless strategy: a request whose original text (`raw`) re-parses to the same
//! canonical output as the edited model is emitted byte-for-byte; only edited
//! requests are re-rendered. See `docs/ARCHITECTURE.md` §2.

use base64::Engine;

use crate::model::*;
use crate::parser::{
    self, AUTH_DIRECTIVE, DISABLED_MARKER, HEADER_DOC_DIRECTIVE, PARAM_DOC_DIRECTIVE, SECTION_DIRECTIVE,
};
use crate::query::{escape, Part};

/// A model field whose text would change the file's structure if written.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct InvalidField(pub String);

/// Serializes `file`, refusing a model whose single-line fields contain line
/// breaks or whose names would be read back as something else. Use this for
/// models that come from outside (the UI); `serialize` doesn't check.
pub fn try_serialize(file: &HttpFile) -> Result<String, InvalidField> {
    check_file(file)?;
    Ok(serialize(file))
}

fn has_line_break(s: &str) -> bool {
    s.contains(['\n', '\r'])
}

/// `Err` with "`context`: `what` contains a line break" when `value` has one.
fn single_line(context: &str, what: impl FnOnce() -> String, value: &str) -> Result<(), InvalidField> {
    if has_line_break(value) {
        return Err(InvalidField(format!("{context}: {} contains a line break", what())));
    }
    Ok(())
}

fn check_file(file: &HttpFile) -> Result<(), InvalidField> {
    // As for a request below: a header still as it was read is written as that text.
    let header_as_read = file
        .header
        .raw
        .as_deref()
        .is_some_and(|raw| FileHeader { raw: file.header.raw.clone(), ..parser::parse_header(raw) } == file.header);
    if !header_as_read {
        for c in &file.header.comments {
            single_line("File header", || "a comment line".into(), c)?;
        }
        for v in &file.header.variables {
            check_variable("File variables", v)?;
        }
    }
    for req in &file.requests {
        // A request still as its text was read is written as that text, whatever its
        // fields hold (a lone `\r` the parser left in a header's value): any text
        // saves back byte for byte.
        if let Err(e) = check_request(req) {
            if !written_as_read(req) {
                return Err(e);
            }
        }
    }
    Ok(())
}

/// Whether `req` is exactly what its text (`raw`) reads as, every field: [`serialize`]
/// then writes that text. (Not whether it renders the same: an edit the rendering
/// would drop, a trailing `\r` in a value, is still an edit to refuse.)
fn written_as_read(req: &Request) -> bool {
    let Some(raw) = req.raw.as_deref() else { return false };
    parser::parse_block(raw)
        .map(|read| Request {
            raw: req.raw.clone(),
            leading: req.leading.clone(),
            blank_before: req.blank_before,
            ..read
        })
        .is_some_and(|read| read == *req)
}

fn check_variable(context: &str, v: &Variable) -> Result<(), InvalidField> {
    single_line(context, || format!("variable name {:?}", v.name), &v.name)?;
    single_line(context, || format!("the value of variable {:?}", v.name), &v.value)?;
    // Empty names aren't written. Any other name must read back as a variable line.
    if !v.name.is_empty() && !parser::is_variable_name(&v.name) {
        return Err(InvalidField(format!(
            "{context}: variable name {:?} can only use letters, digits, _, -, . and $",
            v.name
        )));
    }
    Ok(())
}

/// Why a header line with this name would read back as something else (a
/// comment, a disabled query param or body line, or no header at all).
fn header_name_problem(name: &str) -> Option<String> {
    if name.contains(char::is_whitespace) {
        return Some("can't contain spaces".into());
    }
    if name.contains(':') {
        return Some("can't contain ':'".into());
    }
    ["//", "#", "~", "|", "&", "?"].into_iter().find(|p| name.starts_with(p)).map(|p| format!("can't start with '{p}'"))
}

fn check_header_name(context: &str, what: &str, name: &str) -> Result<(), InvalidField> {
    match header_name_problem(name) {
        Some(problem) if !name.is_empty() => Err(InvalidField(format!("{context}: {what} {name:?} {problem}"))),
        _ => Ok(()),
    }
}

fn check_items(context: &str, kind: &str, items: &[KeyValue]) -> Result<(), InvalidField> {
    for kv in items {
        single_line(context, || format!("{kind} name {:?}", kv.name), &kv.name)?;
        single_line(context, || format!("the value of {kind} {:?}", kv.name), &kv.value)?;
    }
    Ok(())
}

fn check_request(req: &Request) -> Result<(), InvalidField> {
    let context = format!("Request {:?}", req.display_name());
    let context = context.as_str();
    single_line(context, || "the name".into(), &req.name)?;
    single_line(context, || "the method".into(), &req.method)?;
    single_line(context, || "the URL".into(), &req.url)?;
    single_line(context, || "the HTTP version".into(), req.http_version.as_deref().unwrap_or(""))?;
    // The request line splits at whitespace.
    if req.method.trim().contains(char::is_whitespace) {
        return Err(InvalidField(format!("{context}: the method {:?} can't contain spaces", req.method)));
    }
    for d in &req.directives {
        single_line(context, || format!("directive @{}", d.name), &d.name)?;
        single_line(context, || format!("directive @{}", d.name), &d.value)?;
    }
    for v in &req.variables {
        check_variable(context, v)?;
    }
    check_items(context, "query param", &req.query.items)?;
    check_items(context, "header", &req.headers.items)?;
    // `# @param a:b: text` would attach the text to `a`.
    for p in &req.query.items {
        if p.name.contains(':') && p.description.lines().any(|l| !l.trim().is_empty()) {
            return Err(InvalidField(format!(
                "{context}: query param name {:?} can't contain ':' while it has a description",
                p.name
            )));
        }
    }

    let a = &req.auth;
    let auth_fields = [
        ("the username", &a.username),
        ("the password", &a.password),
        ("the bearer token", &a.token),
        ("the API key name", &a.key_name),
        ("the API key value", &a.key_value),
    ];
    for (what, value) in auth_fields {
        single_line(context, || what.into(), value)?;
    }
    for h in &req.headers.items {
        check_header_name(context, "header name", &h.name)?;
    }
    // RFC 7617: the username ends at the first `:`, so it can't be written back.
    if a.kind == AuthKind::Basic && a.username.contains(':') {
        return Err(InvalidField(format!("{context}: the Basic auth username {:?} can't contain ':'", a.username)));
    }
    if a.kind == AuthKind::ApiKey {
        match a.key_location {
            ApiKeyLocation::Header => check_header_name(context, "API key header name", &a.key_name)?,
            // `# @httpdesk-auth apikey query <name>` splits at whitespace.
            ApiKeyLocation::Query if a.key_name.contains(char::is_whitespace) => {
                return Err(InvalidField(format!("{context}: the API key name {:?} can't contain spaces", a.key_name)));
            }
            ApiKeyLocation::Query => {}
        }
    }
    single_line(context, || "the Authorization header".into(), a.raw.as_deref().unwrap_or(""))?;
    for e in &req.extra_lines {
        single_line(context, || "a header-area line".into(), &e.text)?;
    }
    Ok(())
}

/// Splits on `\r\n`, `\r` or `\n`.
fn split_lines(s: &str) -> impl Iterator<Item = &str> {
    s.split('\n').flat_map(|l| l.strip_suffix('\r').unwrap_or(l).split('\r'))
}

/// A description line as it must be written so it reads back as description:
/// when its first non-space character is `@` followed by a directive name, a
/// space goes after the `@` (`@timeout 1` becomes `@ timeout 1`), so neither
/// HttpDesk nor other clients read it as a directive. The OpenAPI generator
/// uses the same rule. Other lines are returned as they are.
pub fn description_line(line: &str) -> std::borrow::Cow<'_, str> {
    let body = line.trim_start();
    match body.strip_prefix('@') {
        Some(rest) if rest.starts_with(|c: char| !c.is_whitespace() && c != '=') => {
            format!("{}@ {rest}", &line[..line.len() - body.len()]).into()
        }
        _ => line.into(),
    }
}

/// `req`'s block as [`serialize`] writes it: its text as read (`raw`) where the
/// model still matches it, else rendered. A file's first block may lack its `###`.
/// History keeps it as a request's source text at send time.
pub fn request_text(req: &Request) -> String {
    let rendered = render_request(req);
    written_text(req, &rendered).map_or(rendered, Written::into_text)
}

/// A single request's text, as [`parser::parse_request`] read it: its `leading`
/// text, then its block as [`request_text`] writes it.
pub fn request_source(req: &Request) -> String {
    format!("{}{}", req.leading, request_text(req))
}

/// A request's block written into its text as read rather than rendered.
enum Written {
    /// With the line endings it was read with: as read, or with lines spliced in
    /// that take the request's own endings.
    AsRead(String),
    /// With lines written anew with `\n`, which take the file's ending.
    Anew(String),
}

impl Written {
    fn into_text(self) -> String {
        match self {
            Written::AsRead(t) | Written::Anew(t) => t,
        }
    }
}

/// `req`'s text as read, where the model still matches it (`rendered`), or with
/// only its scripts, or only its authorization and headers, written in place; `None` to render it.
fn written_text(req: &Request, rendered: &str) -> Option<Written> {
    let raw = req.raw.as_deref()?;
    if rendered_as_written(raw).as_deref() == Some(rendered) {
        Some(Written::AsRead(raw.to_string()))
    } else if let Some(text) = scripts_in_place(req, raw, rendered) {
        Some(Written::Anew(text))
    } else {
        auth_and_headers_in_place(req, raw).map(Written::AsRead)
    }
}

pub fn serialize(file: &HttpFile) -> String {
    let mut out = String::new();
    let mut prev_rendered = false;
    // In a file with mixed endings, text written anew gets the file's own (most lines'),
    // and what's kept as written keeps its `\r`s. Any other file is written with `\n`
    // here, and a CRLF one has every break turned to CRLF at the end.
    let mixed_crlf = file.mixed_endings && file.line_ending == LineEnding::Crlf;
    let eol = if mixed_crlf { "\r\n" } else { "\n" };
    let anew = |text: &str| -> String {
        match (file.mixed_endings, mixed_crlf) {
            (false, _) => text.to_string(),
            (true, false) => text.replace("\r\n", "\n"),
            (true, true) => text.replace("\r\n", "\n").replace('\n', "\r\n"),
        }
    };

    let in_place = file.header.raw.as_deref().and_then(|raw| Some((render_header_in_place(&file.header, raw)?, raw)));
    match in_place {
        Some((text, raw)) => {
            // Blank lines are dropped once nothing else is left, unless that's how the file was.
            if text == raw {
                out.push_str(&text);
            } else if !text.trim().is_empty() {
                out.push_str(&anew(&text));
            }
        }
        None => {
            out.push_str(&anew(&render_header(&file.header)));
            prev_rendered = !out.is_empty();
        }
    }
    for req in &file.requests {
        if req.blank_before {
            separate(&mut out, true, eol);
        }
        if !req.leading.is_empty() {
            separate(&mut out, prev_rendered, eol);
            out.push_str(&req.leading);
            prev_rendered = false;
        }
        let rendered = render_request(req);
        match written_text(req, &rendered) {
            Some(written) => {
                let as_read = matches!(written, Written::AsRead(_));
                let raw = written.into_text();
                separate(&mut out, prev_rendered, eol);
                // Only a file's first block may omit `###`; anywhere else it would
                // merge into the block before it.
                if !out.is_empty() && !parser::is_separator(&raw) {
                    out.push_str("###");
                    out.push_str(eol);
                }
                // As read (some lines perhaps spliced in with its own endings), or
                // with only its scripts written anew.
                if as_read {
                    out.push_str(&raw);
                } else {
                    out.push_str(&anew(&raw));
                }
                prev_rendered = false;
            }
            None => {
                separate(&mut out, true, eol);
                out.push_str(&anew(&rendered));
                prev_rendered = true;
            }
        }
    }

    if !file.trailing.is_empty() {
        separate(&mut out, prev_rendered || file.blank_before_trailing, eol);
        out.push_str(&file.trailing);
    }

    if file.line_ending == LineEnding::Crlf && !file.mixed_endings {
        out = out.replace('\n', "\r\n");
    }
    if file.bom {
        out.insert(0, parser::BOM);
    }
    out
}

/// The canonical rendering of a request block as written, rendered with its raw
/// text too, so it uses the same section order as the model it's compared with.
fn rendered_as_written(raw: &str) -> Option<String> {
    parser::parse_block(raw).map(|p| render_request(&Request { raw: Some(raw.to_string()), ..p }))
}

/// `raw` with its pre-request script and response handler replaced by `req`'s,
/// when those are all that was edited (Settings → Scripts): the rest of the
/// request keeps the layout it was written with. `None` when anything else
/// changed, or the edited text wouldn't read back as `req`.
fn scripts_in_place(req: &Request, raw: &str, rendered: &str) -> Option<String> {
    let (parsed, request_line) = parser::parse_block_at(raw)?;
    let (old_pre, old_handler) = (parsed.pre_script.clone(), parsed.response_handler.clone());
    if old_pre == req.pre_script && old_handler == req.response_handler {
        return None;
    }
    let edited = Request {
        pre_script: req.pre_script.clone(),
        response_handler: req.response_handler.clone(),
        raw: Some(raw.to_string()),
        ..parsed
    };
    if render_request(&edited) != rendered {
        return None;
    }
    let mut text = raw.to_string();
    // The handler first: it comes after the request line, so that line doesn't move.
    if old_handler != req.response_handler {
        text = splice_handler(&text, old_handler.as_deref(), req.response_handler.as_deref())?;
    }
    if old_pre != req.pre_script {
        text = splice_pre_script(&text, request_line, old_pre.as_deref(), req.pre_script.as_deref())?;
    }
    (rendered_as_written(&text).as_deref() == Some(rendered)).then_some(text)
}

/// The byte offset just past the last line of `text` that isn't blank.
fn content_end(text: &str) -> usize {
    let end = text.trim_end().len();
    text[end..].find('\n').map_or(text.len(), |i| end + i)
}

/// `block` with its response handler (`old`, which ends the block's content)
/// replaced by `new`. An added handler goes after a blank line, and a removed
/// one takes the blank lines before it along.
fn splice_handler(block: &str, old: Option<&str>, new: Option<&str>) -> Option<String> {
    let (before, after) = match old {
        Some(old) => {
            let at = block.rfind(old)?;
            (&block[..at], &block[at + old.len()..])
        }
        None => block.split_at(content_end(block)),
    };
    Some(match (old, new) {
        (_, None) => format!("{}{after}", &before[..content_end(before)]),
        (Some(_), Some(new)) => format!("{before}{new}{after}"),
        (None, Some(new)) => format!("{before}\n\n{new}{after}"),
    })
}

/// `block` with its pre-request script (`old`, written as one run of lines
/// above the request line) replaced by `new`. An added one goes just above the
/// request line, the `request_line`-th line of the block.
fn splice_pre_script(block: &str, request_line: usize, old: Option<&str>, new: Option<&str>) -> Option<String> {
    let line_at: usize = block.split_inclusive('\n').take(request_line).map(str::len).sum();
    let (at, len) = match old {
        Some(old) => (block[..line_at].find(old)?, old.len() + 1),
        None => (line_at, 0),
    };
    let new = new.map(|n| format!("{n}\n")).unwrap_or_default();
    Some(format!("{}{new}{}", &block[..at], &block[(at + len).min(block.len())..]))
}

/// `raw` with only its authorization and header lines changed, when those are all that
/// was edited: the rest of the request keeps every byte as written. A changed line is
/// rewritten where it stands and a removed one is deleted with its line break. A new
/// header goes after the header before it (the last header line, for one added at the
/// end), a new `Authorization` (or API key header) line first among the headers, and a
/// new `# @httpdesk-auth` line where a full render puts it: after the comments above
/// the request line. So a comment stays above the line it was above, and stays where it
/// is when that line goes, except a removed header's own `# @header` description lines,
/// which go with it. An API key sent in the query is a param of the request line: that
/// line is rewritten, when it is one line as a full render writes it. New lines take
/// the request's own line ending. `None` when anything else changed, or the edited text
/// wouldn't read back as `req`.
fn auth_and_headers_in_place(req: &Request, raw: &str) -> Option<String> {
    let (parsed, layout) = parser::parse_block_layout(raw)?;
    if parsed.headers.enabled != req.headers.enabled {
        return None;
    }
    let auth_changed = render_request(&Request { auth: parsed.auth.clone(), ..req.clone() }) != render_request(req);
    if parsed.headers == req.headers && !auth_changed {
        return None;
    }
    // An API key in the query is a param of the request line: that line is rewritten
    // when it is the request line as a full render writes it, on one line. Turned off,
    // the key is a turned-off query param, which only a full render writes.
    let in_query = |a: &Auth| a.kind == AuthKind::ApiKey && a.key_location == ApiKeyLocation::Query;
    let query_changed = auth_changed && (in_query(&parsed.auth) || in_query(&req.auth));
    if auth_changed && layout.api_key_lines.len() > 1 {
        return None;
    }
    if query_changed {
        let off = |a: &Auth| in_query(a) && !a.enabled;
        let one_line = layout.area.start == layout.request_line + 1;
        let canonical = raw.lines().nth(layout.request_line) == Some(request_line(&parsed).as_str());
        if off(&parsed.auth) || off(&req.auth) || !one_line || !canonical {
            return None;
        }
    }
    let as_written = Request { raw: Some(raw.to_string()), ..parsed.clone() };
    let unedited = Request { headers: parsed.headers.clone(), auth: parsed.auth.clone(), ..req.clone() };
    if render_request(&unedited) != render_request(&as_written) {
        return None;
    }

    let old = &parsed.headers.items;
    let new: Vec<&KeyValue> = req.headers.items.iter().filter(|h| !h.name.is_empty()).collect();
    let pairs = align_headers(old, &new);
    let section_off = usize::from(!req.headers.enabled);
    let header_line = |h: &KeyValue| {
        format!("{}{}: {}", marker(usize::from(!h.enabled) + section_off), h.name, h.value).trim_end().to_string()
    };

    let lines: Vec<&str> = raw.split_inclusive('\n').collect();
    // Each line as written, rewritten, or deleted (`None`); the lines added before the
    // first; and the lines added after each.
    let mut written: Vec<Option<String>> = lines.iter().map(|l| Some(l.to_string())).collect();
    let mut first: Vec<String> = Vec::new();
    let mut added: Vec<Vec<String>> = vec![Vec::new(); lines.len()];
    let rewritten = |at: usize, text: &str| {
        let line = lines[at];
        text.to_string() + &line[line.trim_end_matches(['\r', '\n']).len()..]
    };

    // The `# @httpdesk-auth` line: rewritten, removed, or added after the comments
    // above the request line (after its `###` line, else first, with none).
    let new_key_line = api_key_line(&req.auth);
    if api_key_line(&parsed.auth) != new_key_line {
        match (layout.api_key_lines.last(), new_key_line) {
            (Some(&at), Some(l)) => written[at] = Some(rewritten(at, &l)),
            (Some(&at), None) => written[at] = None,
            (None, Some(l)) => {
                let separator = lines.first().is_some_and(|l| parser::is_separator(l));
                match layout.last_comment.or(separator.then_some(0)) {
                    Some(at) => added[at].push(l),
                    None => first.push(l),
                }
            }
            (None, None) => {}
        }
    }
    // The `Authorization` (or API key header) line: rewritten, removed, or added
    // above the comments over the first header line; with no header lines, after the
    // header area's last line that stays (a turned-off query param), else first in it.
    let new_auth_line = auth_header_line(&req.auth).map(|(_, l)| l);
    if auth_header_line(&parsed.auth).map(|(_, l)| l) != new_auth_line {
        match (layout.auth_line, new_auth_line) {
            (Some(at), Some(l)) => written[at] = Some(rewritten(at, &l)),
            (Some(at), None) => written[at] = None,
            (None, Some(l)) => {
                let at = match layout.header_lines.first() {
                    Some(&at) => above_comments(&layout, at) - 1,
                    None => layout.anchors.last().copied().unwrap_or(layout.area.start - 1),
                };
                added[at].push(l);
            }
            (None, None) => {}
        }
    }

    // The request line, when the API key's param on it changed.
    if query_changed && request_line(&parsed) != request_line(req) {
        written[layout.request_line] = Some(rewritten(layout.request_line, &request_line(req)));
    }
    // A removed header's description lines (`# @header`) go with it, unless a header of
    // that name keeps a description.
    let described = |h: &KeyValue| !h.description.trim().is_empty();
    for (at, name) in &layout.header_doc_lines {
        let was = old.iter().any(|h| described(h) && h.name.eq_ignore_ascii_case(name));
        let stays = new.iter().any(|h| described(h) && h.name.eq_ignore_ascii_case(name));
        if was && !stays {
            written[*at] = None;
        }
    }

    let mut paired = vec![false; old.len()];
    for (h, i) in new.iter().zip(&pairs) {
        let Some(i) = *i else { continue };
        paired[i] = true;
        let o = &old[i];
        if (&o.name, &o.value, o.enabled) != (&h.name, &h.value, h.enabled) {
            let at = layout.header_lines[i];
            written[at] = Some(rewritten(at, &header_line(h)));
        }
    }
    for (i, _) in paired.iter().enumerate().filter(|(_, p)| !**p) {
        written[layout.header_lines[i]] = None;
    }

    // A header added before every kept one goes above the comments over the first of
    // them; with none kept, after the header area's last line that stays (auth, a
    // turned-off query param), else first in it.
    let first_kept = pairs.iter().flatten().map(|&i| layout.header_lines[i]).next();
    let start = match first_kept {
        Some(at) => above_comments(&layout, at) - 1,
        None => layout.anchors.iter().rev().find(|&&a| written[a].is_some()).copied().unwrap_or(layout.area.start - 1),
    };
    let mut after = start;
    for (h, i) in new.iter().zip(&pairs) {
        match i {
            Some(i) => after = layout.header_lines[*i],
            None => added[after].push(header_line(h)),
        }
    }

    let eol = request_eol(raw);
    let mut text: String = first.iter().map(|l| format!("{l}{eol}")).collect();
    for (line, added) in written.iter().zip(&added) {
        if let Some(line) = line {
            text.push_str(line);
        }
        for a in added {
            if !text.is_empty() && !text.ends_with('\n') {
                text.push_str(eol);
            }
            text.push_str(a);
            text.push_str(eol);
        }
    }
    // A request that ended without a line break still does, whatever its last line is now.
    if !raw.ends_with('\n') {
        if let Some(t) = text.strip_suffix('\n') {
            text.truncate(t.strip_suffix('\r').unwrap_or(t).len());
        }
    }

    let back = parser::parse_block(&text)?;
    // Comments are where they were written, whatever line they now sit above.
    if !back.extra_lines.iter().map(|e| &e.text).eq(req.extra_lines.iter().map(|e| &e.text)) {
        return None;
    }
    let expected = render_request(&Request { extra_lines: back.extra_lines.clone(), ..req.clone() });
    (render_request(&Request { raw: Some(text.clone()), ..back }) == expected).then_some(text)
}

/// The first of the header-area lines above `at` that are comments over it (`at` with none).
fn above_comments(layout: &parser::Layout, mut at: usize) -> usize {
    while at > layout.area.start && !layout.anchors.contains(&(at - 1)) {
        at -= 1;
    }
    at
}

/// The line break most of `text`'s breaks are: `\r\n` when more are than bare `\n`s.
fn request_eol(text: &str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    if crlf > text.matches('\n').count() - crlf {
        "\r\n"
    } else {
        "\n"
    }
}

/// For each of the `new` headers, the one of the `old` it is (an edit of), in order:
/// first the ones unchanged, then between those the ones with the same name, then
/// what's left by position. The rest of `old` were removed, the rest of `new` added.
fn align_headers(old: &[KeyValue], new: &[&KeyValue]) -> Vec<Option<usize>> {
    let mut pairs = vec![None; new.len()];
    align_level(old, new, 0..old.len(), 0..new.len(), 0, &mut pairs);
    pairs
}

fn align_level(
    old: &[KeyValue],
    new: &[&KeyValue],
    o: std::ops::Range<usize>,
    n: std::ops::Range<usize>,
    level: u8,
    pairs: &mut [Option<usize>],
) {
    if o.is_empty() || n.is_empty() {
        return;
    }
    if level == 2 {
        for (i, j) in o.zip(n) {
            pairs[j] = Some(i);
        }
        return;
    }
    let same = |a: &KeyValue, b: &KeyValue| match level {
        0 => (&a.name, &a.value, a.enabled) == (&b.name, &b.value, b.enabled),
        _ => a.name.eq_ignore_ascii_case(&b.name),
    };
    // Longest common subsequence of the two ranges.
    let (w, h) = (o.len(), n.len());
    let mut len = vec![vec![0usize; h + 1]; w + 1];
    for i in (0..w).rev() {
        for j in (0..h).rev() {
            len[i][j] = if same(&old[o.start + i], new[n.start + j]) {
                len[i + 1][j + 1] + 1
            } else {
                len[i + 1][j].max(len[i][j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let (mut from_i, mut from_j) = (0, 0);
    while i < w && j < h {
        if same(&old[o.start + i], new[n.start + j]) {
            align_level(old, new, o.start + from_i..o.start + i, n.start + from_j..n.start + j, level + 1, pairs);
            pairs[n.start + j] = Some(o.start + i);
            i += 1;
            j += 1;
            (from_i, from_j) = (i, j);
        } else if len[i + 1][j] >= len[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    align_level(old, new, o.start + from_i..o.end, n.start + from_j..n.end, level + 1, pairs);
}

/// Ensures `out` ends with a newline, plus a blank line when `blank` is set.
/// Ends `out` with a line break, and with `blank` a blank line too, each `eol` where added.
fn separate(out: &mut String, blank: bool, eol: &str) {
    if out.is_empty() {
        return;
    }
    if !out.ends_with('\n') {
        out.push_str(eol);
    }
    // Verbatim text with mixed line endings keeps its `\r\n`.
    if blank && !out.ends_with("\n\n") && !out.ends_with("\n\r\n") {
        out.push_str(eol);
    }
}

pub fn render_header(h: &FileHeader) -> String {
    let mut lines: Vec<String> = h.comments.clone();
    lines.extend(h.variables.iter().filter(|v| !v.name.is_empty()).map(render_variable));
    if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n") + "\n"
    }
}

/// Renders the header inside its original text so comments and blank lines stay
/// put: variable lines are updated in place (unchanged ones keep their bytes,
/// remaining ones follow the model's order), removed ones are dropped, and new
/// ones follow the last variable line. `None` when the comments were edited.
fn render_header_in_place(h: &FileHeader, raw: &str) -> Option<String> {
    if parser::parse_header(raw).comments != h.comments {
        return None;
    }
    let vars: Vec<&Variable> = h.variables.iter().filter(|v| !v.name.is_empty()).collect();
    let lines: Vec<(&str, Option<Variable>)> =
        raw.split_inclusive('\n').map(|l| (l, parser::parse_variable(l.trim()))).collect();

    // A variable line is kept while some model variable still has its name.
    let mut matched = vec![false; vars.len()];
    let kept: Vec<bool> = lines
        .iter()
        .map(|(_, orig)| {
            let Some(orig) = orig else { return false };
            let found = (0..vars.len()).find(|&j| !matched[j] && vars[j].name == orig.name);
            found.inspect(|&j| matched[j] = true).is_some()
        })
        .collect();
    let mut fill = vars.iter().zip(&matched).filter(|(_, m)| **m).map(|(v, _)| *v);
    let mut added = vars.iter().zip(&matched).filter(|(_, m)| !**m).map(|(v, _)| *v).peekable();
    let insert_after =
        lines.iter().rposition(|(_, v)| v.is_some()).or_else(|| lines.iter().rposition(|(l, _)| !l.trim().is_empty()));

    let mut out = String::new();
    let mut push_added = |out: &mut String| {
        for v in added.by_ref() {
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            out.push_str(&render_variable(v));
            out.push('\n');
        }
    };
    if insert_after.is_none() {
        push_added(&mut out);
    }
    for (i, (line, orig)) in lines.iter().enumerate() {
        if kept[i] {
            let v = fill.next()?;
            if orig.as_ref() == Some(v) {
                out.push_str(line);
            } else {
                out.push_str(&render_variable(v));
                if line.ends_with('\n') {
                    out.push('\n');
                }
            }
        } else if orig.is_none() {
            out.push_str(line);
        }
        if Some(i) == insert_after {
            push_added(&mut out);
        }
    }
    Some(out)
}

fn render_variable(v: &Variable) -> String {
    format!("@{} = {}", v.name, v.value)
}

fn marker(depth: usize) -> String {
    if depth == 0 {
        String::new()
    } else {
        format!("{}{} ", DISABLED_MARKER, "~".repeat(depth - 1))
    }
}

/// `name=value` as written in the file, escaping only what would change the query's
/// structure (ADR-0001).
pub(crate) fn render_param(p: &KeyValue) -> String {
    let name = escape(&p.name, Part::Name);
    if p.value.is_empty() {
        if p.equals {
            name + "="
        } else {
            name
        }
    } else {
        format!("{name}={}", escape(&p.value, Part::Value))
    }
}

/// The `# @httpdesk-auth apikey …` line above the request line, for API key auth.
fn api_key_line(auth: &Auth) -> Option<String> {
    if auth.kind != AuthKind::ApiKey {
        return None;
    }
    let loc = match auth.key_location {
        ApiKeyLocation::Header => "header",
        ApiKeyLocation::Query => "query",
    };
    Some(format!("# @{} apikey {} {}", AUTH_DIRECTIVE, loc, auth.key_name).trim_end().to_string())
}

/// The header-area line `auth` is sent in, with the name a comment above it is
/// attached to: its `Authorization` line (as written while it still carries the same
/// credentials), or its API key header line. Turned off, `#~ `-marked.
fn auth_header_line(auth: &Auth) -> Option<(&str, String)> {
    let as_written = auth.raw.as_ref().filter(|raw| {
        parser::parse_authorization(raw).is_some_and(|p| {
            (p.kind, &p.username, &p.password, &p.token) == (auth.kind, &auth.username, &auth.password, &auth.token)
        })
    });
    let (name, line) = match (auth.kind, as_written) {
        (AuthKind::Basic | AuthKind::Bearer, Some(raw)) => ("Authorization", format!("Authorization: {raw}")),
        (AuthKind::Basic, None) => ("Authorization", format!("Authorization: {}", render_basic(auth))),
        (AuthKind::Bearer, None) => {
            ("Authorization", format!("Authorization: Bearer {}", auth.token).trim_end().to_string())
        }
        (AuthKind::ApiKey, _) if auth.key_location == ApiKeyLocation::Header && !auth.key_name.is_empty() => {
            (auth.key_name.as_str(), format!("{}: {}", auth.key_name, auth.key_value).trim_end().to_string())
        }
        _ => return None,
    };
    Some((name, format!("{}{line}", marker(usize::from(!auth.enabled)))))
}

fn render_basic(auth: &Auth) -> String {
    let (u, p) = (&auth.username, &auth.password);
    let mut v = "Basic".to_string();
    if u.is_empty() && p.is_empty() {
        return v;
    }
    v.push(' ');
    // JetBrains and VS Code split `Basic …` at the first whitespace, so a username
    // with a space (or a password with edge whitespace) only survives pre-encoded.
    if u.contains(char::is_whitespace) || p.trim() != p {
        v.push_str(&base64::engine::general_purpose::STANDARD.encode(format!("{u}:{p}")));
    } else if !u.is_empty() && !p.is_empty() && !u.contains(':') {
        v.push_str(&format!("{u} {p}"));
    } else {
        v.push_str(&format!("{u}:{p}"));
    }
    v
}

/// The `# @httpdesk-disabled` line, if any section is off. Sections keep the
/// order (and spelling) of the line in the request's original text; sections
/// turned off since then follow, in canonical order (query, headers, unknown).
fn section_line(req: &Request, unknown: &[&str]) -> Option<String> {
    let mut rest: Vec<&str> = Vec::new();
    if !req.query.enabled {
        rest.push("query");
    }
    if !req.headers.enabled {
        rest.push("headers");
    }
    rest.extend(unknown);
    if rest.is_empty() {
        return None;
    }
    let mut names: Vec<String> = Vec::new();
    for t in req.raw.as_deref().map(parser::section_tokens).unwrap_or_default() {
        let name = if t == "params" { "query" } else { t.as_str() };
        if let Some(i) = rest.iter().position(|r| *r == name) {
            rest.remove(i);
            names.push(t);
        }
    }
    names.extend(rest.into_iter().map(str::to_string));
    Some(format!("# @{} {}", SECTION_DIRECTIVE, names.join(", ")))
}

/// The request line as a full render writes it: method, URL with the turned-on query
/// params (and an API key in the query, turned on), HTTP version.
fn request_line(req: &Request) -> String {
    let auth = &req.auth;
    let mut active: Vec<String> = req.query.active().map(render_param).collect();
    let api_key_query =
        auth.kind == AuthKind::ApiKey && auth.key_location == ApiKeyLocation::Query && !auth.key_name.is_empty();
    if api_key_query && auth.enabled {
        active.push(render_param(&KeyValue::new(&auth.key_name, &auth.key_value)));
    }
    let mut line = format!("{} {}", req.method.trim(), req.url.trim());
    if !active.is_empty() {
        line.push(if req.url.contains('?') { '&' } else { '?' });
        line.push_str(&active.join("&"));
    }
    if let Some(v) = &req.http_version {
        line.push(' ');
        line.push_str(v);
    }
    line
}

/// Canonical rendering of a single request block (always starts with `###`).
pub fn render_request(req: &Request) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(if req.name.trim().is_empty() { "###".into() } else { format!("### {}", req.name.trim()) });

    // A multi-line description entry becomes one `#` line per line.
    for c in req.comments.iter().flat_map(|c| split_lines(c)) {
        lines.push(if c.is_empty() { "#".into() } else { format!("# {}", description_line(c)) });
    }
    // Section names this version doesn't know, written back on the section line below.
    let mut unknown: Vec<&str> = Vec::new();
    for d in &req.directives {
        if d.name == SECTION_DIRECTIVE {
            unknown.extend(parser::section_names(&d.value));
            continue;
        }
        lines.push(if d.value.is_empty() { format!("# @{}", d.name) } else { format!("# @{} {}", d.name, d.value) });
    }
    let docs = [(PARAM_DOC_DIRECTIVE, &req.query.items), (HEADER_DOC_DIRECTIVE, &req.headers.items)];
    for (tag, items) in docs {
        for kv in items.iter().filter(|kv| !kv.name.is_empty()) {
            for l in kv.description.lines().map(str::trim).filter(|l| !l.is_empty()) {
                lines.push(format!("# @{tag} {}: {l}", kv.name));
            }
        }
    }
    lines.extend(section_line(req, &unknown));
    let auth = &req.auth;
    lines.extend(api_key_line(auth));
    lines.extend(req.variables.iter().filter(|v| !v.name.is_empty()).map(render_variable));
    if let Some(s) = &req.pre_script {
        lines.push(s.clone());
    }

    lines.push(request_line(req));
    let api_key_query =
        auth.kind == AuthKind::ApiKey && auth.key_location == ApiKeyLocation::Query && !auth.key_name.is_empty();

    // Header area as (anchor key, line): disabled query params, auth, headers.
    let mut area: Vec<(String, String)> = Vec::new();
    let section_off = usize::from(!req.query.enabled);
    for p in req.query.items.iter().filter(|p| !p.name.is_empty()) {
        let depth = usize::from(!p.enabled) + section_off;
        if depth > 0 {
            area.push((format!("&{}", p.name), format!("{}&{}", marker(depth), render_param(p))));
        }
    }
    if api_key_query && !auth.enabled {
        let p = KeyValue::new(&auth.key_name, &auth.key_value);
        area.push((format!("&{}", p.name), format!("{}&{}", marker(1), render_param(&p))));
    }

    if let Some((name, l)) = auth_header_line(auth) {
        area.push((name.to_string(), l));
    }

    let section_off = usize::from(!req.headers.enabled);
    for h in req.headers.items.iter().filter(|h| !h.name.is_empty()) {
        let depth = usize::from(!h.enabled) + section_off;
        area.push((h.name.clone(), format!("{}{}: {}", marker(depth), h.name, h.value).trim_end().to_string()));
    }

    // Extra lines go back above the line they preceded, else after the headers.
    for e in &req.extra_lines {
        let at = e.before.as_ref().and_then(|b| area.iter().position(|(k, _)| k.eq_ignore_ascii_case(b)));
        let item = (String::new(), e.text.clone());
        match at {
            Some(i) => area.insert(i, item),
            None => area.push(item),
        }
    }
    lines.extend(area.into_iter().map(|(_, l)| l));

    let body = &req.body;
    let body_text = body.text.trim_end_matches(['\n', '\r', ' ', '\t']);
    if body.is_present() && !body.enabled {
        for l in body_text.lines() {
            lines.push(if l.is_empty() { format!("{DISABLED_MARKER}|") } else { format!("{DISABLED_MARKER}| {l}") });
        }
    }
    if body.is_present() && body.enabled {
        let mut text = body_text.to_string();
        // Disabled multipart parts (`#~` lines) go in the header area as `#~=`,
        // because JetBrains sends comment lines inside a part (ADR-0003).
        if body.mode == BodyMode::Multipart {
            let (off, on): (Vec<&str>, Vec<&str>) = body_text.lines().partition(|l| l.starts_with(DISABLED_MARKER));
            lines.extend(off.iter().map(|l| format!("{DISABLED_MARKER}={}", &l[DISABLED_MARKER.len()..])));
            text = on.join("\n");
        }
        if !text.trim().is_empty() {
            lines.push(String::new());
            lines.push(text);
        }
    }
    if let Some(h) = &req.response_handler {
        lines.push(String::new());
        lines.push(h.clone());
    }
    lines.join("\n") + "\n"
}
