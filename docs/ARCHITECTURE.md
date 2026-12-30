# HttpDesk — Technical Architecture

This document covers the stack evaluation, the `.http` format strategy, the internal
model, disabled-component persistence, OpenAPI generation, filesystem sync, risks, and
the phased plan. It is the reference for decisions made in the code; when the code
and this document disagree, fix one of them. Terms in **bold** (**File variable**,
**Secret**, **Orphaned tab**) are defined in [GLOSSARY.md](../GLOSSARY.md).

---

## 1. Stack evaluation (Svelte 5 + Rust + Tauri 2)

| Concern | Assessment |
|---|---|
| **Tauri 2** | Good fit. Single binary per OS, uses the OS webview (WebView2 / WKWebView / WebKitGTK), so bundles are ~10 MB instead of Electron's ~150 MB. Async commands run on a Tokio runtime; synchronous commands run on the main thread. Anything that can be slow (sending a request, the resolved preview, opening a workspace, listing the tree, search, delete, OpenAPI loading and generation, fetching, copying or saving a response body, formatting a body, a hex dump) is therefore an async command or runs on the blocking pool, so the window stays responsive. Response bodies reach the webview as raw IPC responses (an `ArrayBuffer`), never inside a JSON reply ([ADR-0006](adr/0006-response-bodies-fetched-by-id.md)). Single-file reads and saves are quick synchronous commands. The capability system limits what the webview can do. |
| **Rust core** | `.http` parsing, serialization, variable resolution, execution and OpenAPI generation all live in a plain library crate (`crates/httpdesk-core`) with **no Tauri dependency**. It can be tested with `cargo test` and no window, and is reused by the `httpdesk` CLI (`crates/httpdesk-cli`). |
| **reqwest** | Chosen. Mature, async, supports rustls (no OpenSSL dependency, so cross-compiling is easy), custom methods, redirect policies, timeouts, custom root CAs, client identities (mTLS), and accepting invalid certificates. TLS and redirect settings can differ per request or environment, so a client is built for its settings, and the shell keeps idle ones in an `exec::ClientPool` keyed by everything a client is built from (redirects, timeouts, TLS verification, CA and client certificate files by path, size and modification time, and the proxy environment variables). Each send checks out a client no other send is using, or a new one when none is idle (at most 8 are kept idle), so a later send can go over a connection an earlier one left open and the Timing tab can say "reused". Each client carries timing hooks (a DNS resolver wrapper, a connector layer and a redirect-policy wrapper) that measure the final request's DNS, connect + TLS, waiting and download phases, and a cookie store; both are cleared at the start of each send. A client belongs to no workspace: each send hands its client the cookie jar of the Session it started in (none with `# @no-cookie-jar`), and the client lets go of it when the send ends, however it ends. |
| **Svelte 5** | Runes (`$state`, `$derived`) handle the deeply nested request model without a separate store library. It compiles to small, fast bundles. Plain Vite SPA, without SvelteKit (no routing or SSR needed). |
| **CodeMirror 6** | Used for the body editor, the response viewer (syntax highlighting, folding, **search**, virtualized rendering of large responses) the single-line URL editor and the variable-aware value fields (`VarField`, [controls.md](controls.md#varfield)), which share `{{variable}}` highlighting, hover cards and autocompletion. |
| **Webview differences** | The main cross-platform risk. WebKitGTK on Linux lags Chromium. We stick to well-supported CSS (flex/grid, custom properties) and avoid bleeding-edge APIs. The UI uses HttpDesk's own controls and bundled fonts instead of native form widgets and system fonts, so it renders the same in every webview ([ADR-0002](adr/0002-owned-controls-over-native-widgets.md)); the controls are described in [controls.md](controls.md). |

Rejected alternatives: Electron (size, needs a Node backend), a sidecar HTTP service
(the requirements forbid a separately managed backend), and SvelteKit (unnecessary).

### Layout

```
crates/httpdesk-text/   the .http text alone (no network, scripts, storage or async; re-exported by the core)
  model.rs              request/file model (serde, shared with the frontend as JSON)
  parser.rs             .http text → HttpFile
  serializer.rs         HttpFile → .http text (lossless for untouched requests)
  query.rs              query param escaping, unescaping and send-time encoding (ADR-0001)
  vars.rs               where {{variable}} references sit in text
  portability.rs        the portability table: each construct, how VS Code and Rider treat it, the docs that say so
crates/httpdesk-text-wasm/  httpdesk-text built to WASM for the dev mock only (never shipped)
crates/httpdesk-core/   pure Rust library — all domain logic + tests
  env.rs                http-client.env.json / http-client.private.env.json, per-directory lookup, gitignore check
  vars.rs               {{variable}} + dynamic variable resolution
  exec.rs               request preparation (shared by send and the resolved preview), execution via reqwest, send error classification
  exec/body.rs          response body: raw-byte count, Content-Encoding decoding, size limit
  exec/timing.rs        phase timing hooks (DNS, connect + TLS, redirects) for the Timing tab
  exchange.rs           named requests' latest exchanges (a Session section) and the Request variable paths read from them
  cookies.rs            Set-Cookie parsing, the Session's cookie jar, and the per-client store plugged into reqwest
  session.rs            the workspace Session: prompt answers, the cookie jar and latest exchanges, in memory only
  history.rs            History (ADR-0009): the SQLite store of every workspace's entries, a send's entry (Pending → NewEntry from a send::Attempt made for History, masked: credential headers, and the Secret values and prompt answers the send resolved), list (each entry with its link: file, `# @name`, method and URL as written) and get (an opened request's body as the live 64 KB preview, marked when the 10 MB cap cut it off), the 10 MB body cap (a request body that isn't all text kept as its echo alone), retention (trim; one rule for "the same request", `REQUEST_IDENTITY_COLUMNS`, which the page's `historyLinkKey` applies to entries' links), delete and clear, a Terminal send's mark (`Origin`), and the store's migrations (`MIGRATIONS`, by `user_version`: append only)
  body_format.rs        lossless JSON Beautify/Minify/Pretty: re-indents tokens, never re-parses numbers; Compare's text (keys sorted)
  body_format/          xml.rs (XML formatter, same approach), hex.rs (Hex view dump)
  live.rs               what the `httpdesk` CLI and the running app say to each other (ADR-0016): the request, the reply, the error codes and their exit codes, a Terminal's token; no socket code
  json_filter.rs        RFC 9535 JSONPath filter bar: matches copied from the body's own text; shape summary for key completion
  tls_probe.rs          why a server's certificate was rejected (self-signed, expired)
  openapi/              OpenAPI 3.0/3.1 loading, validation, generation
  workspace.rs          tree listing, search, find usages, ignore rule, atomic writes
  references.rs         a Request file's Undefined variables, Circular references and shared `# @name`s for one environment, with no Session (what `httpdesk check` reports); the names a workspace's scripts store as Global variables
crates/httpdesk-cli/    the `httpdesk` command-line program (Cargo binary `httpdesk-cli`), on the core and text crates only; see "The `httpdesk` CLI"
  main.rs               commands, `--help`, `--version`, exit codes (`Outcome`, core's `live::Outcome`)
  check.rs              `httpdesk check [--json] [--env <name>] [--portability <editors>] [path…]`: which Request files, their findings by file then line
  references.rs         what `check` resolves references against: each file's workspace (its root), the environment its folder gets (or the environment file that can't be read), the Global variables its scripts store
  report.rs             `Finding` (one problem or Portability note in one file) and its two forms: a line, and JSON
  app_settings.rs       what the CLI reads of the app's settings.json (read-only): the workspaces the app opened, the Portability editors turned on
  live.rs               the live commands' way to the running app: the Terminal's socket and token, one request and one reply; "not connected" and the exit codes
  status.rs             `httpdesk status`
  open.rs               `httpdesk open`
  address.rs            how a live command names a request (`<file>#<request>`) and a path: absolute to the app, from the working directory when printed
  problems.rs           `httpdesk problems [--json]`: the Problems panel's list, printed as `check` prints findings
  send.rs               `httpdesk send [--full] [--json] <file>#<request>`: asks for a Terminal send, prints its result
  select.rs             `send`'s and `response`'s selectors (`--jsonpath`, `--header`, `--status`): the values to print in place of the whole result
  guide.rs              `httpdesk guide`: prints a part of the guide built from `guide.md`: the core or a topic
  guide.md              the guide's prose, with a `<!-- generated: … -->` line where each table goes and a `<!-- topic: … -->` line where each part starts
  build.rs              makes the guide's tables from their single sources and fills them into `guide.md`; writes the guide with and without the live commands' section
  src/run.rs            `httpdesk run`: a Terminal run of files, folders and requests, its rows and exit codes (`report`, shared with `runner`)
  src/runner.rs         `httpdesk runner`: the current Run, whoever started it (read only)
  tests/cli/            the built program run as a process against fixture workspaces (`support.rs`: `Workspace`, `Run`) and, for the live commands, a fake app (`fake_app.rs`)
  tests/fixtures/       the CLI's fixture workspaces, one folder each
  tests/app-settings-defaults.json  the app's defaults for the settings the CLI reads, which both sides are tested against
src-tauri/              thin Tauri shell: commands, app state
  confine.rs            workspace confinement for every path a command receives
  watcher.rs            file watcher
  self_writes.rs        self-write suppression for the watcher
  deleting.rs           trash, restore from the trash (Undo of a Delete, never over anything), and the confirmed permanent delete
  bodies.rs             response bodies by response id, with their content type and kind, kept until the webview releases them (ADR-0006)
  history.rs            History's own thread: located in the config folder once at setup, opens the store there on first use, writes (then applies retention) and reads in order
  json_docs.rs          the last few bodies parsed as JSON (each with its shape summary), by response id, for the filter bar
  copying.rs            Copy body: puts a kept body on the clipboard (text, or base64 for a binary kind)
  quit.rs               macOS ⌘Q / Dock Quit always go through the window-close flow
  menu.rs               native menu bar: builds the layout the page sends, reports clicks, greys out, ticks and relabels items (Linux's Edit → Undo: "Undo Delete", "Undo Discard") (ADR-0005)
  menu_theme.rs         Windows: puts the menu dropdowns (and Alt+Space) in the Theme setting through uxtheme's preferred app mode; nothing elsewhere (ADR-0011)
  theme.rs              creates the main window in the saved theme and zoom (no dark flash or 100% jump at start-up); set_window_theme
  theme-boot.js         the window's initialization script: sets data-theme before first paint
  window_state.rs       remembers the window's size, position, maximised and fullscreen state
  layout.rs             each workspace's Layout, one JSON file per workspace in `<config>/layouts/`
  opening.rs            what the shell opens itself: a script file in the default editor, and an http(s) link from Terminal output in the browser
  terminals.rs          Terminals (ADR-0012): each a shell in a PTY (`portable-pty`), its output batched to its own `ipc::Channel` and held back to what the page has drawn; start, write, ack, resize, close (kill and reap), foreground (the program running in it), close all
  terminals/naming.rs   what the program in a Terminal's foreground is called: the word typed to start it, as far as the OS says
  terminals/agent.rs    Ask agent's typed line (ADR-0018): the Agent command with the prompt quoted for the Terminal's shell, and which writes to a Terminal are the emulator's own answers, not typing
  live.rs               the socket programs in Terminals reach the app by (ADR-0016): checks a request's version and token, forwards the command to the page, returns the page's reply; see "Terminals driving the app"
  live/unix.rs          the Unix domain socket: its folder, the stale ones, the listening thread
  live/windows.rs       the Windows named pipe: its random name, its access list for the user alone, an instance per connection
  cli.rs                where Terminals find the `httpdesk` CLI (its own `cli/` folder under the app's resources, else beside the app's program in development; the Standalone build writes the copy it carries beside its settings) and the PATH and `HTTPDESK_CLI` a Terminal gets for it
src/                    Svelte 5 frontend
  lib/terminals.svelte.ts  the workspace's Terminals as the page has them: each one's xterm.js emulator and its DOM, kept outside the Terminal panel so hiding it ends nothing; the one place they are asked which program each runs
  lib/askAgent.ts          Ask agent (ADR-0018): the Agent command presets, and the prompt builder, a pure function from what the user was looking at (`AskContext`) and their ask to the prompt, which never holds values
  lib/terminalCommands.svelte.ts  the commands programs in Terminals run (ADR-0016): takes each one the shell forwards, does it under a menu command's rules, replies
  lib/terminalAddress.svelte.ts   finds the request or Request file a Terminal's command names (`{ file, request }`), refusing one outside the workspace, missing or ambiguous
  lib/terminalRefusal.ts          the error codes a Terminal's command is refused with, and `Refusal`
  lib/terminalSend.svelte.ts  `httpdesk send` in the page (ADR-0016): finds the request named, sends it from its tab through the store's one send flow, builds the result (`SendResult`)
  lib/terminalRun.svelte.ts   `httpdesk run` and `httpdesk runner` in the page: a Terminal run through the Runner store (`runForTerminal`), its rows (`RunRow`), refusals and what a Pending run waits on
  lib/tabStrip.ts          the keys of a strip of closable tabs: the file tabs and the Terminal tabs
  lib/terminalKeys.ts      which keys a focused Terminal takes and which stay the app's, per OS (ADR-0005's amendment)
  lib/terminalSummary.ts   what the bottom bar's Terminal slot says: the count of Terminals, and the program one runs
  lib/terminalTab.ts       what a Terminal's tab says and its tooltip: its Terminal name, else its Terminal title, else its program, else its shell; cleaning a title
  lib/terminalLinks.ts  links in Terminal output: ⌘/Ctrl-click opens an http(s) URL through the shell
  components/TerminalTabs.svelte  the Terminal panel's tabs in the panel area's header: one per Terminal (`terminalTab`), renamed in place, with a context menu (Rename…, Close), and New Terminal
  components/AskAgent.svelte  the Ask agent popover (ADR-0018), the one every entry point opens (`app.askAgentAbout`): what the agent is told, the editable ask, "See what it's told", the split "Ask <agent> ▾" button; Enter starts, Esc cancels
  components/AgentCommandChoice.svelte  choosing the Agent command: a known agent with its command line, or Custom (Settings → General)
  components/TerminalPanel.svelte  the Terminal panel: shows the active Terminal; showing it with none starts one; the Terminal's context menu
  lib/history.svelte.ts History as the page sees it: each History view (`HistoryViewId`: a tab's, the sidebar's) and the entry it opened, what Compare compares an entry with (`compareTarget`), comparisons, a restored tab's last response, deleting and clearing (Restore request is `app.restoreRequest`)
  components/HistoryView.svelte, HistoryList.svelte  a History view, shared by both: filters (status class, text), pages, opening an entry, the row menu (Open, Compare, Delete), Compare selected, and (the sidebar's only) Clear workspace history; and its rows
  components/RequestHistory.svelte  the request's History view in the response pane
  components/WorkspaceHistory.svelte, HistoryEntryView.svelte  the sidebar's History view (the whole workspace's, where Focus History puts focus), and an entry opened from it (with Restore request)
  components/HistoryOff.svelte  what a History view shows while the History switch is off, linking to the setting
  components/HistorySettings.svelte  Settings → History: the History switch, retention's limits, where History is kept, Clear all history
  lib/compare.ts, components/CompareView.svelte  Compare: two responses' bodies and headers in CodeMirror's merge view; bodies over 1 MB aren't compared, only their headers
  lib/layout.ts, lib/layoutStore.svelte.ts  the Layout's shape and paths; the Layout store (saving as it settles, restoring when a workspace opens)
  lib/tabView.ts        a tab (`Tab`: a `RequestTab` with its view, request section and response view, or a file view's `FileTab`; `newTab`, `newFileTab`)
  components/FileView.svelte  a file view: the whole `.http` file as one editable text (#166)
  lib/textViews.svelte.ts  text typed in a document's views (a request's Source view, the file view): reading it in, what doesn't parse, the read-only locks and the refusals (#163, #164, #166, #174)
  lib/snapshots.svelte.ts  a document's requests and file as JSON, kept by Svelte, for dirty checks and `FileStamp`
  lib/splice.ts         the shared start and end of an old and a new sequence (`sharedEnds`): only the span between is replaced
vendor/serde_json_path_core/  patched copy (exact number comparisons in filters; see its PATCHED file)
```

---

## 2. `.http` parsing and serialization strategy

No existing Rust crate parses `.http` files and also round-trips them faithfully, so we
use a **hand-written, line-oriented parser**. The format is line-based and simple; a
parser-combinator or grammar library would add complexity without much benefit.

### Grammar handled (union of JetBrains HTTP Client and VS Code REST Client)

```
file          := block ( SEPARATOR block )*
SEPARATOR     := line starting with "###"  (text after it = request name, JetBrains style)
block         := preamble request-line query-cont* header-line* [ blank body ] [ handler ]
preamble      := ( blank | comment | directive | file-variable | pre-script )*
comment       := ("#" | "//") text
directive     := ("#" | "//") [ " " ] "@" key [ value ] e.g. # @name, # @no-redirect, # @timeout 30
file-variable := "@" name "=" value                     (VS Code; JetBrains calls these "in-place variables")
pre-script    := "<" "{%" … "%}" | "<" path             (JetBrains; preserved verbatim; runs before the request is built)
request-line  := [ METHOD ] URL [ HTTP/version ]        (METHOD defaults to GET; custom methods allowed)
query-cont    := indented line starting with "?" or "&"
header-line   := Name ":" value | comment | disabled item (§5)
body          := everything up to a response handler or end of block
handler       := "> {% … %}" | "> path.js" | ">> file" | ">>! file"   (at column 0; preserved verbatim;
                 "> {% %}" runs after the send in a Trusted workspace, §8 Scripts)
```

A directive's `@` comes right after the comment prefix or one space. A comment indented
further (`#   @x`) is description text, never a directive.

Every `@name = value` line is a **File variable**, wherever it is written. A handler
starts only at column 0, as in the JetBrains grammar, so an indented `>` or `>>` line
is body content.

A block containing no request line (e.g. a `### Section` divider holding only comments)
is kept verbatim and attached to the following request as `leading` text, or to the end
of the file as `trailing` text. If the text before the first `###` has no request line,
it becomes the **file header**: its `@name = value` lines are File variables and every
other non-blank line is kept as a comment line. If it does have a request line, it is the
file's first request, written without a `###`.

### Lossless round-trip

The parser stores each request's original text in `Request.raw`. On save the serializer
re-parses `raw`, renders it and the edited model canonically, and compares the two.
**If the request is semantically unchanged, the original bytes are emitted unchanged.**
Only requests the user actually edited are re-emitted in canonical form. Effects:

* Opening and saving an untouched file is byte-identical, for any text: LF, CRLF, mixed
  line endings, a UTF-8 BOM, no final newline, and text that doesn't parse cleanly
  (unreadable lines are kept verbatim in `ExtraLine`s, `leading` and `trailing` text).
  `tests/round_trip.rs` pins this for every `.http` file in the repository and, with
  proptest, for arbitrary `.http`-shaped text, whole files and single requests
  (`parse_request` / `request_source`). Blank lines that are the only content before
  the first `###` are kept.
* Hand-written formatting, alignment and comments in requests you didn't touch survive a
  GUI edit elsewhere in the file.
* An edit that changes only a request's scripts (Settings → Scripts) is written into the
  original text: the pre-request script and response handler are spliced in place, so the
  rest of that request keeps its formatting too (`scripts_in_place` in the serializer).
* An edit that changes only a request's authorization and headers (a request tab, a
  Multi-request edit, the Auth configuration rename, Rename variable) changes only those
  lines (`auth_and_headers_in_place`): a changed line is rewritten where it stands (a
  replaced `Authorization` line keeps its place among the headers), a removed one is deleted
  with its line break. A new header goes after the header before it in the list (after the
  last header line when added at the end, after the request line or the `Authorization` line
  when there were none); a new `Authorization` line, or API key header line, goes first in
  the header area (above the comments over the first header; after any turned-off query
  params when there are no headers); a new `# @httpdesk-auth apikey` line goes where a full
  render puts it relative to the request line: after the comments above it (after `###`, or
  first, with none). Switching between a header-borne type and API key rewrites the auth line
  in place and adds or removes the `# @httpdesk-auth` line. Repeated headers are matched by
  position. A header-area comment stays above the line it was above, and stays put when that
  line is removed; a removed header's own `# @header` description lines go with it. API key
  auth sent in the query is a param of the request line: setting, changing or removing it
  rewrites that line (and its `# @httpdesk-auth` line), when the request line is one line
  written as a full render writes it. New lines take the request's own line ending, and in
  a file with mixed endings every other line keeps its own. The path is chosen by what
  changed: an edit alongside any other edit, or one the text can't hold without changing
  another line (turning the Headers section on or off, which marks every header line, a
  stale `@httpdesk-disabled headers`, a query API key on a multi-line or restyled request
  line or turned off, two `# @httpdesk-auth` lines, or text that wouldn't read back as the
  request), is rendered as below. The parser
  reports where the header, authorization and preamble comment lines are (`parser::Layout`).
* Diffs in source control stay small.

**Line endings.** The parser counts CRLF and bare LF line breaks. The ending most breaks
have is the file's (`line_ending`; CRLF only with more CRLF than LF). A file with only CRLF
breaks is normalized to LF in memory and the whole file is written back with CRLF. A file
with mixed endings (`mixed_endings`) isn't normalized: every `\r` stays in the verbatim
text, so what isn't edited saves back as written, byte for byte, and text written anew (an
edited or added request or header, a `###` or blank line put between blocks) gets the
file's ending. The file view and Source view keep each line's own ending too (see
"Line endings in the views" below).

**Byte order mark.** A leading UTF-8 BOM is stripped before parsing, so it can't hide
the first request's `###` or method, and is recorded in `HttpFile.bom`. Saving writes it
back.

**Edited requests** are re-rendered, but keep what HttpDesk didn't touch:

* Unrecognized header-area lines (comments) stay above the header or disabled query
  param they preceded (`ExtraLine.before`), or go after the headers if that item is gone.
* Unknown directives, unrecognized `@httpdesk-auth` / `@httpdesk-disabled` values and
  `# @param` / `# @header` docs with no text are kept. The `@httpdesk-disabled` line keeps
  the order of the original line (read from `Request.raw`); sections turned off by the
  edit follow it.
* The `Authorization` header is written as it was (`Auth.raw`, e.g. pre-encoded base64)
  for as long as it still parses to the same credentials.
* A description with several lines is written as one `#` line per line. A description
  line whose first non-space character is `@` followed by a name is written as `@ name`
  (the OpenAPI generator's rule, one shared helper), so no client reads it as a directive.

**File header.** An edited header is rendered inside its original text (`FileHeader.raw`):
comments and blank lines stay put, unchanged variable lines keep their bytes, removed
ones are dropped, and new ones go after the last variable line. If the header's comments
were edited, the header is rebuilt from the model (comments, then variables).

**Separators.** Only a file's first block may omit `###`. When a request without one
would no longer be first (a request was inserted, duplicated or moved before it), the
serializer writes `###` in front of it, so the two never merge.

**Save-time safeguard.** `try_serialize`, which `save_http_file` and OpenAPI generation
use, refuses a model that would change the file's structure, and the file is left
untouched. It refuses line breaks in single-line fields (name, method, URL, HTTP version,
directives, variable names and values, query param and header names and values, auth
fields, `Auth.raw`, extra lines, file-header comments). It also refuses variable names
that wouldn't read back as variables, API key names with whitespace, header names
(including an API key sent as a header) that contain whitespace or `:`, or start with
`//`, `#`, `~`, `|`, `&` or `?`, a method containing whitespace, a query param name
containing `:` while it has a description (`# @param` splits at the first `:`), and a
Basic auth username containing `:` (RFC 7617 can't represent it). The error names the
request and the field. This backs up the UI, which checks header, API-key, Basic
username and variable names as you type and edits single-line fields in plain inputs or
single-line editors (the URL bar, VarField) that can't hold a line break. Body text is written as is. A body line that `.http` would read as syntax (a
`###` separator, or a column-0 `>>`, `> {%` or `> file.js` handler) gets an inline
warning in the body editor instead.

### Parse problems

`parse_with_problems` (a file) and `parse_request` (a single request's text) return
what `parse` builds plus a list of `Problem`s: line and column (1-based, the column in
characters), severity, code and message. Reporting never changes what is built. Codes:

| Code | Severity | When |
|---|---|---|
| `unparseable-request-line` | error | The request line's URL has whitespace outside `{{ }}`, so it isn't `[METHOD] URL [HTTP/version]`. |
| `header-after-body` | warning | Each `Name: value` line (an RFC 9110 token name at column 0, not a `://` URL) that the body starts with, unless the request's Content-Type names a body that may start with one: only a request with no Content-Type, or a JSON, XML or form one, reports it (a text or YAML body doesn't). |
| `text-after-request` | error | In a single request's text (`parse_request`, a Source view): a `###` after the request's block. The text from there on is kept as `following` (its requests and the text after them, their own problems reported too), so the text reads as not parsing and Save as written adds it to the file after the request. |
| `unknown-directive` | warning | A `# @tag` above the request line that JetBrains, VS Code and HttpDesk all ignore (`KNOWN_DIRECTIVES`, matched ignoring case). |
| `not-a-file-line` | warning | A `<path` or indented `< path` line (no space or tab after the mark, or not at column 0) in a body of that one line or a multipart body, the only bodies HttpDesk read files from before [ADR-0010](adr/0010-file-lines-read-where-both-editors-read-them.md): it's sent as text, as both editors send it, and the message says how to write the File line. In a body with other lines it isn't reported, so a multi-line XML start tag such as `<soap:Envelope` isn't flagged. |
| `commented-out-body` | warning | A body in which every non-blank line is a plain `#` comment (not a `#~` line), reported at the body's first line: it's still sent as the body. The message names the `#~|` form, written right under the headers with no blank line, that switches a body off. A body with one real line among its comments isn't reported. |
| `commented-out-header` | warning | A plain `#` line in a request's header area (after the request line, before the blank line) whose text after the `#` is `Name: value` shaped (an RFC 9110 token name, not a `://` URL), so it would read as a header without the `#`. HttpDesk reads it as a comment, not as a switched-off header; the message names the `#~ Name: value` form. `#~`, `#~~`, `#~|` and `#~=` lines, `//` comments and comments above the request line aren't reported. |

Blocks with no request line (the file header, `leading` and `trailing` text) report nothing.

`request_problems(req)` (also a shell command and a WASM entry) reads a request's text
as the Source view shows it (`request_source`: as written while it matches, else rendered), so an edited request is read as it now
is, and gives its problems and the files its body is read from (`BodyFile`: the path
as written, and the `missing-file` error to report at the `< path` line if it doesn't
exist), found as the sender finds them (`parser::body_lines_with_files`: every File line of
an enabled body, a form body's included). The parser can't tell whether a file exists: the
page asks the shell (`body_file_exists`, relative to the `.http` file's folder as
`exec::body_file_path` resolves it, variables resolved by the page) and keeps the
answer per path (`src/lib/problems.svelte.ts`). The check strip lists both as
`problem` checks, by line, and the Source view underlines them
(`src/lib/codemirror/underlines.ts`), as it does Undefined variables and a duplicate
`# @name`. None of them blocks the send.

**The Problems panel** (`ProblemsPanel.svelte`, a panel of the panel area beside the
Session and Runner panels; View → Show Problems (⇧⌘M / Ctrl+Shift+M), or Problems
in the bottom bar, which shows the count) lists every `.http` file in the workspace with problems or lines that behave
differently in VS Code or Rider, grouped by file, each entry with its line in the file
and its message; clicking one opens the file's file view at that line
(`openFileView(path, { line })`). The shell reads them off the main thread:
`workspace_problems { open }` reads every file (`workspace::problems`, files as the
explorer lists them), and `file_problems { path, text?, file? }` one file again
(`workspace::file_problems`: `text_problems(text)`, the parser's problems and body files
placed in the file's text, each body file without a `{{variable}}` looked for as a send
looks for it, and `portability(text)` kept to the jetbrains-only and vscode-only lines).
A file whose text has a `{{reference}}` or a `@name` comes with what it reads as
(`FileProblems.file`), even with nothing else to list: the page finds its Undefined
variables and the `# @name`s its requests share itself, as it knows each folder's
environments, the selected one and the Session's Global variables, with the check
strip's own rules (`referenceChecks`, placed in the text by `fileUnderlines`).
An open document is read as the app has it, unsaved edits included: its file view's
text while that stands for the file (text that doesn't parse too), else its file, with
each request whose Source view holds text that doesn't parse as that text is written
(what Save as written would save; `app.texts.openText`). The
page's side (`src/lib/workspaceProblems.svelte.ts`, a host-backed store like the Layout's)
reads the whole workspace when it opens and when the watcher reports a folder, one file
when the watcher reports it, and an open document 300 ms after its edits pause (`track`,
from an effect, comparing each document's kept JSON strings, `openVersion`, rather than
stringifying it). It owns the panel's list and the count (`list`, `count`, which
the bottom bar and the panel area's Problems tab read). The list is live; the
count follows it once it has stopped changing for 300 ms (`PROBLEMS_COUNT_SETTLE_MS`,
a `Settled` value from `src/lib/settled.svelte.ts` that the store tracks from an effect,
`settle`), so it doesn't flicker as you type (#217): `src/lib/problemsList.ts` turns each file into its
entries, its summary ("2 lines behave differently in VS Code") and its part of the count
(the problems and Undefined variables, and the differing lines once the portability
setting makes them warnings). Portability notes follow `app.portability`: a file's rows
and summary only for the editors turned on in Settings → Portability, at its level, and
none while both are off; its memo lists a file again when an editor is switched. A body file
path with variables is never reported missing here, as it depends on the environment.

---

## 3. Internal request model

The canonical model lives in `model.rs` and is serialized to the frontend as camelCase
JSON (TypeScript mirror: `src/lib/types.ts`).

```rust
HttpFile {
    header: FileHeader { comments, variables: Vec<Variable>, raw: Option<String> },
    requests: Vec<Request>,
    trailing: String,           // non-request text after the last request
    line_ending: Lf | Crlf,     // most breaks' ending: what text written anew gets
    mixed_endings: bool,        // both CRLF and LF: read as written, each `\r` kept
    bom: bool,                  // the file started with a UTF-8 BOM
    blank_before_trailing: bool, // as a request's `blank_before`, for `trailing`
}

Request {
    name: String,               // "### name"
    comments: Vec<String>,      // description lines above the request line
    directives: Vec<Directive>, // # @name, @no-redirect, @timeout, unknown ones preserved
    variables: Vec<Variable>,   // File variables declared inside this block
    pre_script: Option<String>, // verbatim
    method: String,             // GET, POST, … or any custom token
    url: String,                // WITHOUT the query string
    http_version: Option<String>,
    query: KvSection,           // { enabled, items: Vec<KeyValue> }
    headers: KvSection,         // { enabled, items: Vec<KeyValue> }
    auth: Auth,                 // { enabled, kind: None | Basic | Bearer | ApiKey, …, raw }
    body: Body,                 // { enabled, mode, text }
    extra_lines: Vec<ExtraLine>,// unrecognized header-area lines: { text, before }
    response_handler: Option<String>, // verbatim "> {% … %}" / ">> file"; response_handler_parts() is the form that runs
    leading: String,            // verbatim non-request blocks preceding this request
    raw: Option<String>,        // original text, enables lossless round-trip
    blank_before: bool,         // a reorder put it next to other text: write a blank line before it
}

KeyValue {
    enabled: bool,
    name: String,               // decoded (query params: see §10)
    value: String,
    description: String,        // "# @param name: …" / "# @header Name: …"
    equals: bool,               // query only: an empty value is written "name=", not "name"
}
```

`Auth` keeps the fields of every kind (`username`, `password`, `token`, `key_name`,
`key_value`, `key_location`), so switching kinds in the GUI doesn't lose typed values;
only the fields of the current kind are written. `Auth.raw` is the `Authorization` value
as written in the file.

`Body.mode` ∈ `none | json | xml | text | formUrlEncoded | multipart | file | raw`. The
body is always stored as `.http` body **text**. The structured editors (form fields,
multipart parts, file picker) parse and rebuild that text, so whatever the GUI produces
is the same body JetBrains or VS Code would send. A disabled form field or multipart part
is held in that text as `#~` lines, in place (§5).

---

## 4. Mapping GUI components to `.http` syntax

| GUI component | `.http` representation |
|---|---|
| Name | `### Get user by id` (JetBrains name). An existing `# @name id` is kept as a directive. |
| Description | Plain `#` comment lines above the request line, one per line of the description |
| Method + URL | Request line `GET {{baseUrl}}/users/{{id}}` |
| Query params (enabled) | Appended to the URL: `?page=1&size=10`. Indented multi-line `?`/`&` continuation lines are also parsed. Characters that would change the query's structure are percent-escaped in the file; the rest is encoded at send time ([ADR-0001](adr/0001-query-encoding.md), §10). |
| Path params | `{{var}}` placeholders, values from File variables / environment |
| Headers | `Name: value` lines |
| Param / header descriptions | `# @param limit: Max results` / `# @header X-Trace: Correlation id` lines in the comment block above the request line. Repeated lines append. Docs that match no item, or have no text, are kept as directives. Both tools ignore these unknown tags (verified in JetBrains CLI 2026.3; VS Code source). They are never placed between query or header lines, where JetBrains breaks: see [research/http-comment-compat.md](research/http-comment-compat.md). |
| Auth: Basic | `Authorization: Basic {{user}} {{password}}` (the space-separated form both clients accept and encode); §10 lists the other forms written. `user:pass` and pre-encoded base64 are also parsed. |
| Auth: Bearer | `Authorization: Bearer {{token}}` |
| Auth: API key | A header or query param plus `# @httpdesk-auth apikey header X-API-Key` |
| Body | Text after the blank line. `< ./file.json` file references (the space after `<` is optional) and multipart bodies use standard syntax. |
| Settings | `# @no-redirect`, `# @timeout 30`, `# @connection-timeout 5` (standard JetBrains directives; see §10). `# @no-auto-encoding` and `# @no-cookie-jar` are kept and honoured at send, and a request marked `# @no-log` is never recorded in History. |
| File variables | `@baseUrl = https://api.example.com`, anywhere in the file; the GUI's file variables are written at the top of the file. |
| Environments | `http-client.env.json` + `http-client.private.env.json` (JetBrains convention) |

Basic and Bearer auth are recognized automatically from the `Authorization` header, so
existing files get a populated Auth tab with **no metadata**. Any other `Authorization`
scheme (Digest, AWS, …) stays a plain header.

---

## 5. Persisting enabled/disabled state

### Design goals

1. Other clients (JetBrains, VS Code) must **not send** disabled components.
2. HttpDesk must recover the exact enabled/disabled configuration.
3. Use standard comment syntax; add as little metadata as possible.

### The `#~` marker

A disabled component becomes a **line comment starting with `#~`**, placed in the header
area (between the request line and the blank line). Both JetBrains and VS Code treat
`#` lines there as comments, so they ignore them, while HttpDesk recognizes the tilde as
"commented out by HttpDesk".

```http
### List pets
GET {{baseUrl}}/pets?limit=20
#~ &status=sold
Accept: application/json
#~ X-Debug: true
#~ Authorization: Bearer {{token}}
```

| Disabled item | Line |
|---|---|
| Header | `#~ Name: value` |
| Query parameter | `#~ &name=value` |
| Authentication | the auth header/param line prefixed with `#~ ` |
| Body (whole) | every body line prefixed with `#~| `, kept in the header area (no blank line before it, so it can never be sent as a body by any client) |
| Form-urlencoded field | `#~ &name=value` **in the body**, where the field was (`#~ name=value` on the first line). The first field sent is written without `&` |
| Multipart part | every line of the part, its `--boundary` line included, prefixed with `#~=` in the header area |

Disabled form fields and multipart parts are placed differently because JetBrains treats
comments differently in the two bodies: it drops them from a form body but sends them as
part content in a multipart body ([ADR-0003](adr/0003-disabled-form-fields-and-multipart-parts.md),
[research](research/http-comment-compat.md) Appendix C). VS Code drops every comment line.
JetBrains also sends an empty form body when the first line it sends starts with `&`, so
that line never has one.

```http
### Upload
POST {{baseUrl}}/upload
Content-Type: multipart/form-data; boundary=B
#~= --B
#~= Content-Disposition: form-data; name="debug"
#~=
#~= true

--B
Content-Disposition: form-data; name="title"

Hello
--B--
```

### Section-level toggles (all headers / all query params)

Turning off a whole section must not lose each item's own checkbox state. The number of
tildes encodes the number of reasons an item is disabled:

```
depth = (item disabled ? 1 : 0) + (section disabled ? 1 : 0)
```

so in a disabled section an enabled item is written `#~` and an individually disabled
item `#~~`. The section state is the **only extra metadata** in the design: one directive
in the request preamble.

```http
# @httpdesk-disabled query, headers
```

Auth and body need no directive: a commented auth line or `#~|` body lines mean disabled.
Fields of a disabled body keep their own state by nesting: the body's in-memory text,
disabled fields included, is written as `#~|` lines, so a disabled multipart part reads
`#~| #~ --B` and a disabled form field `#~| #~ &name=value`.

### Parsing rules and external edits

* `item.enabled = (depth - sectionDisabled) == 0`, clamped.
* If a section is marked disabled but the file contains an **uncommented** item (someone
  uncommented a header in another editor), the file content wins: the section becomes
  enabled.
* If a file has both an active body and `#~|` lines, the active body wins and the stale
  lines are kept in `extra_lines`, so nothing is discarded.
* Plain `#` comments are **never** interpreted as disabled items. They are preserved as
  comments. A human-written `# X-Foo: bar` therefore stays a comment, which avoids
  misreading prose such as `# Note: this is cool`. In a form body, plain `#` and `//`
  lines stay comments too: the form editor keeps them above the field they preceded, and
  they are not sent (neither JetBrains nor VS Code sends them).
* `#~=` lines are read into a multipart body before its closing `--boundary--` line. Next
  to a body that isn't multipart they are kept in `extra_lines`, like stale `#~|` lines.

### Implications (documented limitation)

* In other editors, disabled items are visible as comments. That is the intended,
  readable behavior.
* Disabled query parameters are stored after the request line, not inside the URL, so on
  reload **disabled query parameters are listed after the enabled ones**. Relative order
  within each group is preserved. Query parameter order rarely matters to servers, and
  putting comments inside a multi-line URL is not reliably supported by other clients.
* Disabled multipart parts are stored in the header area, so on reload they are listed
  after the enabled parts, in their original relative order. Disabled form fields stay in
  place.
* In an enabled multipart part, a content line starting with `#~` is read as a disabled
  part line.

---

## 6. OpenAPI parsing and generation

### Parsing

Specs are read into a `serde_json::Value` and processed **structurally**, not through a
typed OpenAPI crate. Text that starts with `{`, or comes from a `.json` file, is parsed
as JSON; if that fails it is accepted only when YAML reads it as a mapping, otherwise the
JSON error is reported. Anything else is parsed as YAML. Reasons for the structural
approach:

* The typed crates each cover one version (`openapiv3` is 3.0 only, `oas3` targets 3.1).
  3.0 and 3.1 differ in exactly the places we care about (`nullable` vs `type: [.., "null"]`,
  `example` vs `examples`, `exclusiveMinimum`), and a tolerant structural walker handles
  both with one code path.
* Real-world specs are often slightly invalid. We should generate what we can and report
  warnings, not refuse the whole document.

Local `$ref`s (`#/components/...`) are resolved lazily, with cycle detection. Relative-file
external refs (`./schemas/pet.yaml#/Pet`) are inlined at load time for specs loaded from
a file, resolved against the spec's folder. A spec loaded from a URL has no local folder,
so its relative-file refs are not resolved (warning). Remote `$ref`s (`http://…`,
`https://…`) are never fetched (warning).

**Validation** reports *errors* that block generation: unparseable JSON or YAML, a
document that isn't an object, Swagger 2.0, a missing or non-3.x `openapi` version, a
missing `info` object, a `paths` that isn't an object, or (3.0 only) a missing `paths`.
*Warnings* don't block: a version newer than 3.1 (read like 3.1), no paths, unresolved,
unloadable or circular references, undeclared path parameters, and unknown or
unsupported security schemes.

### Generation

* **Grouping:** by first tag (default), by first path segment, or into a single file. One
  `.http` file per group: `pets.http`, `store.http`, …
* **Base URL:** each server (server variables replaced by their default, or their first
  `enum` value) becomes an environment in `http-client.env.json` whose `baseUrl` variable
  is that server's URL. Environments are named from the server description. A spec with
  no servers gets one `default` environment pointing at `http://localhost`. URLs are
  written as `{{baseUrl}}/pets/{{petId}}` (the variable's name is the dialog's,
  `GenerateOptions::base_url_variable`). That is the dialog's **Environment variable**
  choice; with **Fixed URL** (`BaseUrlMode::Fixed`, #396) the URL the dialog shows, the
  spec's first server to start with, is written straight into each request
  (`GET https://petstore.example.com/v1/pets/{{petId}}`): no variable, and no environment
  per server, only a `default` one for the Secrets, `clientId` and Auth configurations,
  when there are any. A base URL that is to change later is the Environment variable's
  job.
* **Path parameters:** `{petId}` becomes `{{petId}}`. A File variable `@petId = 1` (from
  the parameter's example, its schema's example, or a type-derived placeholder) is
  declared at the top of the file.
* **Query/header parameters:** required ones are generated **enabled**, optional ones
  **disabled** (`#~`), which is a natural fit for the enablement model. Users switch on
  what they need. Example values are stored decoded and escaped by the serializer (§10).
  Cookie parameters become one `Cookie` header.
* **Auth:** the operation's security requirement (or the global one) maps to Basic,
  Bearer (also used for OAuth2/OIDC), or API key auth. Other HTTP schemes become a plain
  `Authorization` header (warning). The auth values (`{{username}}`, `{{token}}`, …)
  become **Secrets**: variables written to **`http-client.private.env.json`**, never the
  shared file.
* **Auth configurations (opt-in, #276):** the dialog's "Generate Auth configurations"
  choice (`GenerateOptions::auth_configurations`) is off by default, because what it
  writes is read by Rider and not by VS Code (ADR-0007); with it off the output is
  exactly what it was before the choice existed. With it on, every `oauth2` scheme of the
  spec (used by a generated request or not, so a later import of other operations
  generates the same ones) becomes an Auth configuration named after the scheme in every
  generated environment (`GeneratedEnvironment::auth_configurations`, merged into the
  environment's `Security.Auth` by `GeneratedEnvironment::merge_into`, which never
  overwrites a configuration, variable or Secret the file already has), and a request
  whose requirement names the scheme gets `Bearer {{$auth.token("scheme")}}`. A scheme
  with an `authorizationCode` flow becomes an authorization-code configuration with
  `"PKCE": true` and `"Redirect URL": "http://localhost:8765/callback"`, with a warning
  to register that URL with the identity provider (listed first, so the dialog's summary
  of warnings shows it); otherwise one with a `clientCredentials` flow becomes a
  client-credentials configuration. `Auth URL` and `Token URL` are the flow's (a relative
  one resolved as a relative server URL is); a flow missing a URL it needs doesn't count.
  `Scope` is the union of the scopes the spec's operations require of the scheme, over
  every operation and every alternative requirement, in order of first appearance, not
  everything the flow declares; with none required the key is left out. `Client ID` and
  `Client Secret` are `{{clientId}}` and `{{clientSecret}}`: `clientId` is generated as
  an empty variable of each environment and `clientSecret` as an empty Secret, so until
  they are filled in a send is blocked on the missing key. Schemes with only `implicit`
  or `password` flows, `openIdConnect` schemes (no discovery), and schemes whose name a
  reference can't hold (quotes, commas, brackets, braces) keep `Bearer {{accessToken}}`,
  with a warning that says why when a generated request uses them. The key names and
  values are the constants of `auth/config.rs`, which the core's reader takes.
* **Bodies:** the preferred media type is JSON, then form-urlencoded, multipart, XML,
  text, then the first one listed. Its example is the media type's `example`, else the
  first entry of its `examples` that has a `value`, else one from the schema. A schema's
  own example is its `example`, else `examples[0]`, `const`, `default`, or the first
  non-null `enum` value, in that order. Otherwise an example is synthesized from the
  schema (`properties` that aren't `readOnly`, `items`, `allOf` merge, first non-null of
  `oneOf`/`anyOf`, `format`-aware placeholders such as `uuid`, `date-time`, `email`).
  JSON is pretty-printed. XML, form-urlencoded and multipart (with `< ./file` parts for
  binary fields) are generated from the same schema walk. Example lines that `.http`
  would read as a separator or handler (`###`, `>>`, `> {%`) are indented by one space,
  so the generated file reloads with the same requests.
* **Content-Type** comes from the request body's media type and **Accept** from the first
  media type of the first 2xx response that has content.
* **Names:** `### {summary | operationId | METHOD path}`, with `# @name {operationId}`
  (derived from the method and path when there is none). The description is written as
  comments, with `# DEPRECATED` first when applicable. A description line starting with
  `@` (even indented) is written as `@ …`, the serializer's rule for descriptions (§2),
  so it isn't read back as a directive.

The output is ordinary `.http` text produced by the same serializer the editor uses.

### Update import

An OpenAPI import remembers itself ([ADR-0019](adr/0019-openapi-imports-keep-their-generated-base-and-update-by-three-way-merge.md)): Generate
and Replace write `openapi-import.json` (`openapi::update::ImportRecord`) into the import's
folder, holding the spec's source (relative to the workspace when it is inside it), its
title and version, the options, the operations picked and left unpicked, and the *base*:
each generated request's `# @name`, file and text, each file's generated header and File
variables, and the generated environments.

`openapi::update` brings the import up to date and never touches the disk:

* `status` says whether a folder holds an import (a record, or files HttpDesk generated
  before records existed) and which of the loaded spec's operations the wizard starts
  with: those picked last time whose request is still there, and those new to the spec.
* `plan` takes the loaded spec, the run's options and picked operations, the record (or
  none, to adopt), the text of the Request files directly in the folder and the
  workspace's environments. It returns the files to write, the requests updated and
  added, the removals (each marked `edited` when the user changed it), those kept as the
  user's, the conflicts, the environment additions, the changed server URLs
  (`ServerUrlChange`) and the new record.
* `UpdatePlan::apply` takes the user's choices (`UpdateChoices`: `take_spec`, the ids of
  the conflicts that take the spec's part; `remove_anyway`, the edited removals to remove
  all the same; `server_urls`, the environments whose base URL takes the spec's changed
  server URL) and returns the final texts, the record, what to merge into the
  environments and the server URL changes taken. What no choice names stays the user's.

A request belongs to its operation through its `# @name`; of several with one name, the
copy in the file the base names is the import's. Picked operations with no request are
appended to the file their grouping puts them in, a request whose operation is gone or
unpicked is removed when it still reads as its base and kept otherwise (unless the
choices remove it anyway), and a request missing from the files leaves its operation
unpicked. Environments gain what is new to the import, and a value they have changes in one
case only: a `ServerUrlChange`, a server URL the spec changed since the base, in an
environment whose base URL variable doesn't hold the new URL yet, taken only when
`UpdateChoices::server_urls` names the environment.

An existing request is merged in three ways (`openapi::merge`) from its base, the request
in the user's file and the request the spec generates now, all three as parsed requests,
never as text:

* A part only the spec changed takes the spec's, a part only the user changed stays, and
  the same change on both sides is no conflict. A part both changed differently is a
  `Conflict` (an id, the request, the part, mine and the spec's): it stays the user's
  unless the choices name its id.
* A query parameter or header is its switch and its value, each merged on its own; its
  description (`# @param` / `# @header`) merges by name. The query section, the headers
  section, the body and the authorization have a switch too.
* Items (parameters, headers, directives, variables) match by name, then among namesakes
  by value and position. A name whose number of items both sides changed is one conflict.
  The user's order is kept; an item new in the spec goes after the item before it in the
  generated order, or first.
* The request line is one part, as are the description, the body, the pre-request script
  and the response handler (merged whole for now).
* A file's head merges too: its "Generated by HttpDesk from …" line takes the new one,
  and its File variables merge by name (one the spec no longer has stays). Only a file
  under the name the import generated it with has its head merged.
* Changing the base URL's choice or the Fixed URL merges like any spec change: a request
  line the user left alone takes the new URL, an edited one is a conflict.
* An import made when Fixed URL wrote a File variable (`@baseUrl = <url>` in each file,
  read by each request) is taken over by its next update: each request merges as if it
  read the URL itself, the base with the base's value and the user's with the file's, so
  a URL the user put in the File variable stays in the requests that read it. The File
  variable then goes once nothing in its file reads it (a request of the user's own may),
  and whatever reads it when the import reads an environment variable of that name: left
  in the file, it would hide the environment's.

A request the merge changes is written in the usual layout. Every other request is written
back from its text as read, so it keeps its bytes. A merged request's base becomes what the
spec generates now, whichever way its conflicts went, so a conflict is asked once. A
folder adopted without a record has no base: there an existing request is left as it is.

`openapi_import_status` and `openapi_generate`'s `mode: "update"` are the app's side: the
dry run is the plan the wizard's review step shows (with `newFiles`, the files it would
create, for the wizard's summary), and the write puts the changed files, the record and the
environment changes on disk, inside the workspace. A Generate into a folder holding a
record counts the record among its conflicts, so Replace is always confirmed. Every
`openapi_generate` report names the environments the import would create in
`newEnvironments`: for a Generate or a Replace those the workspace doesn't have yet (a
Fixed URL's `default` among them), for an update those its plan creates. The wizard's
footer counts them, naming them in a tooltip ("5 requests → 2 files · 3 environments"), or
names the one; the success toast after Generate or Replace counts the same ones ("Replaced
the import in swagger-petstore: 3 requests · staging added."). The active environment is
left as it is, and the toast offers no other: switching would leave other files' variables
undefined (`src/lib/openapiGenerated.ts`). The window
refuses an update while a Request file of the folder has unsaved edits, and reloads the
open tabs of the files it wrote; it matches its documents to the folder and to those files
through `resolve_paths`, which resolves paths as the writing commands do (relative to the
workspace, through symlinked folders), whatever way the Output folder is typed.

---

## 7. Filesystem change detection and synchronization

* The Tauri shell runs a `notify` watcher (via `notify-debouncer-mini`, 250 ms) on the
  workspace root. It emits `workspace-changed` events listing changed paths,
  `workspace-missing` when the workspace folder is deleted or moved (also polled every
  second, since some platforms don't report it), and `workspace-watch-error`. A new
  workspace's watcher replaces the previous one only once it has started, so a failure
  leaves the previous workspace syncing. Access events are dropped before the debouncer
  (`ChangeWatcher` in `watcher.rs`), except a file closed after writing: Linux's inotify
  reports opening and reading a file, so the app reading its own workspace would
  otherwise look like a change.
* **Ignore rule:** the explorer and the watcher share one rule. Folders below the
  workspace root whose names start with `.`, or are `node_modules`, `target`, `dist`,
  `build`, `__pycache__` or `venv`, are skipped. The watcher reports only `.http`/`.rest`
  files, the two environment files and folders; other files (build output, `.gitignore`,
  …) are never read or reported.
* **Self-write suppression:** before each of its own file operations (save, new file or
  folder, rename, move, delete), the shell records the disk state the operation will
  leave: a file with a given content hash, a folder, or nothing at that path (and below
  it). A watcher event is dropped while the disk still matches. The first event that
  doesn't match is reported and the expectation is forgotten. This avoids reload loops
  without timing heuristics.
* **Frontend handling:**
  * The tree refreshes (debounced), and environments reload when an env file changes.
  * An open file with **no unsaved edits** is reloaded silently, and its tabs are remapped
    to their requests (`src/lib/reattach.ts`: by name + method + URL, then by name, then by position: a
    still-unmatched request takes the one now at its index if no other tab claimed that
    one, even when requests were added or removed). A kept tab left unmatched becomes an **Orphaned tab**: it
    keeps its edits and last response, and saving it appends the request to the file. The
    **Preview tab** left unmatched closes instead, quietly (no toast, not on the Reopen Closed
    Tab list): it holds no edits or response of its own.
  * An open file **with unsaved edits** whose content on disk differs from what was last
    loaded or saved shows a banner, *"… changed on disk while you have unsaved edits"*,
    with *Reload from disk* / *Keep my version*, so neither side is overwritten silently.
  * A file deleted or moved outside HttpDesk makes its kept tabs Orphaned tabs, and closes
    its Preview tab. Saving recreates the file.
  * A missing workspace folder or a watch error is shown as an error toast.
* **Layout restore:** each workspace's **Layout** (its tabs in order, which of them is the
  Preview tab, the active tab, each tab's request section and response tab, mode and wrap,
  and the expanded folders; see
  `src/lib/layout.ts`) is saved by the shell (`layout.rs`: `load_layout`, `save_layout`) as one
  small JSON file per workspace under the config folder, named after a hash of the canonical
  root and never inside the workspace. A tab is described by its file (relative to the root),
  its request's name, method and URL as last saved, its index in the file, and what the tab
  was called (its title, which may come from `# @name`); a request never saved isn't kept. The Preview tab carries a `preview` flag (at most
  one tab keeps it); while the Preview tabs switch is off, it comes back kept. The Layout store (`src/lib/layoutStore.svelte.ts`, Host-backed
  like the Session, Runner and History stores) saves the Layout once changes settle
  (400 ms), one save after another, and saves a settling one at once before quitting or
  opening another workspace. Opening a workspace doesn't wait for the tabs' files: the
  Layout's tabs show at once from what it says of them (method and title), so a 30-tab
  Layout opens as fast as an empty workspace. Each distinct file is then read once, afresh,
  in the background, and that read becomes the tab's document (anything opening the same
  file meanwhile waits for the Layout's reads to start, then shares them); as soon as a
  file is read its tabs re-attach with the reload matching above and are ready, and those
  that don't match are dropped. Once every file is read, one info toast counts the dropped
  tabs and the Layout is saved again. Each opening of a workspace is its own: reads a
  superseded opening started are ignored (even when the same workspace opens again), and
  it neither re-attaches nor saves anything.
  Only the active tab's request editor and response viewer are ever built, so the others
  cost nothing until first shown. Responses, unsaved edits, the sidebar search, response
  filters and pane sizes aren't part of it.
* **Workspace confinement:** every command that takes a workspace path (read, save, new
  file or folder, rename, move, delete, OpenAPI output) resolves it against the canonical
  workspace root and refuses anything outside it before touching the disk. A write
  (save, new file, OpenAPI output) through a symlink is also refused when the link's
  final target, dangling or not, lies outside the workspace. Name prompts also reject
  `/`, `\`, `.` and `..`.
* Workspace files, environment files and settings are written to a temp file that is
  then renamed over the target, so external tools never see half-written files. A symlink
  whose target is inside the workspace is written through to its target, and an existing
  file keeps its permissions. A settings file that can't be written is reported ("Could
  not save settings: …" toast).
* Deletion moves items to the OS trash (`trash` crate) rather than unlinking them. If
  the trash is unavailable, `delete_path` reports that and leaves the item in place. The
  UI then asks *"Couldn't Move to the Trash"* (*"…the Recycle Bin"* on Windows; *Delete
  "name" permanently?*), and only a confirmed *Delete permanently* calls
  `delete_permanently`, the one command that unlinks. That dialog, like OpenAPI's *Overwrite existing files?*, opens with Cancel
  focused, so a stray Enter destroys nothing. A delete from the explorer closes the tabs
  of the deleted files.
* `delete_path` returns the trash's identifier of the item it trashed, and Undo of a
  Delete hands it to `restore_from_trash`, which moves the item back to its path. It
  never overwrites: anything at the path now (an empty folder included) leaves the item
  in the trash and reports `pathTaken`; an item the trash no longer holds reports
  `notInTrash`. On Windows and Linux the `trash` crate lists and restores the item (the
  newest entry trashed from that path; the crate refuses a restore over an existing
  path). On macOS the crate can't restore, so deleting.rs trashes through
  NSFileManager's `trashItemAtURL:resultingItemURL:`, which says where the item went,
  and Undo renames it back from directly inside the volume's Trash folder with an
  atomic no-replace rename (`renamex_np` with `RENAME_EXCL`; `renameat2` with
  `RENAME_NOREPLACE` where the same code runs on Linux in tests). `restore` also checks
  the path itself first (`symlink_metadata`, so a dangling symlink counts as taken).
* Undo of the latest Explorer Delete or Discard changes (one step, kept in memory, dropped
  when a workspace opens) is the registry's `undo` command: ⌘Z (Ctrl+Z off macOS) acts on
  it only while the Explorer has focus (`keysWhen`), and elsewhere stays the editors' own.
  On Linux, where Edit → Undo is the app's item, it reads "Undo Delete" or "Undo Discard"
  then. Neither a Delete nor a Discard changes shows a toast saying it happened; only
  Undo's "Not restored: …" toast names what it couldn't put back. Discard changes is
  offered in the Explorer's row menus and in a tab's menu (a request tab's request, a
  File view's file), always in the menu's last group with the other danger items.

---

## 8. Compatibility limitations and technical risks

| Risk / limitation | Mitigation |
|---|---|
| Dialect differences (JetBrains vs VS Code) | Parse the union, emit the common subset. JetBrains scripts are preserved verbatim; pre-request scripts and response handlers run (see Scripts below). |
| Scripts from files other people wrote | JetBrains `> {% %}` response handlers run after the send in embedded QuickJS (`httpdesk_core::script`, [ADR-0008](adr/0008-scripts-run-in-embedded-quickjs.md)): a fresh runtime per script, no filesystem, network or process APIs, fixed limits of 5 s and 64 MB (the response body included), no setting. Only `script/prelude.js`'s API exists: `response.status`, `response.headers.valueOf/valuesOf`, `response.body` (parsed JSON for a JSON content type, else text), `response.contentType`, `client.test`, `client.assert`, `client.log` (its arguments joined by spaces, text as it is, objects as JSON; at most 64 KB per script, then one line says the log stopped: the log travels in the send's reply and in each Run event, and the Tests tab shows every line), `client.global.set/get/clear/isEmpty` (the Session's Global variables, in both kinds of script), and in a pre-request script `request.variables.set/get` and `request.environment.get`; every other JetBrains API (`client.global.clearAll`, other `request.*`, `crypto`, `$random`, `jsonPath`, `xpath`…) throws "`<api>` isn't supported in HttpDesk". A handler that throws, times out or runs out of memory still shows the response, with the error as a failed test (its handler line and message), flagged `scriptError` so a Run reports it as a script failure whatever the user's own tests are called. The runtime's allocator enforces the memory limit and records a refusal, which is how running out of memory is told from anything a script throws (`null` included). A thrown value reads the same in a `client.test` as at the top level. Cancel and a Run's Stop end a running script at once (the engine checks a stop signal with the time limit); Global variables it set before stand. Script files (`< sign.js`, `> check.js`) run like inline scripts: `script::ScriptFiles` reads them relative to the `.http` file's folder, following symlinks, and only from inside the workspace; a missing file, a folder, or one that is (or a symlink points) outside the workspace is a script error, naming the file, as is an error in the file itself (`(check.js line 3)`). The Scripts editor (Settings) shows a file reference's path, read-only, with "Open in default editor" (`open_script_file`), or why it can't run (`check_script_file`). The shell opens the file itself after the same check, and only a `.js` file (on Windows with Notepad, since Windows Script Host would run it); the webview has no permission to open paths (`src-tauri/tests/capabilities.rs`). JetBrains `>> file` / `>>! file` response redirects are kept but never run, and nothing is written: the send and the preview carry a warning saying so (`exec::redirect_not_run`), and the Scripts editor lists each one with that note. JetBrains `< {% %}` pre-request scripts run in `send_request` before variables are substituted, but after the Request variables the request writes are read: a send they block (unsent or unmatched) runs no script and asks for no trust (`script::run_pre_request_script`, off the async workers): `request.environment.get` reads the selected environment, private values included, and `request.variables.set` values become `{{name}}` for that request only, over every other variable but an answered Prompt variable (see Variable precedence). `client.global.set` writes the Session's Global variables (`session::GlobalVariables`) as the script runs, so a handler or pre-request script that throws keeps what it set before the throw, and a value a pre-request script sets is used by its own request. A pre-request script that throws, times out, runs out of memory or is a file that can't be read blocks the send: nothing is sent, and the send fails with `preRequestScript`, its message and its line (counted from the first `<` line). Its tests and logs come before the handler's on the response. The resolved preview never runs scripts and says so. The API that is implemented is listed in `script/api.json` (name, signature, description); a core test checks that list against what the prelude implements, and the Scripts editor completes from it, so it never offers an unsupported API. Results reach the webview as the response's `tests` and `logs`, shown in the viewer's Tests tab (its Log section lists that response's `client.log` lines). After a send whose scripts ran tests, the request's tab and tree row show a marker: green if every test passed, red if any failed (a handler error included). The page keeps markers by request key (`app.testMark`), so they outlast the tab; a send with no tests or a failed send drops that request's marker, and `app.clearTestMarks()` drops them all when the Session is cleared (opening a workspace). Scripts run only in a **Trusted workspace**: the first send that would run one in an untrusted workspace asks Trust and run / Send without scripts / Cancel. Trust is stored in `settings.json` as `trustedWorkspaces` (canonical roots), never in the workspace; only the shell changes it (`trust_workspace`, `revoke_workspace_trust`, Settings → Trusted workspaces), and `save_settings` keeps the shell's list, so a page saving an older copy can't undo it. `send_request` refuses (`untrustedWorkspace`, nothing sent) a request with a script in an untrusted workspace unless told `skipScripts`; then the response warns which scripts didn't run. "Send without scripts" is remembered by the page until the workspace is opened again; while it is, the bottom bar shows a warning-toned "Scripts skipped" (`app.trust.skipped`), and clicking it asks again, not tied to a send (`app.trust.askAgain`): "Trust this workspace" stores trust as "Trust and run" does and ends the skip, "Keep skipping" (focused) or Cancel leave it. |
| `#~` items render as comments in other editors | Intended; documented above. |
| Disabled query params and multipart parts reorder after the enabled ones | Documented; deterministic. |
| `@httpdesk-*` directives might trigger an "unknown tag" hint in JetBrains | They are plain comments to both parsers, and only written when needed (section off, API key auth). |
| Environment file conventions differ (VS Code uses `settings.json`) | Use the JetBrains env files, which are plain JSON in the repo. VS Code users can use the `vscode-restclient` env-file setting or keep both. |
| Large responses over IPC | A response is read up to the maximum body size (Settings, default 100 MB) and truncated beyond it. The limit counts decoded bytes, after `Content-Encoding` is undone. The reply to `send_request` carries metadata only (status, headers, sizes, content type, body kind, truncated flag, timings, cookies, warnings, the request as sent, and the scripts' `tests` and `logs`), never a body, at any size ([ADR-0006](adr/0006-response-bodies-fetched-by-id.md)). The shell keeps each body by response id (`bodies.rs`) until the webview releases it (`release_response`): when its tab closes, gets a newer response (or a send error replaces it), or closes with the workspace; a cancelled send releases nothing, and every page load drops them all. There is no count or byte limit, so an open tab never loses its response. Releasing a body also drops its parsed JSON and key-completion shape. The viewer fetches what the current view needs with `response_body(responseId, view)`, on the blocking pool, as raw bytes (an `ArrayBuffer`, not a JSON string): `raw` is the text decoded from its charset and sent as UTF-8, `pretty` the lossless JSON or XML formatting of it, `bytes` the body exactly as stored. Each is fetched once per response, when its view is first shown, with a loading state meanwhile; Raw never fetches Pretty. Pretty is offered only for JSON and XML (for HTML or text it would show the raw text, so those get Raw, plus Preview for HTML); there is no inline cutoff, so even a small body's Pretty text is fetched. If the body doesn't parse, the fetch reports "isn't JSON or XML", as for any other kind, and Pretty shows the raw text; if it has been released, the editor says "(Response is no longer available)". Whether a body is text or binary is its body kind: images, PDF, audio and video, and `binary` are binary, and so is a body kept as received because its `Content-Encoding` couldn't be undone, whatever its content type says. A binary body offers Hex (and Preview for its kind); the Hex view is the core's dump of the first 64 KB of the stored body (`hexdump` by response id), so it works at any size, and `response_body` refuses `raw` and `pretty` for it. Preview (HTML, images, PDF, audio and video) loads a `blob:` URL made in the webview from the `bytes` view, typed with the response's content type; HTML stays in an iframe with an empty `sandbox`. The URL is kept per tab, so switching tabs and back shows the preview again without fetching it; it is revoked when the tab's preview is replaced (a re-sent response's preview keeps the previous one until its own URL exists) or the tab releases its response. The CSP allows `blob:` for frame, image, media and object sources only, and no `data:` URLs (`src-tauri/tests/csp.rs`). Copy body goes through the shell too (`copy_response_body`, on the blocking pool, through the clipboard plugin): text as text, a binary kind as base64; the webview asks first when the base64 would come from a body over 1 MB, sizing it from `bodySize`. Copying the filter's matches stays in the webview. "Save to file" writes the stored bytes. The JSONPath filter bar (whole JSON bodies only, not truncated ones) runs `filter_response` by response id on the blocking pool; the shell keeps the last 3 bodies parsed as JSON, so typing doesn't re-parse, and drops a parsed body when its response is released. Key completion comes from `response_shape`: the keys reachable at each place (array items merged, at most 1000 keys per place), built once per parsed document and kept with it; the webview fetches it once per response and completes locally on every keystroke. serde_json's `arbitrary_precision` isn't enabled: it would still rewrite `1e3` as `1e+3`, and would switch on for Tauri too. Instead the parsed value only decides what matches, and each match is copied from the body's text by its location. Filter comparisons (`==`, `<`, ...) compare numbers exactly: integers as integers (19-digit ids, values past 2^53), and an integer against a decimal or exponent by value (`10.50 == 10.5`, `1e3 == 1000`); serde_json_path compares through f64, so `vendor/serde_json_path_core` patches that. A decimal with more digits than an f64 holds compares as its nearest f64. A body nested deeper than serde_json's 128 levels says "This body is nested too deeply to filter" (the formatter allows 1000). |
| Huge OpenAPI specs (thousands of operations) | Generation is linear. The operation picker groups operations under collapsible headings and has a filter; it is not virtualized. |
| External `$ref` to remote URLs | Not fetched (warning); relative-file refs are resolved for specs loaded from a file. |
| Linux WebKitGTK rendering differences | Conservative CSS. CI builds and runs the Rust and frontend tests on Linux, macOS and Windows, but runs the Playwright UI tests in Chromium, plus a few WebKit-only checks (`e2e/webkit`); rendering in the three OS webviews is checked by hand with the [manual OS rendering check](os-checklist.md). |
| Secrets in env files | **Secrets** are written only to `http-client.private.env.json`; the shared file keeps at most an empty placeholder. If the workspace is inside a git repository (the nearest `.git` at or above it) and no `.gitignore` rule from the repo root down matches the private file at all, HttpDesk appends it to the workspace's `.gitignore` on open and on save, once a private file exists. An explicit `!` negation of the file is the user's choice and is left alone. The Environments editor warns when there are Secrets and the private file is still not ignored. Env values keep their JSON type (number, boolean, null) on save. |

---

## 9. Phased implementation plan

1. **Core format** — model, parser, serializer, disabled-component encoding; round-trip
   tests on JetBrains and VS Code samples.
2. **Vertical slice** — Tauri shell, workspace open, tree, tabs, request editor
   (params/headers/auth/body/settings with toggles), execution, response viewer, save,
   reopen.
3. **Environments** — env files, selector, editor, secret handling, variable highlighting.
4. **OpenAPI** — load (file/URL), validate, operation picker, generator, env output.
5. **File management and sync** — create/rename/move/delete, watcher, conflict banner,
   search.
6. **Polish and packaging** — keyboard shortcuts, binary previews, TLS settings, CI
   bundles for Windows, macOS and Linux.

Deferred (out of scope): scripting, chaining, assertions, cookies UI, collaboration,
sync, WebSocket, GraphQL, mocks. (#107 has since brought chaining, scripts, assertions and
cookies in: [ADR-0007](adr/0007-chaining-in-both-editors-syntaxes.md).)

---

## 10. Implementation notes (v0.1)

Decisions made during implementation, beyond the plan above:

* **Per-directory environment files** ([ADR-0004](adr/0004-per-directory-environment-files.md),
  research in [research/per-directory-env-files.md](research/per-directory-env-files.md)).
  Any folder can hold an `http-client.env.json` / `http-client.private.env.json` pair. For
  a request, each environment name (and `$shared`) comes from the nearest folder whose
  file defines it, looking in the request's folder and then each parent up to the
  workspace root; public and private files are looked up separately, the private file's
  values override the public file's, and a farther file of the same kind is never merged
  into a nearer one (`env::load_for(root, dir)`; `env::load(dir)` is one folder's own
  pair). `SSLConfiguration` comes from the same files, with paths relative to the file's
  folder. An environment's Auth configurations (`Security.Auth`) come from the public
  file that supplies it, and only from there. Send and the resolved preview load the request's folder's environments from
  disk (`send::scope`); the frontend gets the root's own set (`load_environments`)
  and one effective set per folder below the root that has env files
  (`load_folder_environments` → `env::load_folders`, the explorer's folders), and a
  request takes the nearest one at or above its folder (`src/lib/envFolders.ts`,
  `app.envSetFor(path)`), so highlighting, hover, autocomplete and the checks use the
  request's own environments. The picker lists every name in the workspace
  (`app.envNames`) and marks the ones the active request's folder doesn't define ("not
  defined for api/"). A request whose folders don't define the selected environment is
  sent with none (only `$shared`), never with another folder's: the checks strip says
  "staging isn't defined for `api/users/`" (check kind `envMissing`, fix "Choose
  environment") and the response and preview carry the warning `Environment "staging"
  isn't defined for api/users/, so it's sent with no environment`. Environments reload
  when the watcher reports an env file in any folder or a folder change (a folder holding
  env files moved in or deleted), and after the app itself moves or deletes a folder.
  Each environment (and `$shared`) in a loaded set says which folders supply it
  (`source` / `sharedSource`: the nearest folder whose public file defines it and the
  nearest whose private file does, `env::EnvSource`); a Secret's value comes from the
  private one, any other from the public one, so the frontend knows the supplying folder
  of every value without reading the pairs.
* <a id="environment-folders"></a>**The Environments modal edits one folder's own pair**
  (`load_environments` / `save_environments` take `dir`, relative to the root, confined
  to the workspace; `env::load(dir)` / `env::save_folder(root, dir, set)`). Its Folder
  selector lists the root, every folder with env files, and the workspace's other
  folders marked "Add environment files here…" (saving creates that folder's files, and
  the `.gitignore` check and update apply to its private file as at the root). It opens
  on the active request's nearest folder with env files (`app.envFolderFor`), or on the
  folder a hover card's Edit points at (`Definition.dir`, the folder supplying the value
  in use); switching folders with unsaved edits asks to save, discard or stay. Values
  below the root can refer to what the folder's requests inherit from farther folders
  (the matrix's and list's providers put the folder's own edits over its effective set),
  and Edit on an inherited value switches to the folder supplying it. Production and
  colour stay keyed by environment name across folders; a rename carries them over, and
  they're dropped once no folder has the name. Saving records each env file it writes,
  with its exact bytes, as a self-write before writing it (the core's `save_folder` hands
  the shell each file's bytes first), so the watcher doesn't report them. Below the root an environment whose
  variables are all Secrets isn't added to the folder's public file (unless it's there
  already): there it would supply the whole environment and hide a farther folder's public
  values. Writes from outside the modal go to the folder whose files supply the
  environment to the request (`writeFolder` in `src/lib/envFolders.ts`): the value in use
  stays where it is (a Secret in its private file's folder); a new one goes to the folder
  whose public file supplies the environment (else its private file's), so no nearer
  file starts hiding a farther one. That covers the checks strip's "Add X to <env>" (the
  quick fix carries `dir`) and Extract to an environment or all of them (each folder's
  pair is loaded, changed and saved).
* **Protected environments and colours.** An environment's Settings tab in the
  Environments modal sets its Sending (Standard or Protected, stored as `production`) and
  its colour, with a line saying they are kept on this computer only. A Protected
  environment shows a red shield with ! (`ProtectedMark.svelte`) by its name in the modal's
  list and title row, and in the globe's place in the top bar when selected (the picker's
  list doesn't mark it). Both are stored in the app settings
  (`environmentSettings`, keyed by workspace root, then environment name), never in the
  env files, so other tools don't see extra keys they'd read as variables. Renaming an
  environment in the modal carries them over, deleting it drops them, and duplicating it
  copies them. Sending anything but GET, HEAD or OPTIONS with a Protected environment
  first asks through the shared Dialog (Cancel focused), naming the environment
  and the method; Cancel doesn't send. What counts is the environment the request is
  sent with (`app.sentEnvironment(path)`): a request whose folders don't define the
  selected environment is sent with none (ADR-0004), so it isn't asked about. The colour comes from a fixed palette
  (`src/lib/envColors.ts`) with a shade per theme that keeps 3:1 contrast against the top
  bar, and tints the top bar's environment indicator (icon, border, a faint wash; the
  name keeps the text colour).
* **Environments matrix.** The Environments modal opens on the list (one environment
  at a time) unless the user picked the matrix (a List | Matrix switch, remembered as
  the `envView` app setting; an unknown value opens the list): one row per variable name, a
  column for Shared and one per environment, each cell a VarField that sees its own
  column's scope. A cell is a gap (tinted, placeholder "Not set") when the environment
  doesn't define the variable and Shared doesn't either; an environment cell Shared
  supplies says "Uses shared", and the Shared column is never a gap. A variable defined
  with an empty value isn't a gap: it reads "Empty" (dim and italic), so set-but-empty
  and not set look different. Typing into a gap, or locking it, adds the variable
  to that environment only; each cell has its own Secret lock. A set cell's Unset
  button (shown on hover or focus) or its edit menu ("Unset in local", "Unset in
  Shared", after Cut, Copy, Paste and Select all) removes the variable from that column (`unsetCell`), so it's "Not set" there
  (a gap when nothing else supplies it) and Save leaves it out of both of the folder's
  files; clearing the text only leaves an empty value. A row unset in every
  column stays until the modal closes (`matrixNames` with the previous rows). Rows
  are sorted by name, A→Z by default; the Variable header flips it to Z→A and back
  (`sortNames`), for the app session (`app.envMatrixSort`, not saved). The sort
  compares names only, so typing a value never moves a row, and a new variable
  appears at its sorted place. The header's last cell, "+
  Environment", adds an environment as a new column. Every other column resizes (drag
  its header's right edge, or its separator's arrow keys; double-click or Enter fits it
  to its widest value), and the widths are remembered per workspace in the app
  settings (`envMatrixWidths`: the Variable column, then by column, `$shared` or the
  environment's name). Like production and colour, a renamed environment's width
  carries over (`app.carryMatrixWidth`) and Save drops the widths of environments no
  folder has any more (`app.keepMatrixWidths`). A value that doesn't fit shows in full in a tooltip, never a
  masked Secret's. "Add variable to all
  environments" adds it, empty, to every environment that lacks it (not to Shared), so
  every environment saves the key. A row's menu (right-click its name, or its actions
  button) offers Find usages (which closes the modal, asking about unsaved edits first,
  since the search reads the env files from disk), Rename everywhere… (see
  [Rename variable](#rename-variable)) and "Delete from all environments" (Shared and
  every environment of the folder, unsaved until Save). A List row has the first two
  too (its actions button, out of the Tab order, or its name field's right-click menu,
  after the edit items); typing in that name field renames the variable only in the
  environment shown, without touching references. A "Filter variables" box above
  the matrix narrows the rows to names, or shareable values in any column, containing
  the text (never matching a Secret's value; `rowMatches`).
  The matrix edits the modal's unsaved set
  (`src/lib/envMatrix.ts`), so Save is the usual `save_environments` and Secrets stay in
  the private file. An environment's column header has Rename…, Duplicate and
  Delete environment… (its actions button, shown on hover or focus, or a right-click;
  the same actions as the List view's buttons, so Delete confirms the same way); the
  Shared header has none. Use, production and colour stay in the list. Its columns
  are Shared, then the folder's environments in the [Environment order](#environment-order-impl)
  as edited (the modal passes them as `environments`; `matrixColumns(set, order)`),
  so a move in the list moves the column, and a column's width goes with its name.
* <a id="environment-order-impl"></a>**Environment order** (GLOSSARY). The user's order
  of the workspace's environments, by name, kept in the app settings (`envOrder`, keyed
  by workspace root, beside `environmentSettings` and `envMatrixWidths`; the Rust
  shell's `AppSettings.env_order`), never in the env files. Every list of environments
  follows it: the top bar's picker (`app.envNames` through `orderedNames`), the
  Environments modal's sidebar and the matrix's columns; Shared stays first and isn't
  part of it. Names it doesn't place yet come after, in first-found order
  (`src/lib/envOrder.ts`). In the modal it's pending state of its own (`order`, from
  `fullOrder`), applied when rows and columns are drawn, so the env files' order never
  changes and a reorder alone never marks them dirty; Save writes it (only if it
  changed) with `app.saveEnvironmentOrder`, Cancel drops it. An environment row moves
  with Alt+↑ / Alt+↓ (focus stays on it, nothing moves past either end, Shared stays
  above) or by dragging it, with a drop line where it will land (MIME
  `text/x-httpdesk-env`). Add, Rename, Duplicate and Delete edit it too: a new
  environment goes at the end, a renamed one keeps its place, a duplicate goes right
  after its original, and a deleted one leaves it (so a new one of that name goes at
  the end). A name that another folder's own files (as saved) still define keeps its
  place through all of these (a rename then puts the new name right after it): the
  order is the workspace's, one for every folder. A name the order holds that no file
  defines any more is hidden but kept, and regains its place when it comes back. In a
  sub-folder the sidebar shows that folder's environments in the order, and a move
  rearranges only those names among the slots they hold in the workspace order
  (`moveName`); the rest keep their places. The order as edited survives showing
  another folder, but discarding a folder's unsaved changes on switching away puts it
  back as it was when that folder was shown, undoing that folder's adds, renames,
  duplicates, deletes and moves.
* **Variable precedence**, highest first: an answered Prompt variable > a pre-request
  script's `request.variables.set` > File variables > Global variables > selected
  environment > `$shared`. Prompt variables are HttpDesk's (GLOSSARY); the rest is Rider's
  order as measured with `ijhttp` (#129, [research](research/http-comment-compat.md) Q6),
  not the JetBrains docs' reverse order. Within an environment, a value in the private
  file overrides one in the shared file. Among File variables, the request's own
  declaration wins over a same-named one elsewhere in the file (JetBrains instead ignores
  a name declared twice; HttpDesk keeps its rule). Values are resolved recursively in
  that same scope, so an environment's `baseUrl = {{host}}/api` picks up a File variable
  `host`. A Secret counts only where the environment's value is the one used. Two
  resolvers apply these rules, each in one place: the core's `vars::Resolver` at send
  (`Scopes::lookup`), and the frontend's `makeVarProvider` (`src/lib/vars.ts`) for
  highlighting, hover, autocomplete and the Undefined-variable checks, which reads the
  Session's Global variables (`session_globals`, again on every `app.sessionVersion`) so a
  set one is defined. They are kept in step by one set of cases,
  `crates/httpdesk-core/tests/fixtures/resolution-cases.json` (a case for each pair of
  places #129 measured), which `tests/resolution_parity.rs` and `src/lib/vars.test.ts`
  both run. The frontend leaves dynamic variables and Request variables as written (only
  the core reads exchanges), and the editor never knows a pre-request script's values. Dynamic variables (`$uuid`/`$guid`, `$timestamp`, `$isoTimestamp`, `$randomInt`,
  `$random.*`, `$datetime`, `$localDatetime`, `$processEnv`, `$env.X`, `$dotenv`) are
  resolved at send time. A dynamic variable with invalid or out-of-range arguments stops
  the send with an error naming it. The core generates only the names in
  `vars::DYNAMIC_VARIABLES`; any other `{{$name}}` is an Undefined variable, in both
  resolvers. Autocomplete lists them from `crates/httpdesk-core/dynamic-variables.json`
  (with a description and an argument hint each), and a core test fails if that list
  and `DYNAMIC_VARIABLES` differ.
* **Undefined variables at send:** if the URL's scheme or host still contains an
  Undefined variable (typically `{{baseUrl}}` with no environment selected), the send fails
  with an error naming the variables and suggesting an environment that defines them.
  Anywhere else, Undefined variables are sent as written (in the query they are
  percent-encoded like any other text) and reported as a warning on the response
  ("Undefined variables: a, b", from `Resolver::undefined`).
* **Request variables** (VS Code REST Client) read the latest exchange of a request
  named `# @name x` in the same file: `{{x.response.body.*}}` (the whole body),
  `{{x.response.body.$.path}}` (JSONPath; the first match, a string inserted raw and
  anything else as its JSON text exactly as in the body), `{{x.response.body.//path}}`
  (XPath 1.0 into an XML body, via `sxd-xpath` in `exchange/xpath.rs`; of a node-set the
  first node in document order: an element's content as XML, the root `/` as the root
  element's XML, an attribute's or text node's value; a string, number or boolean
  result as itself), `{{x.response.headers.Name}}`
  (case-insensitive; repeated headers joined with `, `), and the same under
  `{{x.request…}}` for the request as sent (its headers, default ones included, and its
  full body, not the first 64 KB of its body echo the Request tab shows). A reference is one when its first
  dot is followed by `response` or `request` (`exchange::split_reference`, and
  `requestVariable` in `src/lib/vars.ts`); it never falls back to a variable called
  `x`, and a plain `{{x}}` is always a File variable. Only `# @name` names count, never
  `###` text: a reference with no `# @name x` in the file is an Undefined variable. The
  webview sends the file's `# @name`s (`requestNames`, unsaved edits included) with
  `send_request` and `preview_request`; the core's `send::scope` gives the
  Resolver each with its latest exchange from the Session (`Exchanges::for_file`,
  `Resolver::with_request_variables`), so the preview and the send agree. Every
  successful send of a named request records its exchange (`exchange::begin` before
  sending, `PendingExchange::finish` after) as the latest for (file, name), with its own
  reference to the received body (independent of the viewer's kept body, ADR-0006) and
  the time received; of two requests sharing a name, the one sent last supplies it.
  `Exchange::value` reads a path; body paths go through one function
  (`body_value`), which picks JSONPath or XPath as REST Client does, by the body's
  kind (`body_format::response_kind`: its content type, else its first character).
  A body that is neither reads by the path's shape (`$…` JSONPath, else XPath), and
  REST Client's `asJson.` / `asXml.` before the path force a kind. A JSONPath into an
  XML body, or a path not starting with `$` into a JSON one, reads nothing and says
  which the body takes. A Request variable whose request
  hasn't been sent in this Session (`Resolver::unsent`), or whose path reads nothing
  (`Resolver::unmatched`: a missing header, a body that isn't JSON or XML, a path of
  the other kind, no match), blocks
  the send before anything goes out (`unsentRequest` / `unmatchedPath`, below), and the
  resolved preview shows the same error. Nothing is ever sent on its own: "Send `x`
  first" (`app.sendFirst`) opens `x` and sends it the normal way, prompts and the
  production confirmation included. The editors mark a Request variable of a named
  request `cm-var-request`. Completion after `{{` offers the file's `# @name`s; inside
  a Request variable it offers the next path segment (`src/lib/requestPaths.ts`):
  `response`/`request`, `body`/`headers`, then header names, or `$`/`*` and the JSON
  keys (`keyCompletion`, as the filter bar). Those come from `exchange_shape(filePath,
  name)`: the latest exchange's status, time received, and each side's header names
  and JSON body shape (`Exchange::shape`), or null when unsent, which still offers the
  structure with a hint that it hasn't been sent. The store (`app.exchangeShape`) reads
  it once per (file, name) until `sessionVersion` changes.
  A Request variable's hover card asks the Session what it reads now
  (`request_variable` → `Exchanges::read`, a `Reading`: unsent, the value as a send
  would insert it, shortened past `READING_LIMIT` characters, or why the path matches
  nothing) and shows it with the exchange it reads (the request, its file, the time
  received and the status; `readingCard` in `src/lib/exchanges.ts`). Every Request
  variable's card also carries a quiet note that Rider refuses to send it (ADR-0007),
  and so does the request's check strip, for as long as the request sends one and
  Rider is turned on in Settings → Portability (a `portability` check, `riderRefuses`,
  a note in the info tone after any problems, not a warning).
* **Portability.** `crates/httpdesk-text/src/portability.rs` holds the portability
  table: every construct HttpDesk reads that the editors might treat differently
  (directives, dynamic variables, `{{$auth.token(…)}}` and `{{$auth.idToken(…)}}`
  references to an Auth configuration, which REST Client won't resolve (#271), `> {% %}` handlers and `< {% %}` pre-request
  scripts, `>>` redirects, the GraphQL request types, `<@` file bodies, Request
  variables and HttpDesk's own comment lines), classified portable, JetBrains-only,
  VS Code-only or HttpDesk-only, each row citing the documentation (or, where the docs
  are silent, docs/research/http-comment-compat.md) it relies on. It is the one place
  to change when either editor adds support; the core's `tests/portability.rs` has a
  fixture per row. `portability(text)` finds the constructs line by line with the
  parser's rules, and `request_portability` gives them for a request's source as the
  Source view shows it (`request_source`); while the Source view holds typed text,
  `portability_text` gives them for that text instead, so they follow what is typed,
  like its problems. Settings → Portability has a switch per editor, **VS Code** and
  **Rider** (`portabilityEditors` in the app settings, keyed by `EditorName`, both off
  by default, never in the workspace): the editors the user shares files with. Notes
  show only for those turned on, filtered per construct in the page (`shownMarks` in
  `src/lib/checks.ts`; the core's table is the same either way): VS Code's are the
  constructs only Rider reads, Rider's those only VS Code reads, Request variables
  among them. The Source view and the file view mark each line with a construct shown
  in a gutter of its own (`lineMarks.ts`), whose hover lists those constructs, each
  saying what the editor it is a note for does with it and naming no other (the table's
  `hover`; HttpDesk-only lines name neither), so an editor turned off is never named; a
  line with constructs for both editors, one turned on, is marked with only that one's. The check strip adds a `portability` note per editor
  turned on that the request behaves differently in. HttpDesk-only lines behave alike in
  both editors, so they are shaded, not noted, and only while either editor is on.
  "Show portability notes as warnings" (`portabilityWarnings`, an app setting too)
  raises the notes of the editors turned on to warnings; while both are off it is
  disabled ("Turn on an editor above") and keeps its value. Every view reads
  `app.portability` (which editors, and the level) live; HttpDesk-only lines stay as
  they are, and a warning never blocks a send.
  A `# @name` two requests in a file share is flagged in the request's check strip
  (`duplicateName` in `src/lib/checks.ts`); it never blocks the send.
* **Undefined-variable checks** catch them before sending, without blocking it.
  `src/lib/checks.ts` reads what a send resolves (the URL; active params and headers;
  the enabled auth's fields, an API key's name only as a query param; the enabled body
  without `#~` lines or a form's comment lines) through the frontend resolver, so the
  checks follow every edit synchronously. A name missing behind a defined one counts
  where the outer reference is written; Circular references and unanswered Prompt
  variables don't count. Every editor underlines an Undefined variable (`cm-var-bad`);
  a masked field marks nothing, so its references are counted from the request, not
  the field. The Params, Headers, Authorization and Body tabs show how many Undefined
  variables each uses, and a strip above the sections (`CheckStrip.svelte`, hidden
  when empty) lists each once with where it is used and its quick fixes: add an empty
  variable to the selected environment, add an empty File variable at the top of the
  file (each opens its row with the value focused, through `app.editDefinition` with
  `add`), and select the first other environment that defines it. A `{{$name}}` the
  core doesn't generate, or a name a `@name =` line can't hold, has no fixes. The strip
  takes a list of `Check`s, one variant per kind of problem, so a new check (such as
  an environment a request's folder doesn't define) adds a variant, its entries in
  `requestChecks`, and a branch in the strip.
* **Circular references:** a reference that leads back to a name already being resolved
  (`a → b → a`, or `@host = {{host}}/v2`) is its own state, not an Undefined variable.
  Resolution stops at the repeated name, leaves that reference as written, and records
  the chain followed from the reference as written (`Resolver::circular`). There is no
  depth limit; a chain without a cycle resolves however long it is. The URL bar and body
  editor colour it apart (`cm-var-circular`) and hover shows "Circular: a → b → a". At
  send, each chain is its own warning ("Circular variable reference: a → b → a"); one in
  the URL's scheme or host fails the send with kind `circularVariable`, unless an
  Undefined variable is also there, which is reported first.
* <a id="find-usages"></a>**Find usages** (a hover card's button, or a variable's menu in
  the Environments modal, either view) lists every
  `{{name}}` reference in the workspace in the sidebar (showing it if it's hidden), in
  place of the tree, until closed. The search is the core's `workspace::usages(root, name, open)` behind the
  `find_usages` command: each `.http`/`.rest` file the explorer lists (open documents as
  the app has them, unsaved edits included, which `app.findUsages` sends), then the
  values in every folder's env files (the root's, then each folder's in explorer order). It finds direct references only, as written:
  a request's URL, param and header names and values, its auth fields (those of its
  kind, including a query API key's name, which is resolved at send; a header key's
  name is sent as written), its body text in any mode, its own `@name` values, the File variables at the
  top of a file, and environment and shared values. A request that uses `{{base}}`,
  whose value uses `{{host}}`, isn't listed under `host`; the `base` definition is. Each
  result (`workspace::Usage`, `Usage` in `src/lib/types.ts`) says where the reference
  is: file, request (as a search hit: index, name, method, URL), field (`RequestField`)
  and its UTF-16 range in the field's text, so a rename can edit it; a reference that
  isn't sent (disabled param, header, auth, body, section, or a `#~` form field or
  multipart part line) is `disabled` and listed as such. Clicking a result
  (`app.openUsage`) opens the request on its field (the URL bar, the row of a param or
  header, the auth field, the Body section, or the `.http` source, with the line selected, for a request's own
  `@name`), a File variable's row in Settings, or an environment value's cell in the
  Environments matrix (its row in the list view), on the folder of its env file; the
  list names that folder for values below the root (`Environment "dev" · api/`).
* <a id="rename-variable"></a>**Rename variable** (a variable's Rename everywhere… in the
  Environments modal, either view) renames an
  environment variable in Shared and every environment of the folder the Environments
  modal shows (`app.renameVariable(name, dir)`) and, with "Update references"
  (on by default), the references that mean that variable. Which ones follows
  ADR-0004's nearest-folder rule (`renameScope` in `src/lib/rename.ts`): renaming `old`
  in folder D's env files rewrites `{{old}}` in D's own env values, and in the `.http`
  files in D or below it, except those with a nearer folder (between the file and D)
  whose own env files also define a variable named `old`: for those requests `{{old}}`
  is that nearer folder's variable. Files outside D, and other folders' env files and
  their same-named variables, are left alone. Renaming saves the env files, so
  unsaved edits in the Environments modal are saved first (the user is asked). The form
  (`RenameVariable.svelte`, opened by `app.renameVariable(name, dir)` through
  `app.renaming`, which carries `dir`) gets D's pair and exactly the usages that will
  change from `app.renamePlan(name, dir)`. It refuses a name a reference can't use or
  one D's Shared or an environment already has, and, since there is no undo beyond
  version control, shows the files that will change with how many requests (File
  variables, environment values) in each before anything is written. On Rename the
  store renames it in a copy of D's saved pair, rewrites the references in its values,
  and saves it with the usual
  `save_environments` (a Secret stays in the private file); if that fails nothing else
  changes. Then each `.http` file with references is loaded, edited at the usages'
  ranges (`renameInFile` in `src/lib/rename.ts`: `{{ old }}` becomes `{{ new }}`, spacing
  kept; a request is found at its index or by name, method and URL, and a range that no
  longer holds the reference is skipped) and saved with `save_http_file` at once, so
  untouched requests keep their bytes. A file that already had unsaved edits gets the
  rename in memory only and stays unsaved. Both commands register their writes with
  `SelfWrites`, so the watcher doesn't report them. References are matched by name, so
  a `{{name}}` that resolves to a same-named File variable is renamed too.
* <a id="set-authorization"></a>**Set authorization…** (#306, a Multi-request edit, ADR 0015;
  a Request file's menu in the Explorer) writes one authorization into every request of
  the file. `planAuthorization` in `src/lib/multiEdit.ts` classifies each target (a
  request with its file) as `unchanged` (the same type and text, turned on, and no
  hand-written `Authorization` header; for No Auth, no authorization at all), `set` (none)
  or `replace` (any other: turned off, another type or text, a hand-written `Authorization`
  header such as `Digest …`). No Auth has no Replace, as Set header…'s Remove: every
  request with any authorization (turned off and hand-written included) is `set` and
  loses it. `applied(plan, replace)` is what gets written, and
  `setAuthorization` gives a request the authorization, turned on, removing every
  `Authorization` header line. What counts as the same authorization, the editor's type
  (OAuth 2.0 included) and a hand-written `Authorization` header live in
  `src/lib/authorization.ts` (`authIdentity`, `authType`, `unmodelledAuthorization`),
  shared with Shared authorization (`sharedLines.ts`). The form (`SetAuthorization.svelte`, through
  `app.settingAuthorization`) hosts `AuthEditor` on a scratch authorization
  (`toggleable={false}`; the Auth configurations of every environment of the file's env
  files) and shows the plan live; while OAuth 2.0 is chosen with no configuration
  picked (`shownType`), it can't be applied. `app.setAuthorization(path)` follows Rename
  variable's contract: refused (`refused` with every request's key) before the form and
  again on apply while a view of the file holds text that doesn't parse; the edit is
  [a change from outside its views](#changing-a-file) (a Preview tab stays one; Orphaned
  tabs' requests are in no file, so untouched): a clean file is saved at once, one with
  unsaved edits left unsaved; a toast gives the count. The serializer's in-place path (#304) writes only
  the authorization lines.
  #307 widens the target to a `MultiEditScope`: a Request file, a folder (the Explorer's
  folder menu; `requestFiles` under it, folders with their own env file included) or the
  Explorer's selection of several requests (the request menu, across files).
  `app.multiEditTargets(scope)` gives each request with its `TargetEnv`: the nearest env
  file's folder and the Auth configurations any environment of `envSetFor(path)` has
  (`anyAuthConfigurationNames`). Files not yet loaded are loaded (`loadDoc`) before the
  form. `planAuthorization` adds `warned`: requests to change whose env file has no
  configuration of the chosen OAuth 2.0 name in any environment; `warningGroups` groups
  them by env folder, each group with its own tick in the form, and `applied(plan,
  replace, ticked)` writes the warned requests of the ticked folders (those with another
  authorization only under Replace too). The form offers the union of the files'
  configurations, completes `{{` from every file's variables (`filesScope` in
  `src/lib/vars.ts`), and lists the files that will change with their request counts
  (`MultiEditPlan.svelte`, shared with Set header…: a `Summary` with a row per group that
  isn't empty, each warned env folder a row with its "Set anyway" tick, each row's count
  opening to its requests' names by file (`itemsOf`), a row for files with unsaved edits
  (`unsavedRow`), the total only when several rows change (`PlanRow.changes`), and the
  `FileCounts` list when several files change). It is left out until there is a plan
  (no configuration picked; Set header…: no valid name), the primary button saying what
  to do first. The form's Modal is anchored at the top (`anchor="top"`), so the Summary,
  fitted to its content, grows the window downward and moves nothing above or beside
  the field being worked on (docs/controls.md "Stable layout"); the Modal's `target`
  names the scope in the title (`targetLabel`), `size="form"` gives the four forms that
  edit across files one width, and `onsubmit` applies on ⌘/Ctrl+Enter or Enter in a
  field. The Auth editor is `compact` there (no section bar, no empty pane for No Auth,
  one short help line with the rest in an `InfoTip`). A link to the Environments window (`AuthEditor`'s `onleave`) closes the form
  first. A request's menu offers both Multi-request edits for the selection it is in, or
  for itself alone. Refusal covers every file of the scope before anything changes;
  then file by file (`editFiles`, shared with both renames), a clean file is saved, one
  with unsaved edits left unsaved, and one whose save fails left unsaved too; the
  closing message (`closingToast`) names both, and is an error when a save failed. Its
  *Show files* action (a `Toast.action`) calls `app.showChanged`: the Explorer, with the
  edited files and their folders expanded and the changed requests selected.
* <a id="set-header"></a>**Set header…** (#308, a Multi-request edit beside Set authorization…;
  the same menus and `MultiEditScope`) sets or removes one header. `planHeader` in
  `src/lib/multiEdit.ts` matches names in any case: for Set, `unchanged` is exactly one
  line of it, turned on, with the value; `set` none; `replace` a different value, a
  turned-off line, more than one line, or a turned-off Headers section (it isn't sent).
  For Remove, requests with any line of it (on or off) are `set`: Remove has no Replace,
  so each one loses it. `setHeader` changes the first line in place (its casing and description
  kept, turned on) and drops the others, adds a missing one after the last header, or
  removes every line; Set turns the Headers section on (a full render then: every header
  line's marker changes). `headerChangeError` refuses an empty or malformed name and
  `Authorization`, and `apiKeyHeaderConflicts` finds requests whose API Key auth is sent
  in that header, which the form refuses too (the form offers Set authorization… instead). The
  form is `SetHeader.svelte` through `app.settingHeader`; `app.setHeader(scope)` shares
  Set authorization…'s preparation (`multiEditReady`: load, no requests, refusal) and
  apply loop (`multiEditApply`: `editFiles`, which goes through `changeAndSave` file by
  file, and the closing message's counts). The header lines are written in place (#303).
* <a id="rename-auth-configuration"></a>**Rename Auth configuration** (the Rename button
  of the Environments modal's Auth configurations, #305) follows Rename variable's
  contract (`app.renameAuthConfiguration(name, dir, environment)`, the form
  `RenameAuthConfiguration.svelte` through `app.authRenaming`, its preview from
  `app.authRenamePlan`). It renames the configuration in every environment of folder D's
  pair that has it (`renameAuthInEnvironments` in `src/lib/authRename.ts`), so a
  reference keeps meaning one configuration whatever environment is selected; the new
  name must be free in each of them. With "Update references" it rewrites each
  `$auth.token(…)` / `$auth.idToken(…)` naming it, quotes and spacing kept, in every text
  of a request (the `Authorization` value as written included) and in File variables
  (`renameAuthInFile`). Which files: those whose requests get the configuration from D's
  env file in some environment, i.e. the environment in `app.envSetFor(path)` comes from
  D's public file (`source.public`) and has a configuration of that name
  (`governsAuthConfiguration`); Auth configurations come with an environment from the
  nearest public file defining it (ADR-0004), so a nearer folder's same-named
  configuration is another one. Open files are read as the app has them, others from disk
  (`read_http_file`). As Rename variable: refused while a file it would rewrite is blocked
  by text that doesn't parse; D's pair is saved first and nothing else changes if that
  fails; clean files are saved at once and files with unsaved edits are left unsaved; the
  edits are made as coming from elsewhere, so a Preview tab stays one and Orphaned tabs
  aren't touched. A token-only change is written in place (`auth_and_headers_in_place`).
* **Prompt variables** (VS Code REST Client): `# @prompt name [description]` or
  `// @prompt …` in a request's comment lines asks for a value at send. They are kept
  as ordinary directives, so the file is written back unchanged; `Request::prompts()`
  (and `requestPrompts` in `src/lib/http.ts`) reads them, a name declared twice once.
  Before a send, the store asks for every prompt without a remembered value in one form
  in the shared Dialog (`DialogState.fields`; the description is the help text, Cancel
  cancels the send), then the production confirmation if any. Names `password`,
  `passwd` and `pass` (any case) are typed masked; every field has a reveal button.
  Values are remembered per request (by its frontend key, so reopening the tab doesn't
  ask) in the workspace's Session (`httpdesk_core::session`, owned by the shell's
  `AppState`), in memory only: never in settings, env files or the `.http` file, and
  gone when another workspace opens or the app quits. The webview holds none of them:
  it sets and forgets them with `answer_prompts` / `forget_prompt_answers`, reads them
  with `prompt_answers` for the editor's marks and the preview, and sends only the
  request's key (`requestKey`) with `send_request` and `preview_request`, which take
  the answers from the Session. `Resolver::with_prompts` puts them over every other
  variable of the same name, used as typed, and also inside File variables and environment
  values that reference them (unlike REST Client). An unanswered prompt is left as
  written and reported apart (`Resolver::unanswered`): it's never an Undefined variable.
  The editors mark it `cm-var-prompt` (hover "Asked when sent"); the resolved preview
  shows it as written (a placeholder, so a prompted host isn't a URL error), shows a
  masked value as `••••••••`, and offers "Forget prompted values", after which the
  next send asks again.
* **Cookies** set by a response are kept in the Session's cookie jar
  (`cookies::CookieJar`, `Session::cookies`) and sent on later requests they match, as
  JetBrains and REST Client do. Matching is RFC 6265's (domain, path, expiry), using the
  `cookie_store` crate; a `Secure` cookie goes over https only, `localhost` included
  (cookie_store would send it to `http://localhost`, as browsers do; neither editor
  does). Cookies set on redirect hops are kept and sent on the next hop. The jar isn't
  scoped by environment: domain matching keeps hosts apart. The pooled clients outlive
  workspaces, so a client has no jar of its own: `execute_on` takes the jar of the
  Session the send started in, and the client's store (`cookies::Recorder`) uses it for
  that send only, while still recording what each response set for the Cookies tab.
  `# @no-cookie-jar` (REST Client's and JetBrains' tag) sends none of the jar's cookies
  and keeps none it receives; the Cookies tab still lists them. A `Cookie` header the
  user wrote is sent instead of the jar's (reqwest asks the store only when there is
  none). The Request tab shows the `Cookie` header the jar gave the final hop. The jar
  lists its cookies (`list`, by domain, path and name, each with the Cookies tab's
  attributes and an absolute expiry) and deletes one (by domain, path and name) or
  all, for the Session panel.
* **The sidebar and its rail** (#218). The sidebar (`Sidebar.svelte`) is the first pane
  of App.svelte's outer `SplitPane`, its width kept in settings as `sidebarWidth`. It is
  open or collapsed (`sidebarHidden`, `app.sidebarShown`); collapsed, the pane is hidden
  but stays mounted, and App.svelte shows the **rail** in its place (`SidebarRail.svelte`,
  a 40 px `nav` named "Sidebar" in the sidebar's colours) with a button per view,
  Explorer and History. The view the sidebar was last on (`app.sidebarView`, not saved:
  each start is on the Explorer) is marked there (`aria-current`, and the text colour
  where the other view is muted), and is what ⌘B / Ctrl+B reopens. The sidebar collapses by the Collapse sidebar
  button at the end of its header, by `toggle-sidebar` (⌘B / Ctrl+B, View → Show
  Sidebar, a checked item for "open"), or by dragging its separator well past the
  minimum width (below half of it: `SplitPane`'s `oncollapse`), which saves no width, so
  it reopens at the last saved one. It opens by a rail button (on that view, with focus
  in it), `toggle-sidebar`, dragging the rail's edge outward, or a command that puts
  focus or results there (Focus Explorer, Focus History, Search Requests, Find usages).
  Focus follows (App.svelte): collapsing with focus in the sidebar or on its separator
  moves it to the rail's marked button, and opening with focus on the rail moves it into
  the opened view. The top bar has no sidebar toggle.
* **The Preview tab** (#244, GLOSSARY **Preview tab**). A tab (`Tab` in `tabView.ts`)
  carries `preview: true` while it is the workspace's Preview tab; at most one does.
  Navigation opens it: a click, Enter or Open on a request in the explorer, a search
  hit, a Find usages result, View file as text (the explorer's file menu, the request's
  button, the tab menu, Request → View File as Text), the File view's Request button and
  the Problems panel all pass `{ preview: true }` to `app.openRequest` / `app.openFileView`.
  A new tab opened that way replaces the Preview tab in place (`placeTab`), without a
  question (its edits, made elsewhere, stay in the document) and without joining the
  Reopen Closed Tab list; navigating to a tab already open just shows it. Without
  `preview` (a double-click in the explorer, New request, Duplicate, …) the tab is kept.
  `app.keepTab` keeps it: a double-click on the tab, Keep open in its context menu,
  File → Keep Open (`keep-tab`), a Send from it, a Rename from it, and the first change
  made in its editor. That last one is a snapshot diff: the request editor calls
  `app.noteTabEdits` whenever its request changes, and the store compares the request
  with `previewShot`, which every change made elsewhere (the file view, Rename variable,
  a rename in the explorer, a reload or save) moves along by running through
  `fromElsewhere`. Typing in a Preview File view keeps it (the `typed` host hook of
  `TextViews`). The tab's name is italic while it is the Preview tab. The **Preview tabs**
  switch (an app setting, `previewTabs`, on unless saved `false`; Settings → General,
  `app.setPreviewTabs`) turns it all off: `placeTab` ignores `preview`, turning it off
  keeps the open Preview tab, and a restored Layout's Preview tab comes back kept.
* **The Session panel** shows what the workspace's Session holds. It lives in the
  panel area below the requests (`PanelArea.svelte`, docked by App.svelte in a
  stacked `SplitPane` whose sized pane is the second (`end`), its height kept in
  settings as `panelHeight`), shown and hidden by View → Show Session (⌘J / Ctrl+J). A
  panel's command (⌘J, ⇧⌘M, Show Runner) shows its panel and puts focus in its list
  (`app.togglePanel` asks with `panelFocusWanted`, and `PanelArea` focuses the list with
  `focusList`, else the panel itself); with the panel showing and focus elsewhere it only
  focuses the list, and from inside the panel it hides it (#195). Clicking Terminal in
  the panel switcher asks the same way, the Terminal panel already showing or not
  (`focusOnClick` on its line in `PANELS`), so the active Terminal takes the keyboard;
  arrow keys in the switcher leave focus on it. The button left of Hide panel, or a
  double-click on the header's empty part, makes the panel shown a **Filled panel** and
  restores it (#434): `app.panelFilled`, in memory only and cleared as `app.panel` becomes
  null, which App.svelte passes to the `SplitPane` as `filled`. Either gives the
  Terminal panel's active Terminal the keyboard again (`focusOnClick` too). The store restores it when
  the user turns to what it covers: `app.showTab` (a request tab chosen, and through
  `showView` every `openRequest` and `openFileView`, the tab already active included),
  `app.send`, `app.toggleSource` (Show .http Source), the Response Position commands, and
  the active tab closed or deleted by the user. A Terminal send opens its
  tab with `behindPanel` and sends with `sendTab`, so it leaves the panel filled; Runs and
  panel switches never touch it. Tests: `e2e/filled-panel.spec.ts`. Below the panel
  area, App.svelte puts the **bottom bar** (`BottomBar.svelte`, a `<footer>`, role
  contentinfo, named "Bottom bar"; it pairs with the top bar). It is not the **response
  status bar**, the strip at the top of the response pane in ResponseViewer (status, time,
  size, Copy and Save); "status bar" alone names neither. The bottom bar is a thin strip
  as wide as the content area, under the panels it opens, with the sidebar running down
  beside it, always shown (no setting hides it), in the theme's panel
  colours. **Its rule: an item only opens or shows something** (a panel, a Settings
  category via `app.openSettings(category)`, a prompt, a Panel preview); no item changes a
  setting or anything else by itself. **Nothing at its right end moves**
  (#235): Portability, History and Scripts each have a permanent slot of fixed width, sized for its widest
  text, and a condition changes only what's inside it (text and tone, muted in the
  normal state), never whether it's there or how wide. At its left end,
  the **panels' slots** (`PanelSlots.svelte`, #430): Session, Terminal, Problems and
  Runner, always there, each with its state after its name and as wide as its text; the
  Runner is last, so no other slot moves during a Run (the panel switcher has the same order). A slot is a pressed toggle
  (`aria-pressed`, an accent edge and background while its panel is open): a click runs the
  panel's command, or hides the open panel wherever focus is. Its accessible name
  gives the panel, its state in words and its shortcut. Pointing at a slot, or focusing it
  from the keyboard, shows its **Panel preview** (#431), a card in the popup layer
  (`PanelPreview.svelte`) with what is in the panel now, filled by a component per panel
  (`SessionPreview`, `RunnerPreview`, `TerminalPreview`, `ProblemsPreview`) that exists only
  while it shows: the Session is read again as it changes (`sessionView`), and the active
  Terminal's last lines (`Terminal.lastLines`) every 400 ms. When it shows and closes, and
  where Tab and focus go, is `panelPreview` (`src/lib/panelPreview.svelte.ts`). Tests:
  `e2e/panel-preview.spec.ts`, `e2e/panel-preview-contents.spec.ts`, and
  `e2e/runner-preview.spec.ts` for the Runner's buttons (#432). The rows of the Session,
  Terminal and Problems Panel previews are buttons (`PreviewRow`): they copy a Global variable's
  value (which itself never shows) or open the Session panel, show a Terminal, and open a
  problem's file view (#433, `e2e/panel-preview-actions.spec.ts`). Open panel at full size
  opens the panel filled in one step; over a filled panel a preview has none, and its Open
  panel shows that panel as big (#435, `e2e/panel-preview-full-size.spec.ts`). **Runner**: below.
  **Terminal** (#258): how many there are, in the text colour while one runs a program
  other than its shell; its name says which ("3 Terminals, claude and npm running",
  `terminalSummary`, `src/lib/terminalSummary.ts`); on Windows, where the program can't be
  seen, only the count. A click with no Terminal starts one. **Problems**: the settled
  count, warning-toned, "99+" above 99, nothing at zero (#217). Next to the right end,
  the active tab's file (the caret in a File view, and its line endings and encoding), for
  a request tab or a File view, from its document's `lineEnding`, `mixedEndings` and `bom` (labels and tooltips from `fileFacts`, src/lib/fileFacts.ts:
  "LF" / "CRLF" / "Mixed", "UTF-8" / "UTF-8 BOM"; the tooltips say HttpDesk keeps them as
  the file has them). They follow the active tab and the document as reloaded from disk;
  there are none with no tab open or while a History entry, a named exchange or the
  environment editor covers the tabs (#231). In a File view the caret's "Ln l, Col c"
  comes before them, at least as wide as "Ln 9999, Col 999" in tabular numerals, so
  neither moves: 1-based, the column counting
  characters (code points), not the editor's UTF-16 units (`caretFact`). The view's
  editor publishes its main selection head (`app.setFileCaret`, by tab id) from the
  start and on every selection or text change, so a jump from the Problems panel shows
  too; a request tab shows none (#232). The file's facts come and go without moving
  anything, and in a narrow content area they are cut off first, then the right end from its
  left, and no panel's slot. At the
  right end, workspace-wide state, left to right: **Portability, History, Scripts**.
  **History** reads a muted "History on" while the History switch
  is on and "History off" in the text colour (a deliberate choice, not a warning) while
  it's off (`app.history.enabled`); clicking it opens Settings at History (#229).
  **Scripts** reads a muted "Scripts trusted" while the workspace is trusted, a muted
  "Scripts ask" while it hasn't been asked (the first send that would run a script
  asks), and "Scripts skipped", warning-toned, while "Send without scripts" is in force
  (`app.trust.skipped`). Skipped, clicking it asks again (`app.trust.askAgain`, #228);
  otherwise it opens Settings at Trusted workspaces, where trust is kept and revoked
  (the open workspace is listed there once trusted; the section says HttpDesk asks the
  first time a send would run a script). **Portability**, left of History, sized for
  "VS Code · Rider": the editors turned on in Settings → Portability ("VS Code",
  "Rider", "VS Code · Rider"), or "HttpDesk only" with both off, when no Portability
  notes show (`portabilityLabel`); it opens Settings at Portability (#230). The top bar
  keeps only the update progress pill as its status. The
  area shows one panel at a time with a switcher, so the Runner panel joins it as another
  `PanelId`, with its name and command (`PANEL`, src/lib/panels.ts) and a line in `PANELS`. The panel is one section per part of the Session
  (`SessionNamedExchanges.svelte`, `SessionGlobals.svelte` and `SessionCookies.svelte`, in that order), each a component that reads its part through
  `sessionView`, which reads again whenever `app.sessionVersion` goes up (a send
  whose response set cookies, a named request's send, a send whose scripts ran, a delete
  or clear, another workspace), wrapped in `SessionSection` for
  its heading, count and Clear button. The sections' rows are one list
  (`src/lib/sessionList.ts`, on `use:rovingList`; #194): Enter opens a named exchange or
  copies a value, Delete forgets or deletes the row and focus goes to the next row (else
  the one before, else the list), and Shift+F10 opens the row's menu. The page's side of the Session (that version, the
  exchange shapes completion reads, an opened exchange, the test markers, and the
  panel's deletes and clears) is `src/lib/session.svelte.ts`; workspace trust is
  `trust.svelte.ts` and runs `runner.svelte.ts`. Each gets what it needs from the store through
  a small host interface, and `app.*` hands over to them. The Global variables section lists each one's
  name and value, with a Delete button each and Clear Global variables
  (`session_globals`, `delete_global`, `clear_globals`); nothing is edited by hand. The Acquired tokens section (#312) lists every
  token the Session holds, one row per fingerprint, without any token value
  (`session_acquired_tokens` → `auth::actions::held_tokens`, which also says whether a send
  uses each: its configuration, resolved from the files as they are now for the folder of
  its env file or a folder below with env files of its own, still has the fingerprint it
  was acquired with). Discard drops one token
  by the number the Session gave it (`discard_acquired_token` → `AcquiredTokens::discard`:
  the configuration's last token request and an acquisition in progress are left alone);
  Clear Acquired tokens is `AcquiredTokens::clear`, exactly what Clear session does to
  them (`clear_acquired_tokens`). The section reads again when the Session or the
  environments change and just after a token stops being used (`nextHeldTokenCheck`). The Cookies section uses the Cookies tab's table
  (`CookieTable.svelte`) with a Delete button per cookie (`session_cookies`,
  `delete_cookie`, `clear_cookies`); nothing is edited or added by hand. The Named
  exchanges section lists each named request's latest exchange with its file, status
  and time received (`named_exchanges` → `Exchanges::list`). Forgetting one
  (`remove_named_exchange`) or all (`clear_named_exchanges`) makes their Request
  variables read as unsent, and drops the test marker of the request whose send
  recorded each (the store remembers that request's key per exchange). Opening one
  (`open_exchange`) shows it in the normal response viewer in a modal
  (`ExchangeView.svelte`), never in the request's tab: the exchange keeps the response
  as shown (`Exchange::shown`), and the shell keeps the exchange's own body under a new
  response id (`Exchange::reopened`), so it's fetched by id like any body (ADR-0006),
  shares the exchange's bytes rather than copying them, and is released when the modal
  closes without touching the tab's response. Clear session
  (the panel's button and Request → Clear Session…) asks first, then empties every
  section with one call (`clear_session` → `Session::clear`, which destructures the
  Session so a new section can't compile without being cleared too: prompt answers,
  cookies and named exchanges today), and drops the tabs' and tree rows' test markers.
* **Terminals** ([ADR-0012](adr/0012-terminals-are-user-started-shells.md)). A
  **Terminal** is the user's login shell in a PTY, in the workspace folder; the
  **Terminal panel** (`TerminalPanel.svelte`, the `terminal` `PanelId`) shows it.
  View → Toggle Terminal Panel is Ctrl+` on every OS (a `ctrl` shortcut,
  `src/lib/platform.ts`: Ctrl itself, where `mod` is ⌘ on macOS; it matches the
  physical backquote key). `app.toggleTerminalPanel` shows the panel and focuses the
  Terminal, focuses it when the panel shows and focus is elsewhere, and from inside
  the Terminal hides the panel and puts focus back where it was (the command turns
  the focus marks on like every command that moves focus, ADR-0002, so the ring is
  drawn there; its menu item is ticked while the panel shows, like the other panels')
  (`Terminals.focusBefore`: the element focus came from when it last went into a
  Terminal). **A shell starts only when the panel is shown with no Terminal**
  (`Terminals.ensure`, called by the panel when it mounts): the open panel isn't in
  the Layout or settings, so restoring a workspace never starts one. New Terminal starts
  another, and so does Ask agent once the user confirms its popover (ADR-0018, "Ask
  agent" below).
  *Shell side* (`src-tauri/src/terminals.rs`): `Terminals` owns the live ones by id.
  `terminal_start(cwd, cols, rows, onOutput)` spawns `$SHELL -l` (else `/bin/zsh` on
  macOS, `/bin/sh` on Linux; on Windows `pwsh.exe` if it's on PATH, else
  `powershell.exe`) with the app's environment plus `TERM=xterm-256color`,
  `COLORTERM=truecolor`, `TERM_PROGRAM=HttpDesk`, `TERM_PROGRAM_VERSION`, and
  `LANG=en_US.UTF-8` when `LANG` is unset, empty or `C`, and, when the app carries the
  `httpdesk` CLI, its folder first on `PATH` and its path in `HTTPDESK_CLI` (see "The
  `httpdesk` CLI"). Each Terminal has a reader
  thread, a batcher (reads joined until 4 ms of quiet or 64 KB, then sent as one raw
  message) and a waiter that reaps the shell. Output goes to
  the Terminal's own `ipc::Channel` as raw bytes (an `ArrayBuffer` in the page); a
  shell that exits by itself then sends `{ "exit": code }` and its Terminal is gone.
  **A program can't write faster than the page draws.** `Channel::send` never
  blocks, so the page says how much it has drawn: each `xterm.write` has a callback,
  and every 128 KB drawn the page calls `terminal_ack(id, bytes)`. The batcher waits
  once the page has 1 MB it hasn't acknowledged (`UNDRAWN`); the bounded queue of
  reads behind it fills, the reader stops reading, and the PTY holds the program
  back, as in any terminal. So an endless producer (`yes`) costs the page a megabyte
  at most, not its memory. A Terminal that is closed, or whose shell has exited,
  waits for nothing. (The mock's fake Terminal counts the acknowledgements:
  `__mock.terminals[].acked`.)
  `terminal_write(id, data)` takes bytes, not text: what xterm.js sends is UTF-8
  for typed text (`onData`) and raw bytes for a mouse report in the one-byte
  encoding (`onBinary`), and the page keeps both in one queue, in order.
  `terminal_write`, `terminal_resize` and `terminal_close` run off the main thread.
  The list of Terminals is locked only to find one, and a write takes that
  Terminal's own lock, so a write a full PTY blocks stalls no other Terminal.
  `close` hangs up the PTY's foreground process group and the shell (SIGHUP; on
  Windows, TerminateProcess), and kills them outright (SIGKILL) if the shell is
  still there after a second. It returns only once the shell has been reaped,
  however long that takes: after a kill no process can refuse, the wait is for the
  OS alone. `close_all` runs when another workspace opens
  (`open_workspace_blocking`), on a page load (`page_loaded`, so a reload leaves no
  shell behind) and when the app exits (`on_run_event`, `RunEvent::Exit`). A program
  the user detached from the Terminal (`nohup … &`) is theirs and may outlive it.
  *Page side* (`src/lib/terminals.svelte.ts`): `app.terminals` holds each `Terminal`:
  its xterm.js emulator (`@xterm/xterm` with the fit addon; `--mono` at the editors'
  size, a bar cursor, 10,000 lines of scrollback) in an element of its own, which
  the panel puts in its body while it shows (`attach`) and takes out when it goes
  (`detach`). The shell starts on the first attach, at the size the emulator fits
  there; a `ResizeObserver` refits it, and the shell is told each new size. Output is
  decoded as one UTF-8 stream (`TextDecoder` with `stream`), so a character split
  between two messages shows whole. What is typed is sent one write at a time, in
  order, joining what was typed meanwhile. The colours are the `--term-*` variables
  (`src/app.css`, both themes: background, text, cursor, selection and the 16 ANSI
  colours), read when a Terminal is created and again whenever the effective theme
  changes: `applyTheme` calls `Terminals.recolor` once `html[data-theme]` holds the
  new theme (a chosen theme, or the OS appearance under System), and every Terminal
  repaints, hidden ones too. App zoom is the webview's zoom, so it scales the
  Terminal's text with the editors' and nothing multiplies the font size; the
  panel then holds fewer or more cells, which the `ResizeObserver` refits (a hidden
  Terminal is refitted when attached) and the shell is told. A shell that can't start leaves the
  Terminal open with the reason in red; a shell that exits closes its Terminal, and
  with none left the panel hides. Opening another workspace disposes them
  (`Terminals.reset`) and hides the panel. **Leaving asks first** when a Terminal is
  running a program: `app.confirmLeaving`, before another workspace opens
  (`openWorkspace`) and before the window closes (`confirmQuit`), asks every Terminal
  which program it runs (`Terminals.running`: asked now, not the label last polled) and, if any does, names them in a "Program still
  running" question (Cancel focused; Quit or Open workspace). With unsaved files too
  it is the one "Unsaved changes" question, which then also names the programs.
  Shells at their prompt never cause a question, and neither does Windows, where
  the query answers none (`e2e/terminal-confirm.spec.ts`). xterm.js builds its own helper
  `<textarea>`, inside the dependency: the text-fields guardrail scans the app's
  source, and nothing in it creates one.
  *Keys* (ADR-0005's amendment): a focused Terminal takes the keyboard.
  `terminalKeyRoute(key, os)` (`src/lib/terminalKeys.ts`, pure) says where a key
  pressed in one goes: Esc to the Terminal; Ctrl+` and Ctrl+Shift+` to the app; on
  macOS ⌘ combinations to the app and the rest, every Ctrl key included, to the
  Terminal; on Windows and Linux Ctrl+Shift combinations to the app and the rest,
  plain Ctrl keys included, to the Terminal. Two callers ask it. The emulator's
  custom key handler returns false for an app key, so xterm.js leaves it alone and
  it bubbles. The window's key handler (`App.svelte` `onKey`) calls
  `app.terminals.handleKey(e)` first, which finds the Terminal the key was pressed
  in (`terminalAt`): a Terminal key stops there, with its default prevented even
  when the emulator made nothing of it (Ctrl+, on Windows), so no app command and
  no macOS menu item runs; only a key that types keeps its default, since the
  character arrives in the events after its keydown. Of the app's keys, the
  Terminal's own come first (`terminalEditKey`): ⌘C, ⌘V and ⌘A on macOS,
  Ctrl+Shift+C and Ctrl+Shift+V elsewhere copy the selection, paste (xterm's
  `paste`, bracketed when the program asked) and select all, through the clipboard
  plugin. The rest go to the command registry as anywhere. **Clear Terminal**
  (View menu) has ⌘K on macOS only, and only from inside a Terminal (`keysWhen` on
  its command): from anywhere else ⌘K is still Search Requests' alias. The menu
  shows a command's shortcut only on the OSes in its `keysOn`.
  *Context menu*: a right-click on the Terminal (`TerminalPanel.svelte`) opens the
  app's Menu with Copy, Paste, Select all, Clear, New Terminal, Start Agent, Close Terminal and Hide panel, not the edit menu
  the emulator's textarea would get as a text field. Shift+F10 and the Menu key
  are the shell's, like every other key. On Linux, where the Edit menu's items are
  app commands, they act on a focused Terminal too (`Terminal.editActions`: Copy,
  Paste, Select All).
  *Several Terminals* (#254): each is a tab in the panel area's header
  (`TerminalTabs.svelte`, shown while the Terminal panel is), in the order they were
  started. View → New Terminal (Ctrl+Shift+` on every OS, a `ctrl` shortcut like the
  panel's; `app.newTerminal(cwd?)`, the workspace folder unless a folder is given)
  adds one, shows the panel and focuses it. Close Terminal, Next Terminal and
  Previous Terminal have no key (`Terminals.close`, `app.stepTerminal`, which goes
  round at the ends and shows the panel). A tab's × and a middle-click close its
  Terminal; the next tab (else the one before) takes an active one's place, and
  takes focus if the panel area had it. Closing the last hides the panel, and a
  shell that exits closes its tab whatever its exit code. A tab's name is
  `Terminal.label`: its Terminal name (below), else its Terminal title (below), else the program in the foreground, else the shell's name
  (`terminal_start` returns `{ id, shell }`, the shell program's file stem), else
  "Terminal" before the shell has started or when it couldn't. The program comes
  from `terminal_foreground(id)`: on Unix the PTY's foreground process group
  (`tcgetpgrp`), null when that is the shell's own, else the name of its leader, or
  once the leader has exited (the `cat` of `cat file | less`) of the first process
  left in the group, so a Terminal counts as running a program for as long as its
  foreground group isn't the shell's; always null on Windows. The name
  (`src-tauri/src/terminals/naming.rs`) is the word the user typed, as far as the OS
  says: the OS's own name for the process (`/proc/<pid>/stat` on Linux, `proc_name`
  on macOS) is the interpreter's for a script started through `#!/usr/bin/env node`
  (`node` for `npm`), so a process whose arguments (`/proc/<pid>/cmdline`;
  `KERN_PROCARGS2` on macOS) show it is the interpreter of an executable `#!` script
  is named after the script, and a title a process gave itself is cut to its first
  word (`npm run dev` is `npm`). It
  takes the Terminal's PTY lock, never the writer's, so it answers while a write
  waits on a full PTY. **One poller** (`Terminals.watch`, `terminals.svelte.ts`)
  asks, only while the workspace has a Terminal: the Terminal the panel shows every
  1.5 s, for its tab, and the others, and all of them while the panel is hidden,
  every 3 s, for the bottom bar's Terminal slot (#258). #252 has only the Terminal
  on screen polled and the bottom bar ask "on demand"; a slot that is always on
  screen and must say "claude running" with the panel hidden (#258) has no moment
  of demand, so the hidden ones are polled, at half the rate. A Terminal is also
  asked when the panel shows it, and every one before leaving the workspace
  (`Terminal.refreshProgram`). So every tab's label follows, the ones not showing too.
  *Terminal name* (#315): the user names a Terminal by renaming its tab in place
  (`TerminalTabs.svelte`): a double-click on the tab (which, on a tab not showing,
  shows its Terminal first), Rename… in the tab's context menu (the app's Menu,
  labelled "Terminal <tab text>": Rename… and Close), or F2 on a focused tab, handled
  by the tab itself, so F2 in a Terminal still reaches the program; it is no app
  command and not in Keyboard Shortcuts. The tab's text becomes a `textFieldAttrs`
  input labelled "Terminal name", starting with the Terminal name selected, else
  empty with the tab's text as placeholder. Enter commits, Escape cancels, focus
  leaving commits (not to the field's own edit menu, which gives focus back; if
  that menu closes elsewhere, that commits too). After Enter or Escape focus goes
  to the Terminal (shown), or back to the tab when F2 started it. While the field
  shows, the tab's click, double-click, middle-click, context menu and strip keys
  leave the field's events alone, and the field keeps what is typed while the tab's
  text changes underneath; a Terminal that ends takes its rename with it. A name
  is trimmed, and an empty one clears it (`Terminal.rename`); names needn't be unique.
  The name is `Terminal.name`, page state only: never in the Layout, History,
  Session or settings, gone with the Terminal (ADR-0012 stands).
  *Terminal title* (#316): page only, nothing on the shell side. The emulator's
  title change (xterm.js `onTitleChange`: OSC 0 and 2) gives `Terminal.terminalTitle` the
  title cleaned by `cleanTitle` (`terminalTab.ts`: control characters and Unicode
  format characters (Cf: bidi controls, zero-width characters) removed, but for the
  zero-width joiner and a flag's tags, which emoji are made of; whitespace runs and
  line breaks one space, trimmed, capped at 256 characters; null when empty). Where
  the foreground can be seen (not Windows) it then asks for the foreground
  (`refreshProgram`), so the tab follows without waiting for the poll: one such
  question at a time per Terminal, and one more after it if titles came meanwhile.
  There the title counts only while `program` isn't null, and belongs to the
  program the first question asked after it finds; a `refreshProgram` that finds
  only the shell, or another program, drops it, so a shell's own title is never
  shown and a program's doesn't stay with the next program, even when no poll saw
  the shell between them (`vim x; less y`); a question asked before the latest
  title was set leaves it alone (`Terminal.titleChanges`). On Windows a title counts
  from when it is set until an empty one is, and no question is asked for it. It is shown as
  text only (Svelte's text interpolation and the tooltip's text), and is page state
  like the name (`e2e/terminal-title.spec.ts`).
  *Tab text* (`terminalTab`, `src/lib/terminalTab.ts`, pure, beside
  `terminalSummary`): from a Terminal's name, title, program, shell and whether the
  foreground can be seen, the tab's text (the first of Terminal name, Terminal title
  as above, program, shell, else "Terminal") and its tooltip
  (the text, then " — " and the program when one runs and the text isn't it: "api
  server — npm"). `Terminal.tab` calls it and `Terminal.label`, the tab's text and
  accessible name, is its text; the tab carries the tooltip (`use:tooltip`, none
  while the field shows).
  *Terminal number*: `Terminals.add` numbers the workspace's Terminals 1, 2, 3… in
  the order they start (`Terminal.number`; a closed Terminal's number isn't given
  again, and `reset` starts over). It is the page's, not the shell's id for the
  Terminal (`shellId`), which counts the Terminals of every window. While a Terminal
  has no Terminal name its tab shows the number before its text, small and muted
  (drawn by CSS from `data-number`, so it isn't in the tab's text or accessible name),
  and its tooltip ends with it ("zsh (Terminal 2)"): it is what a Terminal send's
  dialog line and History mark call an unnamed Terminal by (`terminalTab`'s `number`). The bottom bar's Terminal slot and the leave-workspace
  question take `Terminal.program` only, so they keep naming programs, not names or
  titles (`e2e/terminal-name.spec.ts`, `e2e/terminal-title.spec.ts`).
  *Open in Terminal* (#259): the Explorer's context menu on a folder and on a file
  (`TreeItem.svelte`, after the item that shows it in the file manager) calls
  `app.newTerminal` with the folder, or the file's folder: a new Terminal there, in
  the Terminal panel, focused. Request rows don't have it.
  The dev mock has a fake Terminal that echoes what is written to it and runs `zsh`
  (`__mock.terminals`, `terminalOutput`, `terminalExit`, `terminalFlood`,
  `terminalProgram(id, name | null)` for its foreground program, never reported
  under `?platform=windows`, `terminalForegroundAsked`, and each one's `bytes` (what was written to it) and `acked`; `?terminal=fail`, or
  setting `__mock.terminalFails`, fails every start from then on). `?zoom=page` has the mock zoom the page (CSS
  `zoom` on the root) when the app sets the webview zoom, which otherwise it only
  records.
  *Links* (#257, `src/lib/terminalLinks.ts`): xterm's `web-links` addon finds the
  `http`/`https` URLs in the output, and a ⌘-click (Ctrl-click on Windows and Linux,
  by `currentOS()`) on one opens it in the browser; a plain click stays the
  Terminal's. The page asks the shell (`open_terminal_link`), and the shell
  (`Browser` in `opening.rs`) opens only `http://` or `https://` followed by a
  host, with no whitespace or control character, whatever the page sends: Terminal
  output is whatever a program printed, and the OS hands a `file:` or app-scheme
  URL to whichever app claims it. It calls the opener plugin from Rust, so the
  webview's own `opener:allow-open-url` stays scoped to the project's GitHub
  pages. A link that can't be opened is an error toast. The mock applies the same
  rule and records the link in `__mock.openedUrls` (`browserFails` makes it fail).
* **Extract to variable** writes no new syntax. A File variable is a standard
  `@name = value` line at the top of the file (or a new value for the same-named File
  variable the request uses), an in-memory edit like any other, so it shows as unsaved
  and untouched requests still save byte-for-byte. An environment destination (the
  selected one, offered only when the request's folders define it, as the
  "Add X to <env>" quick fix is: `extractTargets` in `src/lib/extract.ts`; or all of the
  request's environments with the same value) goes through
  `save_environments` at once, since env files have no unsaved state outside the
  Environments modal, in the folder supplying each environment to the request (see
  [the Environments modal](#environment-folders)). The
  field puts `{{name}}` in place of its selection itself (`src/lib/codemirror/extract.ts`),
  so every field owner sees an ordinary edit; the store (`app.extractVariable`) only
  asks and writes the definition. See [controls.md](controls.md#varfield).
* **Query encoding** follows [ADR-0001](adr/0001-query-encoding.md). The params table
  holds decoded names and values. In the file, only characters that would change the
  query's structure are percent-escaped: whitespace, `&`, `#`, `=` in names, and `%`
  where it would read as such an escape or sits right before one. Only escapes of those
  characters are decoded on load, so a hand-written `%40` stays `%40` and re-saves byte
  for byte. `?flag=` and `?flag` stay distinct (`KeyValue.equals`). At send, each name
  and value has its variables resolved and is then percent-encoded, keeping
  `A-Za-z0-9 -._~!$'()*,;:@/?` (and `=` in values) and any existing `%XX` escape, so
  nothing is encoded twice and `&`, `=` or `#` from a variable can't split a param. A `+`
  written in the file is kept; one that comes from a variable is sent as `%2B`. An API
  key sent as a query param goes through the same path. `# @no-auto-encoding` sends the
  query as written, with variables resolved. Only the query is encoded this way; the
  path is left to the URL parser.
* **Timeouts** follow JetBrains. `@timeout` (and the app default, 30 s) is an idle
  timeout: the longest wait for the next data, response headers or a body chunk. There
  is no total deadline, so a download that keeps streaming finishes.
  `@connection-timeout` (app default 10 s) limits only connecting, TCP and TLS. Both
  directives take seconds by default, or an `ms`, `s` or `m` suffix (`500 ms`, `2m`);
  0 turns a timeout off. A timeout error names which timeout fired and its value. The
  idle timeout also runs while connecting, so an `@timeout` shorter than the connect
  time is reported as a read timeout.
* **Content encoding:** reqwest's decompression is off; the core decodes bodies itself
  so it can count the bytes on the wire (`transferredSize`) as well as the decoded size
  (`bodySize`). A request without `Accept-Encoding` gets `gzip, deflate, br, zstd` added
  at prepare time, so the Request tab shows it. A user-set `Accept-Encoding` is sent
  unchanged. A response in an encoding we can't decode, or whose body fails to decode,
  is shown as received, with a warning ("Couldn't decode the gzip body (…);
  showing the bytes as received"); status, headers and cookies are kept, and its body
  kind is `binary` whatever the content type says, so every view treats it as binary
  (Hex, no filter, copied as base64). While a body decodes, its raw bytes are kept too
  (up to the size limit) for that fallback.
* **Auth configurations** ([ADR-0013](adr/0013-oauth-sign-in-in-the-system-browser.md),
  [ADR-0014](adr/0014-a-send-acquires-its-own-oauth-token.md), research in
  [research/oauth-security-auth.md](research/oauth-security-auth.md), #266). A request
  written with `{{$auth.token("name")}}` is sent with a token the core acquired itself
  from the Auth configuration `name`: an entry of the selected environment's
  `Security.Auth` in the shared env file (the JetBrains convention). The code is
  `crates/httpdesk-core/src/auth.rs` and `auth/`: `config.rs` reads a configuration
  (`configurations(root, dir, environment)`, the nearest shared file that defines the
  environment for the request's folder under ADR-0004, never `$shared` or the private
  file) and resolves one entry into a `Configuration`, its `{{variables}}` filled in
  from the environment alone (Secrets included; a variable it doesn't define is the
  problem `undefinedVariables`, so a `{{clientSecret}}` nobody supplied never reaches
  an identity provider); `acquire.rs` is the token acquirer (`Acquirer::acquire`: reuse
  a valid token, else make the token request and keep the result); `tokens.rs` is the
  Session section `AcquiredTokens`, keyed by `ConfigurationKey` (the env file that
  supplied the configuration, the environment name, the configuration name) and, under
  it, by the configuration's `Fingerprint` (`config.rs`: the resolved `Grant`, with
  every URL, the client ID and secret, how they are sent, scope, PKCE and Custom Request
  Parameters, and `Use ID Token`; not `Acquire Automatically`, unknown keys or which
  values were Secrets, none of which changes the token). A token is held per
  fingerprint (up to `HELD_PER_CONFIGURATION`, oldest dropped first) and used only for a
  configuration that resolves to the same fingerprint, until `expires_in` less
  `EXPIRY_MARGIN` (30 s; for the Session with no `expires_in`). So an edit to the
  configuration or a variable it uses, in HttpDesk or in another editor, makes the next
  send acquire anew, and a token the Environments modal's *Test* got with edits not
  saved yet is used once they are saved and never if they are discarded. The last token
  request is kept per `ConfigurationKey`.
  The Resolver never acquires: `$auth.token` is a dynamic variable of the group that
  reads a value (`vars::READING`), and it reads the `AuthTokens` it was given
  (`Resolver::with_auth_tokens`: per configuration name `Held`, `NotHeld` or a
  `Problem`). `send::scope` gives it the tokens the Session holds (`auth::held_tokens`),
  so the resolved preview shows a held token between the Secret marks and one not yet
  acquired as written, and can't cause a token request. Only `send::send_attempt`
  acquires: after the pre-request script and before `exec::prepare` it lists the
  references the request makes (`exec::auth_references`, a throwaway copy of the
  Resolver run over the head and body, so a reference inside another variable's value
  counts) and calls `auth::tokens_for_send`, which acquires each one without a valid
  token and returns the `AuthTokens` to prepare with. A reference that can't be
  satisfied or a failed acquisition is `ExecError::Auth(AuthError)`, a blocked send:
  nothing goes out, so History records nothing. The token request is built as a
  `PreparedRequest` and sent through the send's `ClientPool` with its `ExecSettings`
  and the environment's `SSLConfiguration` (same TLS and proxy), with no cookie jar and
  no redirects; it never passes through `Attempt`, History or the Session's exchanges,
  so it is not an Exchange. Its latest attempt per configuration is kept in the Session
  (`TokenRequestRecord`: status, the request with `Authorization` and the client secret
  masked, the error body; never a successful response, which is the token). The
  Session's token values join the values History masks (`Attempt::acquired`) and a
  Run's export masks (`run::run`), so a token in a query param or another header is
  masked like a Secret; `Authorization` already is. `Session::clear` discards them. A
  Run acquires the same way, through the same `send`. Acquisition isn't gated by
  Trusted workspace (it runs no code), and a 401 from the API is returned as received.
  **The remaining client-credentials keys (#269).** `Client Credentials` is a
  `Placement` on both grants (`basic`, the default; `in body`; `none`, with which the
  client credentials grant sends neither the client's ID nor its secret and so needs no
  `Client Secret`; the `Client ID` and the `Token URL` are always required), and
  `Acquirer::grant_request` builds the token request of either grant from the grant's
  own form fields: it places the client, keeping the public-client rule (no secret: the
  ID in the body, no `Authorization`), then appends the `Custom Request Parameters`
  whose `Use` includes the token request. `"Acquire Automatically": false` is read into
  `Configuration::acquire_automatically`, and `tokens_for_send` then never calls the
  acquirer: with no valid token the send is blocked as `automaticAcquisitionOff`, and
  only the explicit Acquire actions (`Acquire::Force` or `OrRefresh` on the acquirer)
  get one. The send error's fix-it button is one of them: *Acquire token*
  (`authErrorFix` → `app.acquireTokenFor`) runs `acquire_auth_token` for the tab's
  request, shown as a send under way (a sign-in's host, Cancel), after which the user
  sends again. The key is a boolean: anything else there (the text `"false"`, a number)
  is an `unsupportedValue` that blocks the send, never read as either. `configurations()` also learns the names of the folder's Secrets for the
  environment, and `resolve` keeps in `Configuration::secret_values` those whose value
  appears in a value the entry resolved; the acquirer masks them, with the request's
  own credentials, in the `TokenRequestRecord` and in the `tokenRequest` and `provider`
  errors (URL, network message and the identity provider's body). They are part of the
  configuration's equality, like every resolved value. `AcquiredTokens::hold` adds
  `expires_in` with checked arithmetic: one too large to count means no expiry.
  Found when #269 met #272: the two options are read as the Environments modal's form
  shows them (a switch reads only a boolean, `toggleOf`, and the form flags text in
  the place of `Acquire Automatically`; `Client Credentials` is trimmed), and
  `tests/fixtures/auth-form-cases.json` holds
  entries the form's writers must produce (`src/lib/authConfiguration.test.ts`) and
  the token request a send must make from each (`tests/oauth_client_credentials.rs`).
  A Secret's value is masked trimmed (a `Token URL` or `Scope` that is the Secret is
  sent trimmed), also as JSON spells it (`\"`, `\\`, `\/`) for an identity provider's
  answer, and a network error's URL, which the client normalised, is replaced by the
  masked one. Not covered: a value the provider repeats as `\uXXXX` escapes.
  `SendContext.auth` (`AuthHost`)
  carries what acquisition needs from whoever sends: the function that opens a URL in
  the browser, for the sign-in of ADR-0013. `env::load_for` also gives each
  `Environment` its `auth_configurations` as written, for the UI, and the set is what
  a save writes (#272): `env::save_folder` makes each named environment's
  `Security.Auth` in the public file hold the set's entries (`write_auth_configurations`),
  so one the set no longer carries is deleted and a renamed or duplicated environment
  takes its configurations along. An entry is carried whole, so keys HttpDesk doesn't
  act on survive; the other keys of `Security`, entries of `Auth` that aren't objects,
  `$shared`'s and the private file's `Security` are kept as the file has them; entries
  edited in place keep their position, and an `Auth` left empty is removed (with a
  `Security` that held nothing else). The Environments modal edits them in its List
  view, per environment, beside the variables (`AuthConfigurations.svelte`: the list, a
  `role="listbox"` of `.list-row` options under `use:rovingList` with `followFocus`, each
  the name, the grant and a mark (`configurationKind`: the grant's label, whether it is
  read-only and why requests can't use it; `configurationErrors`); a header naming the
  shared env file and the reference, with `AuthConfigurationStatus` `compact` for the
  token; create through `NewAuthConfiguration.svelte` (name and grant), rename, delete
  and "Copy to another environment"; `AuthConfigurationForm.svelte`: the fields, in
  `SECTIONS`, each with its `help` behind an ⓘ and a `hint` in its slot). They are part of the modal's edited set,
  so its Save, dirty state and discard prompt cover them (`clean` includes them). The
  form is data-driven from `src/lib/authConfiguration.ts`: `GRANTS` lists each grant
  with its `Field`s (text, secret, choice, toggle, parameters), each kind with a reader
  and a writer over the raw entry, so another grant is another list of fields. A
  default (`Client Credentials: basic`, `Acquire Automatically: true`) isn't written
  into an entry that lacks the key. `Custom Request Parameters` is edited as rows only
  when rows would write the file's value back exactly; otherwise it is left alone. The
  Client Secret field never writes to the shared file (`writeSecret`): what is typed
  becomes a Secret of the environment (the variable the entry already refers to, else
  `clientSecret`, else `<name>ClientSecret`) and the entry holds the `{{reference}}`; a
  literal there (`secretState`) gets a warning and "Move to private file", which does
  the same with the literal. A copy takes the references, not the values: it uses the
  target environment's variables. `GRANTS` has both grants (#275), built from the
  same field objects where they share a key, so the grant picker (`switchGrant`) keeps
  those values; the keys only the grant left behind has fields for are taken out of the
  entry, so a save doesn't write them under a grant that never reads them, and are held
  beside it (a `WeakMap` by entry) for a switch back while the modal is open. A
  hand-written entry that was never switched keeps every key. The authorization-code
  Client Secret is `optional`: emptying it removes the key, and the Secret too if
  `writeSecret` made it in this modal and no other configuration uses it. `fieldProblem`
  is what the form flags under a field before any send, in the help line's place so
  nothing moves: a `required` key left empty, and a `loopback` field (`Redirect URL`)
  whose value, with the environment's variables filled in, `redirectProblem` refuses by
  the core's rule (`redirect` in `auth/config.rs`: `http`, `localhost` or `127.0.0.1`,
  no user information, the port written and not 0; both sides have a test over the same
  list of URLs). Both grants flag the keys the core refuses to do without: `Token URL`
  and `Client ID` always, `Auth URL` and `Redirect URL` for authorization code, and
  for client credentials the `Client Secret` (`SecretField.requiredUnless`) unless
  `"Client Credentials"` is `"none"`, an emptied Secret behind the reference
  included. An error is shown at once on a configuration the window didn't create; on
  one it created (`fresh`), once its field is left or Save is tried. Save is refused
  (`saveProblems`, only the configurations new or changed against the saved set, so a
  hand-written one left alone never blocks it) with "N problems in …"
  (`saveProblemsText`) in the footer, focusing the first field
  (`AuthConfigurations.showField`). The Environments modal's *Test*
  (`AuthConfigurationTest.svelte`) is refused the same way, without saving.
  A `Type` or `Grant Type`
  HttpDesk doesn't support, and a `"Type": "Mock"` (which requests do use, #268:
  `usableAsWritten`), is shown read-only with
  `unsupportedReason` and its keys as written (`readOnlyRows`, a literal credential
  masked), and is kept as written. The Matrix view shows variables only. In the page, `src/lib/authReference.ts`
  recognises the reference, and a send of a request that uses one bumps
  `app.sessionVersion`, whether it succeeded or failed (a refused token request is the
  Session's latest; a token may have been acquired before the API couldn't be
  reached), and whether the request writes the reference or a variable it can use
  holds it, its environment's included (`requestAuthReferences`); the mock's stand-in
  is `src/dev/mockAuth.ts`.
  **Shapes (the review of #266).** An `AuthError` is the configuration's name and an
  `AuthProblem` (what is wrong, with the message, `reason` and `details` by variant).
  Both grants' token requests are made from a `TokenEndpoint` (`Grant::ClientCredentials`
  holds one, `AuthorizationCode` one beside its sign-in keys). `AuthTokens` keeps what
  each configuration's references read as one value. `auth::actions` and the shell's
  commands name a configuration with a `ConfigurationRef`. The reference syntax
  (`AuthMember::reference`), the characters a name can't contain
  (`NOT_IN_A_CONFIGURATION_NAME`) and the expiry margin each have one spelling in the
  core and one in the page, kept equal by a vitest that reads the Rust source.
  **Problems (#268).** What is wrong with a configuration is found when it is used
  (`AuthConfigurations::resolve`), never when the file is read, and each problem is an
  `AuthError` that blocks the send with nothing sent to anyone: a missing `Type`,
  `Grant Type` or key the grant needs (`missingKey`, naming it), a `Type` that is
  neither `OAuth2` nor `Mock` (`unsupportedType`), a grant other than the two
  (`unsupportedGrant`: `Implicit`, `Password`, `Device Authorization`). `Type`, `Grant
  Type`, `Client Credentials`, `Use` and the PKCE method are matched without regard to
  case. A dynamic variable that reads from this computer (`$processEnv`, `$env.`,
  `$dotenv`, and `$auth.…`) is not resolved inside a configuration, directly or
  through an environment variable (`Resolver::without_reading`, checked per key in
  `Entry::resolve`): the shared file of a cloned repository could otherwise send such
  a value to a `Token URL` of its choosing, so it is `readsOutside`, naming the key
  and the variable, and it is reported before any other problem of the configuration.
  Environment variables, Secrets and generating dynamic variables resolve. A `Redirect
  URL`'s port is the one written in its authority (`written_port`), not one mentioned
  in its path or query. Keys HttpDesk doesn't act on (`SUPPORTED_KEYS` lists those it
  does, whatever the grant) are no problem: `Configuration::unsupported_keys` names
  them, `held_tokens` gives the Resolver a notice for the configuration
  (`AuthTokens::notice`), and a request whose reference meets it gets the notice among
  its warnings (`Resolver::auth_notices`, added by `exec::warnings`), on the response
  and in the preview alike; a request that doesn't use the configuration is told
  nothing. They stay in the file on save (#272). **`"Type": "Mock"`** is
  `Grant::Mock`: the acquirer makes no request and holds the configuration's `Token`
  and `ID Token` as its Acquired token (`AcquiredTokens::hold_mock`), so they are
  masked and cleared like one, and an edited `Token` replaces the held one on the next
  send. `$auth.idToken("name")` is the second `AuthMember`: `AuthTokens` keeps what it
  reads beside what `$auth.token` reads, `"Use ID Token": true` makes `$auth.token`
  read the ID token, and a configuration with none is `noIdToken`. An `OAuth2`
  configuration's ID token is the `id_token` of its token response (#274, below). Loading the environments (`env::load_for`) notes each
  `Security.Auth` in `$shared` or in a private file (`EnvironmentSet::auth_notices`,
  ignored on save), which the Environments modal shows as banners. **In the page**, a
  reference to a configuration the selected environment lacks (or any reference with no
  environment) is the check `authConfiguration` (`missingAuthConfigurations` in
  `src/lib/checks.ts`, from `VarProvider.auth`: the names in scope), not an Undefined
  variable: the check strip lists it with "Open Environments" (`app.openAuthConfigurations`,
  the modal on that environment's Auth configurations in the folder that supplies it;
  there is no opening it on one configuration) or "Choose environment", the source and
  the Problems panel underline it as an error, and the send error `noConfiguration`
  has the same button. A reference's hover card says what it reads (`authTokenCard`):
  the status from `auth_token_status`, a held token as a mask, never the token.
  Nothing that looks (preview, hover card, checks, token status) acquires: only a send
  and the Acquire actions call the acquirer. There is no copy-as-cURL in HttpDesk.
  **The authorization code grant (#273, ADR-0013)** is `auth/sign_in.rs`, which the
  acquirer calls for a `Grant::AuthorizationCode`. `config.rs` reads its keys: `Auth
  URL`, `Token URL`, `Client ID`, `Redirect URL` (required; `redirect()` accepts only
  `http://localhost:port/…` and `http://127.0.0.1:port/…` with the port written, and
  anything else is `redirectNotLoopback`, whose message says why Rider takes it),
  an optional `Client Secret`, `PKCE` (absent or `true`: S256 with a generated
  verifier, a departure from JetBrains where it is opt-in; `false`: none; the object
  form's `Code Challenge Method` is `SHA-256`, `S256` or `plain` in any case and its
  `Code Verifier` optional; another method is `unsupportedValue`) and `Custom Request
  Parameters` (string, array or `{Value, Use}`, each with a `Use`). A sign-in binds
  `127.0.0.1` on the redirect's port (and `::1` too for `localhost`, where it can)
  *before* the browser opens, so a port it can't have is `portUnavailable` with no tab
  opened and no other port tried; generates `state` and the verifier (32 random bytes
  each, base64url); opens the authorization URL through `AuthHost.open_url`; and
  waits up to `AuthHost.sign_in_timeout` (five minutes) for the callback. The listener
  is a few lines of HTTP over `tokio::net`: a GET on the redirect's path carrying the
  `state` is the one callback (its `code`, or the provider's `error` as
  `signInRefused`); any other request gets a 404 or 400 page and is otherwise ignored,
  so a stray or forged request can neither complete nor abort the sign-in. The tab is
  answered with a short page whose text is HTML-escaped and which may load or run
  nothing (CSP `default-src 'none'`). The listener lives only inside the sign-in's
  future, so it closes on the callback, on the timeout and when the send is cancelled
  (the shell aborts the task, which drops the future). Sends that need the same
  configuration share one sign-in: the future (sign-in, code exchange and holding the
  token) is a `futures::Shared` that each waiting send holds, and the Session keeps
  only a weak handle to it (`Acquisitions`, inside `AcquiredTokens`), so it goes on while
  any send waits and ends with the last. `Acquirer::exchange_code` makes the token
  request (HTTP Basic with a secret; `client_id` in the body and no `Authorization`
  without one), with the code, the verifier and the secret masked in the kept record.
  A send that may not open a browser (`open_url: None`, which is what `run_requests`
  passes) gets `signInNeeded` instead, a blocked send; a Run uses a token already held
  because validity is checked first. In the shell, `signing_in(app, run_id)` builds a
  tab send's `AuthHost`: the browser is `state.browser` (the same opener as Terminal
  links, http and https only) and `on_sign_in` emits `sign-in-waiting { runId, host }`
  (`host: null` when the wait ends), which the page keeps as `run.signInHost` and the
  response pane shows as "Waiting for sign-in at `host`" beside Cancel. **Refresh
  tokens and ID tokens (#274).** `Granted::read` takes `id_token` and `refresh_token`
  from a token response beside `access_token`, and `AcquiredTokens::hold` keeps them
  in the same `HeldToken`, so they are cleared with it and `AcquiredTokens::values`
  hands all three to History's and a Run export's masking. `Acquirer::acquire`
  returns `Acquired { access_token, id_token }`, which `auth::read` turns into what
  `$auth.token` and `$auth.idToken` read (`"Use ID Token": true` makes the former the
  ID token; none given is `noIdToken`, also for an `OAuth2` configuration whose
  provider sent none, and the send is blocked after the token was acquired). When no
  valid token is held for an authorization-code configuration, `sign_in::acquire`
  first tries the held refresh token (`AcquiredTokens::refresh_token`: only one
  acquired with the configuration as it now resolves, so a changed `Token URL` is
  never sent it) through `Acquirer::refresh`: `grant_type=refresh_token` with no
  `scope`, built by the same `grant_request` as the code exchange, so the client is
  placed the same way (a public client: `client_id` in the body, no `Authorization`)
  and the `Custom Request Parameters` whose `Use` reaches the token request go with
  it. `hold_refreshed` keeps the held refresh token and ID token unless the answer
  replaces them (rotation; RFC 6749 §6). A refresh that gets no token, for whatever
  reason, forgets that refresh token and falls through to the sign-in. Refreshes are
  shared like sign-ins (`Acquisitions.refreshes`, a second weak `Shared` map), so sends
  that find the token expired together spend the refresh token once. A Run refreshes
  too (no browser is involved) and gets `signInNeeded` only when the refresh fails.
  `Acquire::Force` skips both the validity check and the refresh. A client-credentials
  configuration keeps no refresh token: it re-acquires. "Acquire Automatically": false
  stops a send from refreshing as well as from acquiring. **Clear session during an
  acquisition:** `AcquiredTokens` counts its clearings; an acquisition takes
  `AcquiredTokens::now()` (`Since`) when it begins, and `hold` and `record_request`
  keep nothing if the Session was cleared since, so a sign-in finished afterwards
  can't put a token back (its code isn't even exchanged). The waiting send fails with
  `sessionCleared` rather than go out with a token History wouldn't mask.
  **The Auth editor** (#270, #301, #302) shows a Bearer token that is exactly one
  reference, `$auth.token` or `$auth.idToken` (`wholeAuthReference`), as the type
  OAuth 2.0 (`authType`), its Send choice (Access token / ID token) the reference's
  member, which choosing the other rewrites (`authReferenceText(name, member)`): no auth kind is added to
  the model or the file, and the type follows the text, however it was written. Two
  moments the text can't yet say are held in the editor, for the auth they were chosen
  on: OAuth 2.0 chosen with none or several configurations (nothing is written until
  one is picked; with exactly one, its reference is written at once; a Send choice
  made meanwhile is what the pick writes), and Bearer Token
  chosen on a reference (kept as the token's text, Bearer until it is edited). The
  OAuth 2.0 pane names the configuration in a Select of those in scope
  (`authConfigurationNames`: the selected environment's, as the request's folder gets
  it), beside a note that the reference works in Rider and not in VS Code (ADR-0007)
  and a link to the Environments modal, or with none, a *Create Auth configuration…*
  link to them; under it
  `AuthConfigurationStatus.svelte` shows the Acquired token's status, the token action
  (*Get token*: `Force`, a new token replacing the one held), a provider's refusal read out by its OAuth `error`
  (`tokenFailureText`, `providerError`) and, on demand, the last token request
  (`TokenRequestView.svelte`). The Environments modal's configuration header has
  `AuthConfigurationTest.svelte` instead: *Test* calls `test_auth_configuration` with
  the modal's edited `EnvironmentSet` and the env file itself as `filePath` (the core
  takes its folder); the core's `auth::actions::test` resolves the configuration from
  that set, its variables over those the folder's requests get from the saved files
  (`AuthConfigurations::of_set`), and acquires with `Acquire::Force` into the Session,
  answering a `TokenTest` (the token's expiry and whether an ID token came, or the
  classified error, and the token request); only a cancel rejects. Its status line
  reads `auth_token_status` twice, as saved and with `set` (`token_status_in_set`), to
  say "Works with these edits · save to use it". The pane's commands, in
  `src-tauri/src/auth.rs` back it, each naming the configuration as the tab does (the
  request's file, the selected environment, the name) and each a call into
  `auth::actions` in the core, which finds the configuration exactly as a send would:
  `acquire_auth_token` (`force` false: `Acquire::OrRefresh`, a valid token is left
  alone; true: `Acquire::Force`; a failure is the classified `ExecError` a send would
  give, `cancel_request` stops it, and like a tab's send it gets `signing_in`'s
  `AuthHost`, so an action may sign the user in and the editor shows the host it waits
  on), `auth_token_status` (`TokenStatus`: held only
  if the next send would use it, so not once the configuration's resolved values
  differ; `refreshable` when it has expired with its refresh token still held, and
  `acquiredBySend`, the configuration's `Acquire Automatically`, so the status and the
  hover card never promise an acquisition a send won't make) and `last_token_request`
  (the Session's `TokenRequestRecord`). The page's
  state is `src/lib/authTokens.svelte.ts` (`tokenView`: read again when
  `app.sessionVersion` or the environments change, and just after a held token stops
  being used; an action bumps `app.sessionVersion`. When the view goes or turns to
  another configuration, an action waiting on a sign-in is cancelled, so no sign-in
  waits where nothing can cancel it; one that asks only the identity provider is left
  to finish, and cancelled should it come to need a sign-in after all), its wording
  `src/lib/authStatus.ts`. Autocomplete offers the names in scope after
  `$auth.token(` through the provider's `pathCompletions` (`authNameCompletion`; a
  `PathCompletion.closing` of `")` is written once, whatever is already after the caret).
* **Send errors are classified.** `send_request` rejects with `{ kind, message,
  details }` (the core's `ExecError`; `kind` is `exec::ErrorKind`, and `SendError` in
  `src/lib/types.ts` is a union on it), unlike other commands, whose errors are strings.
  Kinds: `dns` (host), `refused` and `reset` (host, port), `tls` (reason: `selfSigned`,
  `expired`, `wrongHost`, `unknownIssuer`, `other`), `timeoutIdle` and `timeoutConnect`
  (timeoutMs), `invalidUrl` (url, reason), `unresolvedVariable` (names), `circularVariable` (chains, each
  a list of names), `unsentRequest` (names: the named requests Request variables read
  that haven't been sent in this Session), `unmatchedPath` (paths: each reference,
  request, received time and reason), `auth` (name and reason, plus what the reason
  adds: every Auth configuration problem is this one kind, and `details.reason` is
  `AuthError::reason`, explained by `src/lib/authErrors.ts`), `file` (path,
  reason), and `other` (no details). The core owns `message` (the error chain for
  transport errors); the response viewer picks the heading and hint by kind
  (`src/lib/sendError.ts`) and always offers Retry. Before Retry, some kinds offer
  the fix (`sendErrorFix`): `tls` opens Settings on TLS (never a switch that
  turns verification off; any Settings category can be opened the same way:
  `app.openSettings(category)`, with `SettingsCategory` naming the six categories of the
  Settings modal's rail, sets `app.settingsCategory`, which selects that category's tab and page;
  without one Settings opens on the category last shown during this run, General at
  first; that memory lives only in the store, never in app settings), the timeouts open the request's Settings, and
  `unresolvedVariable` opens the environment picker (as ⌘⌥E / Ctrl+Alt+E does), and
  `unsentRequest` offers "Send `x` first" for the first request named. The request's Settings and the environment picker are asked
  for through one-shot store fields (`requestSettingsFor`, `envPickerWanted`) that the
  component acting on them clears. DNS errors are recognised by the
  text of hyper-util's and reqwest's private resolver errors. The platform certificate
  verifiers don't agree on reasons (macOS reports a self-signed or expired certificate
  as an opaque code), so after a certificate rejection the core fetches the certificate
  once more with a handshake that records it and aborts, and checks it itself
  (`tls_probe.rs`). That probe connects directly, so it's skipped when reqwest would
  use a proxy for the URL (the same hyper-util matcher over HTTP_PROXY, HTTPS_PROXY,
  ALL_PROXY and NO_PROXY), and the reason stays the verifier's.
* **The .http source view** (the .http button beside Resolved, and Request → Show .http
  Source) shows the request's `.http` text in place of its sections, for every request,
  remembered as `showSource` in app settings. Jumping to a field (a Find usages result,
  a hover card's Edit) switches it, and the switch is kept: on for a request's own
  `@name` line, which only the source shows; off for any other field, which only the
  sections show. Opening the request's Settings (a File variable's Edit or Add, a
  timeout error's Open request Settings) switches it off the same way. The text is highlighted as `.http` (`src/lib/codemirror/http.ts`): a
  line parser that reads blocks, request lines, headers, bodies and handlers by the same
  rules as the core's parser (§2), so a body line the body editor warns about is shown as
  the separator or handler it will be read as. Bodies are highlighted by Content-Type
  (JSON, XML, HTML, GraphQL) and scripts as JavaScript, nested with Lezer's `parseMixed`;
  `{{variables}}` are coloured by state as in every other editor. Each `###` block folds.
  ⌥⌘U / Ctrl+Alt+U (a browser's View Source key) switches between it and the sections.
  **The source is editable** (#163), and the request stays authoritative: the text shown
  is the core's `request_source` (the text before the request and its block, as written
  where the request still matches it). What the user types is kept per request
  (`Doc.sources`) by the store's `TextViews` sub-store (`src/lib/textViews.svelte.ts`,
  `app.texts`, host-backed like the Layout and History stores), which holds one
  implementation for a Source view and the file view (`TextView`: `{ kind: "request", key }`
  or `{ kind: "file" }`; `edit`, `typed`, `isInvalid`, `textFor`, `follow`, `unparsed`,
  `lock`, `blocked`), and read by the core's `parse_request` after a pause
  (`TEXT_READ_DELAY_MS`, 150 ms), or at once on Save and Send. Text that
  parses replaces the request, so the sections follow; text that doesn't (no request
  line, or an error problem, `text-after-request` among them: a second `###` block)
  leaves the request at its last valid state and reads dirty. The body files the text
  reads are found while it doesn't parse too, so a missing `< file` is still flagged.
  **Saving** in that state (Save, Save all, saving on close or quit) asks first, for each
  such text (`app.settleUnparsed` / `askWhatToKeep`, #164): *Save as written* saves the
  request the parser recovered from the text, which the serializer writes as that text
  byte for byte (lines that don't parse stay in it verbatim, and text after a second `###`
  goes into the file right after the request, as the requests and text it reads as, with
  new keys); *Revert to last valid* drops
  the text and saves the last valid request; Cancel saves nothing. Every answer is given
  before any is applied, so Cancel leaves everything as it was. Text with no request line
  saves as written too, as text of the file rather than a request (before the next
  request, or at the file's end; the dialog says so, and the request's tabs close); only
  text the core couldn't be asked about (a failed read: it counts as not parsing, so it's
  never saved over unseen) can only be reverted. The dialog names the first error by line.
  Revert goes into the editor as a change Undo takes back (`Editor.replace`), and the
  dialog says the typed text is discarded. Send from the tab refuses, with a toast, while
  its own source doesn't parse, rather than send the last valid request unseen. The
  source's note says where the text stops parsing ("Line 3: …", with Go to line) in the
  one line it always takes, and while the source shows, the check strip sits under it
  (above the sections otherwise), so an entry that comes and goes with the typing never
  moves the text.
  A change that came from the source doesn't render it again
  (the typed text is what's shown), so the cursor never jumps; any other change renders
  it again, putting in only the span that changed, and starts a new undo history (source
  edits use CodeMirror's own; there's no request-level undo). The source editor stays
  mounted, hidden, once shown, so its cursor outlasts a switch to the sections.
* **The file view** (#166, GLOSSARY **File view**; the File button beside .http, Request →
  View File as Text, and the explorer's View file as text on a file) is a tab of its own
  (a `FileTab`, `kind: "file"`, with no request or request view of its own; one per file, `components/FileView.svelte`) showing the whole
  file as one text, highlighted as `.http`; each request and each body of more than one
  line folds. It works as the Source view does, a file at a time: the text shown is the
  core's `file_text` (the serializer, so untouched requests as written; with `\n` line
  breaks and no BOM, which the file keeps), what's typed is kept in `Doc.fileText`
  (`app.texts` with the file view, `{ kind: "file" }`) and read by
  `parse_file_text` after the same pause, or at once on Save and Send. Text that parses
  replaces the document's file: each request keeps its key (and its object, if unchanged)
  where the edit left it (`carryKeys`: the requests before and after the edited part
  as they were, those between found as a reload finds them), so the file's request tabs
  follow and stay in sync both ways; a request gone from the text closes its tabs, and
  is remembered until the file is saved or reloaded (`TextViews.typedOut`): typed back in
  (an Undo, a block cut and pasted elsewhere) it's the same request, with its key, so it
  reads as edited or not as it did, and its tab comes back where it sat
  (`requestsBack`), not made active. Text
  that doesn't parse leaves the file at its last valid state and reads dirty. An error
  the document already holds as that text writes it (a file that came with a line the
  core can't read, or was saved as written) isn't text that doesn't parse: while every
  error is in a request still as it was read (`errorsAreTheFiles`), the text stands for
  the file as any other does, so one broken request doesn't lock the file's other tabs or
  make each Save ask again. The text after the last request (`trailing`) counts toward
  the document being dirty (`Doc.savedRest`). Text typed a moment before a tab closes or
  the app quits is read first (`readNow`), so it's asked about.
  **While a view holds text that doesn't parse, nothing else may change what that text
  stands for** (#174): the file view's text stands for the whole file, a Source view's for
  its request. Changed otherwise, the text would stop standing for it and be dropped
  unseen, so instead: the views that could change it are read-only (`app.texts.lock(tab)`,
  which also says why for the view's banner): the file view's text locks every request tab
  of the file; a request's source text locks the file view and its own tab's sections, URL
  bar and check strip (its source stays editable: `ReadOnlyRegion.svelte` gives the source
  editor a region of its own); other request tabs stay editable, since an edit to another
  request leaves that text standing. And every action from outside the views that would
  change it is refused, changing nothing, with a toast saying why (`app.texts.blocked`,
  the store's `refused`): explorer New request, Duplicate (while the file view's text
  doesn't parse), Rename and Delete request, reordering requests (also while the source of
  a request that would take over text doesn't parse), Restore request from History, Rename
  variable (checked for every file it would rewrite before anything is written), the
  check strip's Add File variable fix and Extract to variable. Deleting, moving or
  reloading the file itself, and closing a view with Don't save, are the user discarding
  the text and go ahead. A request tab with edits closes without asking while the file
  view's text doesn't parse (its edits stay in the document, which the file view still
  shows; Don't save would revert the request and drop that text). Nothing is refused from opening. A locked view is a read-only region
  (`src/lib/codemirror/readOnly.ts`, a Svelte context): its CodeMirror fields and editors
  take `EditorState.readOnly` (keeping their undo history), and its other controls sit in
  a `<fieldset disabled>`; Send still sends the request as it last read. Saving the file
  view in that state asks Save as written / Revert to last valid as a request does
  (`app.texts.unparsed` gives it after the file's requests, so where both hold text the file
  view's answer is applied last and is what's saved). A file
  view is part of the Layout (`{ kind: "file", path }`). `app.openFileView(path, { line })`
  opens it scrolled to a line with the caret on it (at `column`, so typing on doesn't
  replace the line), `{ key }` to a request. The file view's Request button
  opens the request under its cursor in that request's tab, and a request tab's File
  button opens the file view at its request.
  **A text view comes back as it was left.** App.svelte keys the active view by tab, so a
  view is taken down when another tab shows. The file view's and the Source view's editors
  are given a `memory` key (`lib/editorMemory.ts`, per tab, forgotten when the tab closes):
  on the way out Editor.svelte keeps the state as JSON (CodeMirror's `toJSON`, with the
  undo history and folds) and the scroll position (`scrollSnapshot`), and mounted again it
  starts from them, the history only while the text is still what it held. ⌘Enter in the
  file view goes to the request's tab; coming back, the cursor, folds and scroll are where
  they were. The file's rendered text is kept while the file is unchanged
  (`TextViews.rendered`), so showing the view again asks the core nothing.
  **Problems by keyboard.** F8 / Shift+F8 in a text view move the caret to the next or
  previous underline and show its message (`nextUnderline`); the file view's outline is
  one stop in the tab order, moved through with the arrow keys, and keeps the current
  request's entry in sight.
  **Line endings in the views.** A file with mixed line endings is kept as written
  (`mixed_endings`, §2), so its views' text has each line's own `\r\n` or `\n`. CodeMirror
  reads every break as one and gives `\n` back, so the editor keeps where breaks have the
  other ending (`lib/codemirror/lineEndings.ts`: a sorted list of offsets mapped through
  each edit; a deleted break loses its mark) and writes them back in the text it gives
  (Editor.svelte's `lineBreak`, which the views take from `app.texts.lineBreak(path)`): a
  line edited keeps its ending, a break typed anew gets the file's (most lines'), and
  untouched lines save back byte for byte. A text read from a view with `\r` in it is read
  whole by the core (`FileReader`), and its endings become the file's. A lone `\r` break
  (old Mac files) comes back as the file's ending. Any other file's views have `\n` only.
  An outline beside the text lists its requests (#167): `src/lib/codemirror/outline.ts`
  reads them from the `.http` tree (`requestBlocks`: each `###` block with a request line,
  in the file's order, named as `displayName` names a request) and finds the one at a
  position (`requestAt`). The view reports the request under its cursor by its place
  (`app.setFileCursor`); while the view is active that request is the explorer's
  selection, and Send (⌘Enter, the Request menu) sends it through `app.send` from its
  own tab, opened and made active, so the prompts, production confirmation, trust and
  response are a send from that tab's. While the text doesn't parse, nothing is
  selected or sent. Clicking a request in the explorer while its file's view is active
  scrolls the view to it instead of opening its tab.
  It stays fast on a file of a thousand requests (#168): the core reads each `###` block
  on its own, so `lib/fileReader.ts` sends it only the blocks an edit touched and puts
  the rest together from its last reading, to what `parse_file_text` and
  `portability_text` give for the whole text (tested against them; text with a `\r` or a
  BOM is read whole). A read puts in only the requests that changed, telling one from the
  same block's text without comparing their JSON when the document's request is still as
  it was read (`readAs`, or its `saved` JSON). The outline, and so the explorer's
  selection, follow the text once the editor has been still for a moment
  (`VIEW_REFRESH_DELAY_MS`): typing that makes a request appear and go (`@` at the top
  reads as a request line until ` = ` follows) doesn't redraw them per keystroke; Send
  and the Request button read the editor as it is now. Each request's Undefined
  variables and shared names are kept between readings by its block's text
  (`ReferenceChecks`). The store keeps
  each request's snapshot, a document's dirty state, its requests by key and its file's
  stamp (`FileStamp`, what typed text goes with) as Svelte deriveds (`kept`), so neither
  typing nor a dirty check walks the whole file. The `.http` language reuses the last
  tree's untouched Blocks, nested bodies included, and the outline reads that tree
  (`requestBlocks` reads a kept Block's request once, so its entry and its row stay).
  `e2e/perf/large-file.spec.ts` checks every
  keystroke's work fits in a frame (16 ms), and nothing blocks the thread for 50 ms,
  with one kind of task allowed more. Typed text is read into the file once typing pauses, and
  a request that appears or goes above others (`@page` at the top, until ` = ` follows)
  moves each later one a place along in the document's list: one splice, a write per
  request, with nothing to give a turn of its own to. The dev build the perf tests run
  against also renames each moved request's signals, about half of that step, so with
  1,000 requests after it the task takes 40–60 ms on CI's runners. It runs inside the
  `textViews: move the requests after an edit` performance measure, and the perf test
  that types in the File variables allows a long task holding it up to 100 ms (the
  request appearing, and going), and no other (#262).
* **The resolved preview** (the Resolved button in the request's title row, beside .http, remembered as
  `showResolved` in app settings) shows the request as it will be sent: method, URL,
  every header (the auth header, the Content-Type the body implies, the defaults) and
  the auth fields, with the active environment and File variables applied. The webview
  asks `preview_request` 150 ms after the last edit, with the same arguments as
  `send_request` (`requestArgs` in the store); the shell builds the resolver through the
  same helper as send (`send::scope`) on the blocking pool, and the core's
  `exec::preview` runs `prepare`'s method/URL/header steps. Two deliberate
  differences: dynamic variables that generate a new value on every send (`$uuid`,
  `$timestamp`, `$random…`, `$datetime`, …) aren't generated but shown as written
  (`Resolver::previewing` puts private-use placeholder markers in their place, which
  survive query encoding and are swapped back at the end; Basic credentials holding one
  are shown as `Basic base64(user:{{$uuid}})`), and the body isn't shown and no `< file`
  is read (only resolved for its undefined-variable warnings); the Content-Type comes
  from the body mode (`implied_content_type`). A request that couldn't be sent (an
  undefined or circular host, a relative URL without Host) is still shown, with the classified
  error a send would give. `$processEnv`, `$dotenv` and `$env.X` read existing values,
  so they are resolved. Secrets are masked as in hover cards: `send::scope` tells
  the resolver which names are Secrets (`env::secret_names`, less any a File variable
  replaces; `Resolver::with_secrets`), and in the preview every reference whose value a
  Secret went into, directly or through other variables (`Authorization: {{auth}}` with
  `auth = Bearer {{token}}`), resolves to its value between two private-use marks
  (`vars::SECRET_MARKS`; query-encoded marks are turned back, Basic credentials holding
  one are shown unencoded like a placeholder, and the scheme and URL checks read the
  value). The preview shows each marked value as `••••••••` with one Reveal Secrets /
  Hide Secrets button for the whole preview; an error message never reveals it (the
  URL in it is masked). A masked Prompt variable stays `••••••••` with no reveal.
  The header-origin notes beside each header (from Authorization, from Body, default)
  and the "Can't be sent: …" line for a request that would fail before the network are
  part of the preview too.
* **The Request tab shows the final hop.** After redirects, the core rebuilds the request
  that reached the final server with reqwest's rules: 301/302 turn a POST into a GET
  and 303 anything but HEAD, dropping the body and its Content-* headers; a hop to
  another origin leaves out Authorization, Cookie, Proxy-Authorization and
  WWW-Authenticate; and a Referer names the previous URL (not from https to http). It's
  labelled a reconstruction: headers reqwest adds itself aren't listed. Its body is the
  **body echo** (see "Terminals driving the app"): text as sent, a file that isn't text as
  one line naming it and its size.
* **A response's kind is the core's call.** `HttpResponse.bodyKind` (`json`, `html`,
  `xml`, `image`, `pdf`, `media`, `text`, `binary`) comes from
  `body_format::response_kind`: the content type when it names one, else the body's
  first character. It also says whether the body is text: `image`, `pdf`, `media` and
  `binary` are binary, and a body kept as received or with no text for its type is
  `binary` (`exec::body_kind`). The viewer's views, highlighting, Save extension, Hex
  and filter availability follow it; the shell decodes text only for text kinds
  (`exec::body_text`), and its Pretty text uses the same rule.
* **One send flow.** Every send goes through `httpdesk_core::send::send`, whether the
  user sent the request (`send_request`) or a Run did (`run_requests`): resolve (the
  same `send::scope` the preview uses, blocking on unsent or unmatched Request
  variables), run the pre-request script, prepare, execute with the Session's cookie
  jar, run the response handler (scripts only with `Scripts::Run`; `Skip` adds the
  "Sent without scripts" warning, `Untrusted` refuses a request with a script), and
  record a named request's exchange. Its input is an `Outgoing`
  (the webview's `RequestArgs` without the environment) and a `SendContext` (root,
  environment, exec settings, scripts, the Session's `Arc`, the client pool); the core
  has no Tauri dependency, so a CLI runner can call it. The shell keeps only the body
  store, cancellation and events.
* **Runs** (GLOSSARY "Run", #143). Run file (the tree's file menu, Request → Run File)
  sends every request of a file in order with the selected environment, carrying the
  Session from each to the next (`httpdesk_core::run::run`, through the one send flow).
  Each request a Run sends becomes its **latest send** in the Session
  (`SessionStore.startSend` from `RunnerStore.onProgress`), so `httpdesk response`
  reports what the Run got (`RunnerStore.heldResponse`) until the next Run replaces it.
  The webview builds the run's request list, so the shell sends exactly what the user
  confirmed: each request from its open tab's edits when it's open (marked "unsaved" in
  the panel when it has unsaved edits), otherwise its file's saved snapshot (the file
  on disk); a request never saved and not open isn't sent. Before anything is sent the
  webview asks, once each: every Prompt variable no request of the run has an answer
  for (one form, a name asked once, the answer remembered under each request's key in
  the Session); with a Production environment, one confirmation listing each request
  that isn't GET, HEAD or OPTIONS; and, in a workspace that isn't trusted, the trust
  question (Run without scripts runs with `skipScripts`). `run_requests(runId,
  selection {requests, environment}, options {skipScripts, delayMs, stopOnFailure})`
  waits `delayMs` between requests (Stop cuts the wait short) and reports each request as a
  `run-progress` event `{runId, index, state}`: `sending`, then `sent` (with the
  response, whose body is kept by id like a send's, and `failed`), `failed` (an
  `ExecError`: blocked or no response, with `maskedError`, it masked as History masks
  it, for a Terminal's program) or `cancelled`. `sent` and `failed` also carry
  `sentRequest`, the request as sent masked the same way (null if nothing went out),
  whoever started the Run. A request **fails** on a failed
  test or assert, a script error, a blocked send or a network error; an error status
  alone isn't a failure, and a failure doesn't stop the run unless `stopOnFailure`
  (Stop on first failure) ends it there. The delay and Stop on first failure are set in
  the Runner panel and remembered per workspace (`runnerOptions` in `settings.json`).
  Re-run failed starts a new run of the last run's failed requests, in order, each read
  again from its open tab or file as any run reads it (so a fix made since is sent), with
  the Session as it is now; nothing is rolled back. Run again (`RunnerStore.runAgain`,
  #432) repeats all of the last run's requests the same way, whatever they were picked by;
  after a Terminal run both start the user's own run, and its title doesn't name the
  Terminal. The app renaming or moving a file or folder takes the last run's paths, and the
  names in its title, with it (`RunnerStore.moved`). `cancel_request(runId)`
  stops it, the request in flight included (`run::Cancel`); requests it never reached
  report nothing and the panel shows them as "Didn't run". A run never replaces what a
  tab shows, but it updates the Session (exchanges, cookies) and the requests' test
  markers. The Runner panel (`RunnerPanel.svelte`) is a panel of the panel area beside
  the Session panel (`PanelArea.svelte`; a run shows it, unless it was started with `inPlace`, as the Runner's Panel preview starts its own; View → Show Runner shows and focuses it, or hides it from inside),
  lists each request's state, status, time and tests grouped by file, and opens a
  selected result in the response viewer beside the list (`ResponseViewer` given the
  result, no tab). The last run's bodies are released when the next run starts,
  another workspace opens, or Clear in the panel (shown once a run has ended) lets go
  of it: the panel reads as before any run and so does the Runner slot (`app.clearRun`). The bottom bar's **Runner slot** (#227, #235, #430)
  follows the same run without the panel. Before any run, and after Clear or in another
  workspace, it shows only its name; from a run on, compact text after the name in tabular
  numerals (longer text is cut off with an ellipsis) and a 2 px progress line along the
  slot's bottom edge, as wide as it. While running it reads
  "▶ 4/12" (finished out of all) and the line shows passed in the success colour, then
  failed in the warning colour, then the request being sent pulsing slowly (not under
  reduced motion); a failure mid-run shows only in the line. Once ended, the line keeps
  what finished and the text reads "✓ 12" (all passed), "✓ 11 ✕ 1" (with failures) or
  "■ 4/12" (Stop, or Stop on first failure), followed by " ✕ 1" if any failed; the
  "✕ k" part is warning-toned. The accessible name ("Runner: …") has
  the full sentence ("Run: 11 passed · 1 failed", "Run stopped: 4/12 · 1 failed").
  Once an ended run's panel has been shown (or was open as it ended) the result is muted,
  its line dimmed, until the next run (in memory, in `PanelSlots.svelte`). Its compact text (`compact`), its sentence (`text`)
  and the panel's summary (`text`) all come from `runSummary`
  (`src/lib/runSummary.ts`), so they never disagree.
* **A Terminal run** (#385–#389, ADR-0016 amended): `run_requests` with `origin` (the
  Terminal, as for `send_request`). Its sends are a Terminal's (`Sender::Terminal`, so a
  Session-only value going to a new server is a blocked send, `NewServer`), and
  `run::run_from_terminal` (`TerminalRun { origin, history_on, record }`) records each
  in History marked with the Terminal, as a Terminal send is (a user's Run records
  nothing). Up front the page also asks about each new server a remembered Prompt answer or held
  token would go to (`new_server` per request: one Prompt form, one token
  confirmation); allowing calls `allow_server` per request, which adds the server to
  the Session's list (`send::allow_server`). The CLI and page sides are under
  "Terminals driving the app".
* **Run folder and Run selection** (#144) use the same list-building and runner. Run
  folder (the tree's folder menu) runs every `.http` file under the folder, subfolders
  included, in the order the tree shows them (folders first, then by name), each file's
  requests in file order; files not open are loaded as Run file loads them. Run
  selection (the context menu of a selected row) runs the requests the Explorer
  selection stands for, a folder or file standing for every request in it, in tree
  order whatever order they were picked in. The Explorer selection
  (`app.treeSelection`, `aria-multiselectable`; GLOSSARY) holds folders, files and
  requests, mixed: ⌘-click (Ctrl-click off macOS) toggles a row and Shift-click selects
  the rows shown between the last one clicked and this one, neither opening it; from
  the keyboard Space toggles, Shift+Up/Down extend and Escape clears. With nothing
  picked, the selection is the selected path or the active request. A plain click or
  Enter opens a request and makes it the selection. Run selection is one of several
  actions on the selection: Delete, Discard changes, Save, Copy path, Duplicate, a drag
  (`moveRows`) and the Multi-request edits act on it too, each through a store action
  on `ExplorerRow`s. A row's menu or drag acts on the selection when the row is in a
  selection of several rows (`app.selectionOfSeveral`, `app.actingRows`), and then
  leaves out the actions on the row alone (TreeItem's `rowMenu`).
  Global variables and cookies carry from file to file, being the Session's; Request
  variables don't, because exchanges are keyed by (file, `# @name`).
* **Reordering requests** (#420): dragging a request row, or Alt+↑ / Alt+↓ on it, moves
  that request within its file, or all the selected requests of that file together, in file
  order, when it's in a selection of several rows; Run file then sends in the new order.
  The rules are in `src/lib/requestOrder.ts`, run by the store's `moveRequests` and
  `stepRequests`. Text between requests stays in place: a moved request's `leading` goes to
  the request that followed it, or to the file's `trailing` (`handTextOn`, which Delete
  uses too). Requests that become neighbours of other text get `blankBefore` (for
  `trailing`, `blankBeforeTrailing`), which has the serializer put a blank line there if
  there's none; the parser never sets it, so any other file still saves byte for byte. It
  isn't part of the request's JSON (`snapshot`), so it doesn't make a neighbour read as
  edited or drop text typed in its Source view. The move goes through `changeFile`; one
  that changes nothing saves nothing. A reorder has no Undo; undoing an earlier Delete or
  Discard changes leaves the text a reorder moved where it is. A drag from a request row
  has a type of its own (`text/x-httpdesk-request`, `src/lib/treeDrag.ts`), so folders and
  the tree's empty space take only folder and file drags.
* <a id="changing-a-file"></a>**Changing a file from outside its views** (`changeFile`:
  New request, Duplicate, Rename, Delete and its Undo, reorders, and edits across files): a
  clean file is saved at once, and it's written before the change shows, so it never reads
  as unsaved meanwhile; a dirty one gets the change and stays unsaved, and so does one
  whose save fails. Saves and such changes to a file run one after another (`inTurn`),
  each starting from what the last one left. What the user edits or types while the file
  is being written is kept, as unsaved edits (`savedAs`).
* **Run export:** when a run ends (finished or stopped), `run_requests` resolves with
  `{cancelled, requests}`: `run::run`'s report of every request, those it never reached
  included (`run::RequestReport`: file from the root, name, method, URL as sent, status,
  time, outcome, failure `{reason: network | script | test | blocked, message}`, tests).
  The core builds it as the run goes and masks each Secret value of the request's
  environment (`MaskedValues::for_run_export`: Secrets, not prompt answers, which a Run's
  sends never have) in the URL and every message, percent-encoded or
  not; it never holds a response body. The Runner panel's Export (JUnit XML… / JSON…)
  asks for a path with the dialog plugin's save (`dialog:default` allows it) and passes
  the reports back to `export_run(requests, format, path)`, which renders them with the
  pure `run::export::junit` / `run::export::json` and writes the file, unconfined like a
  saved body. JUnit: a `<testsuite>` per file, a `<testcase>` per request, a
  `<failure type=reason>` per failed `client.test` (or for the error), `<skipped>` for a
  request that didn't run, and the passed and failed tests listed in `<system-out>`
  (the schema has no nested test cases).
* **Download progress:** while a body downloads, the shell emits `send-progress`
  events (`{runId, received}`, raw bytes on the wire so far) for the in-flight send. The
  core reports at most once per 100 ms (`exec::PROGRESS_INTERVAL`) however small the
  chunks, and never after the send returns. The viewer shows the count next to the
  loading spinner; it goes away when the response completes, fails or is cancelled.
* **Auto Content-Type:** choosing a body mode sets the `Content-Type` header (an
  ordinary, visible header). It replaces a type HttpDesk itself sets for some mode but
  keeps a custom one, except that multipart always sets `multipart/form-data;
  boundary=…`. Switching to `none` removes the header only if it is the value HttpDesk
  set for the previous mode. At send time, a missing Content-Type is inferred for JSON,
  XML, text and form-urlencoded bodies.
* **Body mode `none`** means "no body". Text left in other modes is discarded on
  save. To keep a body without sending it, disable the body instead.
* **Form bodies** written one field per line are sent joined with `&`. `#` and `//` lines,
  `#~` disabled fields included, are skipped, as JetBrains and VS Code skip them, and so
  is an `&` in front of the first field sent. A form body with a File line is sent like a
  text body instead, as VS Code sends it ([ADR-0010](adr/0010-file-lines-read-where-both-editors-read-them.md)):
  lines separated by `\n`, each File line replaced by its file, the other lines filled in
  as in a text body, and no `&` joining. Its `#`, `//` and `#~` lines are still skipped,
  as above: VS Code drops every `#` and `//` line of a request before it reads the body
  (`src/utils/selector.ts` L66, `Constants.CommentIdentifiersRegex` `/^\s*(#|\/{2})/` in
  `src/common/constants.ts` L69, at the commit [research/body-file-lines.md](research/body-file-lines.md)
  pins). The body editor shows such a form as text, not in the grid.
* **Basic auth** is written as `Basic user password`, or `Basic user:password` when
  either part is empty. When the username contains whitespace, or the password has
  leading or trailing whitespace, it is written pre-encoded as `Basic <base64>`, because
  JetBrains and VS Code split the plain forms at the first whitespace. A value already in
  the file is kept as written while it carries the same credentials. The header that is
  sent is always built from the credentials, so `{{variables}}` resolve.
* **OpenAPI:**
  * Relative server URLs resolve against the spec URL (or `http://localhost`).
  * Each environment is named after the server description; a single server
    without a description is named `default`, and several are named after their host
    (with its port: `localhost:8080`). Undescribed servers on one host are told apart by
    their scheme, unless it is `https`, and by their path when theirs differ:
    `httpbin.org`, `httpbin.org-http`, `api.example.com-v1`. Imports made before this
    named such servers `server1`, `server2`, …; an Update import or a Replace of one
    gives a generated environment the recorded environment's name with the same server
    URL (`update::keep_recorded_names`), so it goes on adding to those and creates none
    under the new names.
  * Generated files start with a `# Generated by HttpDesk from "<title>" <version>`
    comment.
  * Existing files are never overwritten without confirmation: generation first
    runs dry, reports conflicts, and the UI asks before writing. The confirmation
    names open files with unsaved edits that would be replaced.
* **Settings** (timeouts, redirects, TLS, theme, Response position, Preview tabs, whether new requests take
  the file's Shared authorization and Shared headers, recent workspaces) are
  app metadata, stored in the OS config dir (`HTTPDESK_CONFIG_DIR` overrides it) and
  written atomically. Per-request overrides are standard directives in the file.
* **Theme** (System, Light or Dark): the page CSS defaults to dark, and the frontend
  applies the setting once it arrives over IPC. So that a light theme doesn't start
  dark, the shell creates the main window itself (`"create": false` in
  tauri.conf.json) after loading settings: with the window theme pinned for Light or
  Dark, a background colour matching `--bg`, and an init script that sets `data-theme`
  on `<html>` before the first paint (System resolved through `prefers-color-scheme`).
  After that, the page's `applyTheme()` asks the shell to set the window theme through
  the `set_window_theme` command (theme.rs), passing the setting: the shell pins the
  window for Light and Dark and lets it follow the OS for System (or an unknown
  value). The page calls it only when the window-level theme changes, not when the OS
  appearance changes while on System.
  On Windows, muda draws the menu bar strip in the window theme, but Windows draws the
  dropdowns, submenus and the Alt+Space menu in the process's preferred app mode, which
  tao only sets to AllowDark (follow Windows). So menu_theme.rs forces it from the
  setting: ForceLight for Light, ForceDark for Dark, AllowDark for System (or an unknown
  value), through uxtheme's unnamed exports 135 and 136, looked up at runtime and
  skipped if missing or before Windows 10 1903
  ([ADR-0011](adr/0011-windows-menu-theme-through-uxtheme-ordinals.md)). tao sets the
  mode when its event loop starts, so it is applied after the window theme, through one
  helper (`theme::set_theme`): when theme.rs builds the main window and in
  `set_window_theme`. macOS and Linux menus
  follow the window and OS as before.
* **Zoom** (View → Zoom In / Zoom Out / Actual Size, #94) zooms the whole webview
  (`setZoom`), so everything scales together. The levels run from 50% to 150%
  (`ZOOM_LEVELS` in src/lib/zoom.ts): at the minimum window size (960×600) 175% already
  pushed the TopBar's sidebar and settings buttons out of the window, so 175% and 200%
  were left out rather than reworking the layout for them. The setting is `zoom`
  (`1` = 100%); anything that isn't a number in that range is 100%, and a value between
  two levels applies as written. theme.rs applies it to the main window while it's
  still hidden, so it never opens at 100% and then jumps.
* **Large responses in the webview** (#58; the shell side is "Large responses over IPC"
  in §8). No main-thread task may run over 50 ms with a 50 MB body, which the perf test
  (`e2e/perf/`) checks step by step. Long work runs in 8 ms slices with a posted message
  (not `setTimeout`, whose nested calls are held back 4 ms each) between them
  (`src/lib/timeSlices.ts`); building a document yields after every 256 KB piece (up
  to 16 ms each), as a GC or a paint landing on top of a longer slice could pass 50 ms.
  - *Documents built in pieces and kept per tab.* The fetched bytes become a CodeMirror
    `Text` 256 KB at a time (`docBuilder.ts`: a streaming `TextDecoder`, so a character
    or a `\r\n` split between pieces comes out whole), with "Preparing…" meanwhile. It is
    the only copy of the body's text in the webview: nothing turns it back into a
    string (Copy path reads it through `doc.iter()`, in slices). A line longer than a
    piece is kept as its pieces and joined once, in a task of its own: appended piece by
    piece it would be a chain of strings, which the engine copies into one the first
    time the editor reads it, in the task that opens the document. That join is the
    one task allowed past 50 ms: a 50 MB line is one 50 MB copy however it's made
    (decoding the bytes at once is no faster), some 25 ms on a fast machine and 55–65 ms
    on CI's runners. It runs inside the `docBuilder: join the last line` performance
    measure, and the perf test that opens Raw allows the long task holding it up to
    100 ms, and no other (#185). The documents (Raw,
    Pretty, Hex) and the preview's `blob:` URL are kept per editor tab outside any
    component (`responseDocs.ts`), so switching tabs and back neither fetches nor builds
    again, and they go when the tab releases the response. `Editor.svelte` swaps a new
    prebuilt document in with its language taken out and put back in the same update
    (`putDoc`), so it's parsed like a new editor's (the start, then the text drawn)
    rather than for CodeMirror's 20 ms per-update budget toward its far end, and the
    old document's unfinished parse isn't built into a tree first. The text drawn is
    parsed only when the viewport ends within reach too: handing that tree to the view
    sets off CodeMirror's own parse toward the viewport's end in the same task, and on
    Raw's 50 MB line that end is the line's (#185). There only the start is coloured on
    the first frame; the rest of what's drawn is coloured by the first idle-time parse.
  - *Far scrolls in a very tall document* (`scrollJumps.ts`). CodeMirror draws a
    document over 7 million px tall scaled down, except its viewport, so where a scroll
    position lands depends on where the viewport is; after a jump it went round up to
    five times, redrawing each time ("Viewport failed to stabilize"). A scroll that
    lands outside the drawn viewport of such a document becomes a scroll to the line
    found there, which settles in one pass. Only a real scroll counts: CodeMirror also
    runs scroll handlers with an event of its own when part of the document comes into
    view, which can come before a scroll it was asked for is done (#125).
  - *Find in pieces* (`findInPieces.ts`). Find next and previous, Mod-d (next
    occurrence) and Mod-Shift-l (every occurrence) make the same choices as
    CodeMirror's commands with its search cursors, but go through the document 32 KB at
    a time, so a search through 88 MB never blocks; the find bar says "Searching…", and
    a new query, closing the bar or a document change abandons it.
  - *Fold all and its limit* (`foldAll.ts`). Folding needs the whole syntax tree. The
    parse runs in slices, and in 256 KB stages: Lezer builds a parse's finished tree in
    one go when the parse ends (about 3.5 ms per MB, 7 on CI), so each stage ends a parse
    a little further on and the next reuses the tree so far, keeping that step at
    1–4 ms. The tree reaches the view, and the view folds, in tasks of their own. Above
    `FOLD_ALL_LIMIT` (10 MB of text) Fold all is off, with a tooltip pointing to the
    filter; Unfold all and the gutter's folds stay. Staged, no size reaches the spec's
    50 ms (the longest task stays 19–26 ms up to 87 MB with Chromium's CPU throttled 2×,
    `PERF_CPU_THROTTLE=2`, which matches CI's runner), so the spec's rule (the largest
    MB at which step 6b stays under 50 ms) gives no ceiling. The limit caps the wait
    instead: the parse takes about 125 ms per MB (290 throttled), so "Folding…" runs
    about 1.3 s at the limit (3 s on CI-speed hardware). Step 6b runs at the limit and
    step 6 checks Fold all is off for the perf test's 88 MB Pretty text.
  - *The wrapped prebuilt document's stand-in* (`Editor.svelte`). A prebuilt document
    goes into a wrapped view only after the view has measured itself holding a
    one-space stand-in, as if replaced in an open editor; laid out wrapped from scratch,
    CodeMirror takes a 50 MB line for a short one and draws all of it. Turning wrapping
    on or off does the same (`relayOut`), keeping the selection, folds and the place:
    the position in the middle of the top row comes back at the top, and across to the
    middle on a long line unwrapped. The scroll there goes in an update of its own once
    the document is back, as CodeMirror clips a scroll target to the document before
    the update, the stand-in (#125). `e2e/wrap-keeps-place.spec.ts` toggles wrapping
    back and forth; perf step 3c unwraps the 50 MB body's Pretty at its end. A document
    with a line CodeMirror draws only in part when wrapped (20,000 characters or more,
    `longLines.ts`) breaks it at any character (`word-break: break-all`), so its rows
    are as full as CodeMirror's estimate; other text wraps between words.
  - *Lines too long to unwrap* (`longLines.ts`). Unwrapped, CodeMirror stands in for the
    undrawn parts of a long line with gaps as wide as the text, but draws none wider
    than 2,000,000 px (its `VP.MaxHorizGap`); past that, the scroll range covers only a
    small part of the line, and at its far right nothing shows (#119). A body with a
    line over `UNWRAP_LIMIT` (200,000 characters; about 266,000 reach the cap at the
    editor's 7.5 px character width) always shows wrapped, with Wrap lines on but
    disabled and saying why. The tab's own wrap choice is kept for its other views.
    `longestLine` is noted while the document is built, so the check costs nothing.
    `e2e/unwrap-limit.spec.ts` scrolls a line just under the limit to its end; perf
    step 2 opens the 50 MB body's Raw wrapped.
  - *No ligatures in editors* (`setup.ts`'s theme). Shaping JetBrains Mono's ligatures
    (mostly contextual alternates, `calt`) on lines tens of thousands of characters
    long made WKWebView fall behind while paging, blanking the whole view (#118).
    Editors turn them off; other monospace text is short and keeps them.
  - *Parse slices* (`parseSlices.ts`, imported first in `main.ts`). CodeMirror's
    background parse sizes its slices from what the browser offers: with
    `navigator.scheduling.isInputPending` (Chromium, so WebView2) it runs 100 ms
    slices, trusting that to stop for input; without `requestIdleCallback` (WebKit, our
    webview on macOS and Linux) it falls back to `setTimeout` with 100 ms slices. Either
    blocks for 100 ms at a time while parsing towards a far viewport. So the module
    hides `isInputPending`, gives WebKit a `requestIdleCallback` (a timeout with a 50 ms
    idle period), and caps every idle deadline at 30 ms, which makes each slice 25 ms.
* **Window state:** the window reopens at the size and place it was left, maximised or
  fullscreen if it was (tauri-plugin-window-state, saving `.window-state.json` next to
  the settings at quit). The main window is created hidden and shown once its state is
  restored, so it never flashes at the default 1440×900. If the saved position isn't on
  any connected monitor, the plugin leaves placement to the OS.
* **Release:** the release workflow runs on a `v*` tag push, or manually with an
  existing tag as input. A pre-flight job checks that the tag matches the version in
  every manifest (`scripts/check-release-version.mjs`) and runs the tests; the bundle
  jobs depend on it. Third-party actions are pinned to commit SHAs, and the frontend is
  built in its own step, which has no access to the update-signing key. The Windows
  bundle job also builds the Standalone build (the `standalone` feature, `--no-bundle`,
  without the updater config) and uploads it to the release as
  `HttpDesk_<version>_x64-standalone.exe`; it gets no signing secrets. It embeds the
  `httpdesk` CLI the job built for the installer (`HTTPDESK_EMBED_CLI`, see "The
  `httpdesk` CLI").

### The `httpdesk` CLI

`httpdesk` is a command-line program for agents (and people) in a Terminal: it checks
Request files without the app (#320, phase 1; driving the running app is phase 2,
ADR-0016). It is its own crate, `crates/httpdesk-cli`, on the core and text crates
only, so it links no Tauri or webview code and starts fast. Its Cargo binary is
`httpdesk-cli`, because the app's own binary (package `httpdesk`) is already
`target/<profile>/httpdesk` and two binaries of one name in a workspace overwrite each
other there; packaging gives it the name `httpdesk`.

**`httpdesk check [--json] [--env <name>] [--portability <editors>] [path…]`** reports what the Problems panel reports, from
the same function: `workspace::file_problems` for each Request file (parse problems and
missing body files, as in "Parse problems" above). With paths it checks those Request
files (any other file is a bad invocation) and every Request file under those folders,
walked as the Explorer walks them (`workspace::http_files`, skipping ignored folders).
With none it checks the workspace the working directory is in. The app opens any
folder as a workspace, so this is the nearest folder at or above the working directory
that the app has opened (its settings' `recentWorkspaces`, read from the app's config
folder: `HTTPDESK_CONFIG_DIR`, else the OS's for the app's identifier); else the root
of the Git repository the working directory is in (the nearest folder above it with a
`.git`); else the working directory itself (`Workspaces::enclosing_root` in
`references.rs`). It only reads.

The repository step is there so that the answer doesn't depend on where in a collection
`check` is run. The root bounds the environment lookup (ADR-0004: up to the workspace
root), so with the working directory as the root, `check` run in `ws/api/` would miss
the environments in `ws/` that a send of the same request uses. A Terminal of the app
starts at the opened workspace's root, which the settings already name; outside the
app, a collection is a repository's folder (or the whole repository), the folder it is
opened at, and JetBrains' own lookup, which ADR-0004 follows, stops at the project,
which is normally the repository. The core finds the enclosing repository the same way
for the private environment file's `.gitignore` check. Outside both an opened
workspace and a repository there is no folder to prefer, so the working directory is
the root and running `check` higher up sees more environment files.

Each problem is a `Finding` (`report.rs`): the file relative to the working directory
(`/`-separated), 1-based line and column (in characters, as the parser reports them),
severity, code and message. Findings are ordered by where the file is, then by line.
The default output is one line each, `file:line:col: severity code: message`; `--json`
prints the same findings as a JSON array of objects with those six fields. The exit
code is 0 with no errors (warnings allowed), 1 with any error, and 2 for a bad
invocation (an unknown command or option) or a path that can't be read. `--help`
names the commands in its first lines; `--version` prints `httpdesk <version>`.

Portability notes come from the same `file_problems` (its `portability` marks, which
leave out portable and HttpDesk-only lines), filtered as the Problems panel filters
them (`shownMarks` in src/lib/checks.ts): a line only Rider reads is VS Code's note, one
only VS Code reads is Rider's, and only the notes of the editors turned on are listed.
Those are the app settings' `portabilityEditors` switches (read leniently, as the app
reads them: missing, unreadable or not a boolean is off), or `--portability rider,vscode`
/ `--portability none`, which overrides them. A note is a `Finding` with severity
`note`, its construct's id as its code, its hover as its message, column 1 (a mark is
of a whole line, and the panel places it on its line with no column) and an
`editor` field (`rider`, `vscode`); its line reads `file:line:col: note[rider] code:
message`. On one line, problems come before notes, as in the panel. Notes never change
the exit code. The panel's "notes as warnings" switch (`portabilityWarnings`) isn't read:
`check` reports notes as notes either way.

**Reference problems.** `check` also reports each request's Undefined variables,
Circular references and duplicate `# @name`s, resolved with every environment the
request's folder gets, or with the one `--env <name>` names. The check is the
core's, `references::reference_problems(file, outside)`: a Request file as its text
reads (`HttpFile`, each part verbatim) and what its requests see besides the file
(`Outside`: the environment's variables, the names of the Global variables that count
as defined, and where its script files are read from), giving `ReferenceProblem`s by
line then column. It takes one environment, so checking several is calling it once for
each. It is built on the `Resolver` and its scope lookup (`Scopes::lookup`), asked as a
send asks: for each request, a Resolver made as `send::scope` makes one resolves what a
send resolves (`exec::resolve_sent`: the URL, active params and headers, the enabled
auth and body), and what it lists as undefined or circular is then placed at each
reference of the request's block that leads to it, comment and `#~` lines aside. So a
switched-off header is never flagged, a request's own `@name` wins over the file's,
and a name missing behind a defined one (`{{base}}` for `@base = https://{{host}}`) is
reported where `{{base}}` is used ("`{{host}}` is undefined, which `{{base}}` refers
to"). A Circular reference is reported as one, with the chain followed (`a → b → a`),
never as an Undefined variable. A `# @name` two requests share is flagged on each.
Undefined variables and Circular references are errors (a send leaves them as written);
a shared `# @name` is a warning. Their codes are `undefined-variable`,
`circular-reference` and `duplicate-name`.

`check` has no Session, so **names only a Session defines** count as defined whenever
they could be, and "not yet set" and "not yet sent" are never reported:

- a Global variable, when any script in the workspace stores that name:
  `references::stored_globals(root)` reads the pre-request scripts and response handlers
  of every Request file there, written in the file or in the script file it names, and
  lists each name given as a literal to `client.global.set("name", …)`
  (`script::literal_names`; nothing is run, so a computed name isn't known);
- a Request variable (`{{name.response…}}`), when the file has `# @name name`; without
  it, it is an Undefined variable;
- a Prompt variable, always (it is asked when sent);
- a name the request's own pre-request script sets with a literal
  `request.variables.set("name", …)`, for that request;
- dynamic `$` variables, which are generated when sent (one the core doesn't know is
  an Undefined variable).

A `{{$auth.…}}` reference isn't checked: a missing Auth configuration is a problem of
its own (GLOSSARY), not an Undefined variable.

The environment is the one a send gets (ADR-0004): `references.rs` in the CLI crate
loads `env::load_for(root, folder)` for each file's folder, so the nearest folder that
defines the environment supplies all of it, never merged with a parent's, and private
values are included, so a Secret is defined. The workspace root is the nearest folder
at or above the file that the app has opened, else the root of the Git repository the
file is in, else the working directory when the file is under it, else the file's own
folder.

With no `--env`, a file is checked once with each environment its folder gets (the
names in that `load_for` set: its own and its parents', so files in different folders
can be checked against different environments), and with none when it gets none
(`reference_findings` in `check.rs`). Equal problems (`ReferenceProblem` is `Ord`: same
place, same kind) are one `Finding` that carries the environments it was found with, in
the set's order, as `environments` in `--json`, and names them in its message: `… is
undefined in environment staging`, `… in environments dev, sandbox`, or `… in every
environment` when that is all of several (`--json` still lists each). A folder with no
environment says only `… is undefined`, with no `environments`. A shared `# @name`
doesn't depend on the environment and is reported once, without one. A Circular
reference whose chain differs between environments is a problem for each chain.

**An environment file that can't be read** (not valid JSON, or unreadable) affects only
the requests that use it, as in the app, where a send whose folder's lookup reaches it
fails with "… is not a valid environment file" and the other folders' environments
still load. `check` reports it once, as a finding of the environment file itself, at
the place the JSON stops being valid (1:1 when it can't be read at all): an error,
`invalid-environment-file`, saying the requests that use it can't be sent and their
variables aren't checked (`BrokenFile` in `references.rs`). It is listed among the
checked files by path, and only when a checked request's lookup reaches it. Those
requests get no reference problems; their parse problems and notes are reported as
usual. The environment names `--env` is checked against come from each folder's own
files, so one broken file leaves the others' names known; while any can't be read, a
name `--env` gives that no readable file defines isn't a bad invocation (it may be in
the broken file).

`--env <name>` checks with that one environment (`… is undefined in environment dev`,
`environments: ["dev"]`). A folder that doesn't define it is checked with the shared
variables alone, as it is sent, and its problems say `with no environment: this folder
has no environment <name>`. An environment that no folder of the workspace defines is a
bad invocation (exit 2), which names the environments there are.

The page finds the same in the editor with its own resolver and scope (`checks.ts`,
`problemsList.ts`), knowing the selected environment and the Session; it isn't moved
onto the core function yet. The two are held together by shared cases,
`crates/httpdesk-core/tests/fixtures/reference-cases.json`, which
`tests/reference_parity.rs` runs the core function through and
`src/lib/referenceParity.test.ts` the Problems panel's list (a case `check` reports
and the panel doesn't is marked `coreOnly`).

**What `check` reports that the Problems panel doesn't**, on purpose:

- **Circular references.** The panel shows one on the variable's hover card and doesn't
  list it; `check` lists it (`circular-reference`), since an agent has no hover card
  and a send leaves the reference as written.
- **An Undefined variable behind a defined name** (`{{host}} is undefined, which
  {{base}} refers to`). The panel lists an Undefined variable only where the missing
  name itself is written in the request's block; `check` also places it at each
  reference that leads to it, since that is what the send resolves and either place
  may be the one to edit.
- **Every environment.** The panel checks with the selected environment only; `check`
  with each environment a request's folder gets (`--env` narrows it to one).
- **An environment file that can't be read** is a finding (`invalid-environment-file`);
  the app reports it in a toast when it loads the environments, and fails a send that
  needs it, but doesn't list it in the panel.

It also differs in how it reports: the panel shows an Undefined variable as a warning,
where `check` makes Undefined variables and Circular references errors (exit 1), as the
request can't be sent as meant; a Portability note is always `note` (the panel's "notes
as warnings" switch isn't read). And a name a pre-request script sets with a literal
`request.variables.set` counts as defined for that request in `check`, where the page
knows nothing of it. The other way round, the panel lists what `check` can't know with
no Session (a Global variable not yet set, a Request variable not yet sent). Parse
problems, missing body files and the Portability notes of the editors turned on are
the panel's own, from one function (`workspace::file_problems`), and
`tests/cli/panel.rs` compares them field for field.

**`httpdesk guide`** prints HttpDesk's syntax for agents, as Markdown: file anatomy,
switching things off with `#~` lines, descriptions of params and headers, auth,
directives, variables and environments, File lines, chaining in both editors' syntaxes,
the script API, how to edit an existing file, and what to check before finishing (run
`httpdesk check`; requests can't be sent from here, or, in a Terminal whose HttpDesk
answers, how to send them: see "Terminals driving the app"). `--help` names it in its first
lines as the thing to read before editing `.http` files. The prose is one file,
`crates/httpdesk-cli/src/guide.md`; `build.rs` replaces each `<!-- generated: … -->`
line in it with a table made from that table's single source, and the result is
compiled into the program, so the guide always describes the version installed.

It prints in parts, since agents' harnesses cut a long command's output or show only its
first lines (the whole connected guide is about 35 KB; Claude Code shows up to 30,000
characters): `httpdesk guide` prints the core (file anatomy, `#~` lines, editing an
existing file, what to check before finishing) and lists the topics, and `httpdesk guide
<topic>` one of them (`requests`, `environments`, `scripts`, and connected `app` and
`waiting`, which elsewhere say HttpDesk isn't connected and exit 3); `httpdesk guide all`
prints everything. In `guide.md`, `<!-- topic: name | what it covers -->` starts a
topic's lines and `<!-- topic: core -->` goes back to the core. A test keeps every part
under 12,000 bytes (`LONGEST` in `tests/cli/guide.rs`): one that outgrows it is split.

| Table | Made from |
|---|---|
| `directives` | the parser's `KNOWN_DIRECTIVES`, each with the editors that read it (the portability `TABLE`'s row for it) and how to write it and what it does (`DIRECTIVES` in `build.rs`). The build fails when the parser knows a directive `DIRECTIVES` doesn't describe, or the other way round |
| `topics` | the `<!-- topic: … -->` lines of `guide.md` |
| `dynamic variables` | `crates/httpdesk-core/dynamic-variables.json`: each name written with its arguments, and its description |
| `script api` | `crates/httpdesk-core/src/script/api.json`, then what throws "isn't supported in HttpDesk": the names `prelude.js` passes to `unsupported`, `unsupportedNamespace`, `partlySupported` and `UnsupportedApiError` |

The guide is the only copy of this text. Anything that later tells an agent about
HttpDesk's syntax (a skill, an `AGENTS.md` pointer, a prompt) says to run `httpdesk
guide` and never copies it, and the guide doesn't copy other docs: a fact it needs from
the code is a generated table, not prose.

**Agent instructions** (`src-tauri/src/agent_instructions.rs`, #362, ADR-0017) are how
an agent learns the guide exists: *File → Add Agent Instructions…* (the
`add-agent-instructions` menu command, disabled with no workspace) writes a block
telling agents to run `httpdesk guide` and `httpdesk check` (`agent_instructions::TEXT`,
the one copy of that text) into the workspace folder's `AGENTS.md`, between
`<!-- httpdesk -->` and `<!-- /httpdesk -->` lines. Two shell commands do it, so the
dialog and the write can't disagree: `agent_instructions_plan` reads the workspace folder
and returns each file it would create or change, how (`create`, `add` at the end after
one blank line, or `replace` the text between the markers of an older block) and the
text it adds; `add_agent_instructions(plan)` makes the plan again from the disk, refuses
if it isn't the one the user confirmed, and writes it. When a `CLAUDE.md`,
`.claude/CLAUDE.md` or `CLAUDE.local.md` is in the workspace folder or any folder above
it, Claude Code reads that instead of `AGENTS.md`, so the workspace folder's `CLAUDE.md`
must import it: created holding only `@AGENTS.md`, left alone when a line `@AGENTS.md`
or `@./AGENTS.md` is already there (or when it is a link to `AGENTS.md`), otherwise the
import added in its own marked block. Every other byte of a file is kept; a block added
to a file takes the file's line ending (CRLF if it has any). Nothing is written above
the workspace folder: a file that links outside it is refused. A folder of that name, a
file that isn't UTF-8 or a read-only file is refused while planning, naming the file;
the write then puts each file's new text beside it first and renames them into place
only once all are written, so a file that fails to be written leaves every file as it
was. The page's `AgentInstructions.svelte` shows the plan and calls the write on Add.
The Terminal panel's hint (`src/lib/agentHint.svelte.ts`, #364) offers the command:
when the workspace's first Terminal starts, unless the hint was dismissed there, the page
asks for the plan, and shows the hint if the plan would create `AGENTS.md` or add the
block to it (a plan that only replaces an older block, or writes only `CLAUDE.md`, means
the workspace has the Agent instructions). Adding them hides it; *Dismiss* adds the
workspace root to the `agentHintDismissed` setting, kept with the other settings and
never in the workspace.

**Ask agent** ([ADR-0018](adr/0018-ask-agent-launches-the-users-agent.md), #366).
*Start Agent* is its prompt-free sibling: the command `start-agent` (*View → Start Agent*,
⇧⌘A / Ctrl+Shift+A, app-owned in a focused Terminal as every ⌘ and Ctrl+Shift combo is; also
the Terminal's right-click menu) calls `app.startAgentWithoutPrompt()`, which starts the saved
Agent command with no prompt (`AgentStart.prompt` null). With none saved it starts Claude Code
(`DEFAULT_AGENT_COMMAND`, what the Ask agent popover starts on too) and saves it as the Agent
command, so the next Start Agent and Ask agent start the same; Settings → General changes it. With no prompt
`terminals::agent::line` types `agent::without_prompt(command)` (`withoutPrompt` in
`src/lib/askAgent.ts` is the same, for the menus' notes and the mock): each word holding
`{prompt}` left out, and an option just before it, which would take it as its value
(`gemini -i {prompt}` types `gemini`), and no Agent instructions.
The window's way to an agent: it opens a new Terminal and has the user's **Agent
command** typed into its shell with a prompt about what they were looking at. HttpDesk
never calls a model. *The page.* Every place Ask agent is offered builds an `AskContext`
(`src/lib/askAgent.ts`; a response's so far: the file and request as `httpdesk` names
them, the name of the environment the send went out with (`RunState.environment`,
recorded at send time: none where the request's folders don't define the selected one,
ADR-0004; for a response from History, `sentEnvironment` now), the status, how many tests failed; or a failed send's,
without its error) and calls `app.askAgentAbout(context)`, which
opens the one popover (`AskAgent.svelte`, mounted by `App.svelte` while
`app.askingAgent` is set). The response view's *Ask agent* icon button (in the
response status bar of a request tab's own response or failed send) opens
`app.responseAskContext(tab)`; `wentWrong(context)` (4xx or 5xx, a failed test, a failed
send) prefills the ask and the tooltip says to find out why. A request's menu in the Explorer (`TreeItem.svelte`)
and on its tab (`TabBar.svelte`) has *Ask agent about this request…*,
`app.askAgentAboutRequest(path, key)`: a request's context names the file, request and
environment it would be sent with (`sentEnvironment`), and whether its file has unsaved edits (the popover then warns and suggests
saving first, and the agent is told not to edit the file until the user saves). The menu
command `ask-agent` (*Request → Ask Agent…*, no default shortcut, dispatched like every
command, ADR-0005) calls `app.askAgentAboutTab(tab)`: the active tab's response or failed send once it
has one, else its request. A Problems panel entry's menu calls
`app.askAgentAboutProblem(path, line, code)`: the context is the file, line and code
(never the message), and whether the file has unsaved edits, which makes the prompt name
`httpdesk problems` in place of `httpdesk check <file>`, and warns and tells the agent
not to edit the file as for a request. The popover shows `askContext(context)` read-only, an
ask starting as `defaultAsk(context)`, and `app.agent.name`; nothing starts before the
user confirms. What of the window the prompt depends on is an `AskWindow`
(`app.askWindow()`, asked as the popover opens; Enter waits for it): whether Terminal
access works (the switch on and no `terminalAccessProblem`; without it the prompt says
"Read it in `<file>`." in place of `httpdesk response`, and `httpdesk check <file>` in
place of `httpdesk problems`, and the popover warns, linking to
the setting) and the Agent instructions text while the workspace lacks the block
(`missingAgentInstructions`: the Add Agent Instructions plan carries the text,
`agent_instructions::TEXT`, as `instructions`, so the shell keeps the one copy; the prompt starts with it). On Enter, `app.startAgent(command, agentPrompt(context, ask, window))` adds a Terminal
with an `AgentStart` (`Terminals.add(cwd, agent)`), shows it in the Terminal panel and
focuses it; it has no Terminal name and isn't gated by Trusted workspaces. The prompt
holds references only (file, request, environment, status line; the reason phrase is
the server's, so it is cut short and can't close its backticks), never a body, a header
value, a variable's value, a resolved URL or an error message: it is typed into the
user's shell, so it lands in their shell history. The **Agent command** is the
`agentCommand` setting (the command line itself, `{prompt}` where the prompt goes;
unset until chosen: `chosenAgent` is then null, and the popover starts Claude Code):
`chosenAgent` names it by the preset whose command line it is (`AGENT_PRESETS`), else as
Custom. *Settings → General* chooses it with `AgentCommandChoice.svelte`; the popover's
split button (`SplitButton.svelte`) names it ("Ask Claude Code") and its ▾ menu picks a preset, Custom… (a field
in the popover) or *Agent settings…* (`app.openAgentCommandSetting()`, `agentCommandWanted`). The popover saves the
command it starts, when it differs, only as the agent starts (`app.startAgent(command,
prompt)`). *The shell.* A Terminal with an `AgentStart`
starts with `terminal_start_agent(cwd, cols, rows, command, prompt, onOutput)` (`prompt`
null for Start Agent) in place
of `terminal_start`: `Terminals::start_agent` starts the shell exactly as `start` does
(same login shell, environment, CLI on PATH, token) and returns the Terminal the same
way; a thread then waits until the shell has written output and been quiet for 300 ms
(`AGENT_QUIET`), or 5 s have passed (`AGENT_WAIT`), and writes one line and Enter
(`\r`), unless anything was typed into the Terminal first. Typing is every
`terminal_write` that isn't only the emulator answering the shell (`agent::is_report`:
a cursor position, device attributes, a colour, focus), which the page sends the same
way and which ConPTY and fish ask for as they start. The line (`agent::line`) is the
command as the user wrote it with the quoted prompt in place of each `{prompt}`, or
after a space at its end when it has none. Quoting goes by the shell that was started
(`agent::Quoting::of`, from `Started.shell`): single quotes with `'\''` for bash, zsh,
sh and any shell not known; for fish, single quotes with a backslash before a quote or
a backslash (fish reads `\\` and `\'` inside single quotes); for `pwsh` and
`powershell`, single quotes with each quote doubled, the curly ones too, which
PowerShell reads as quotes. A line break in the prompt becomes a space, and so does any
other control character, which a shell would take as a key (Tab completes). Tests:
`e2e/ask-agent.spec.ts` (helpers in `e2e/askAgent.ts`; the mock backend records each
start as `__mock.agentStarts`), `src-tauri/src/ipc_tests/ask_agent.rs` (real `sh` and
`bash`; `pwsh` on Windows), and `agent.rs`'s own tests (fish's quoting, no fish needed).

**Where Terminals find it** (`src-tauri/src/cli.rs`, #328). The app carries the program
named `httpdesk` in a folder of its own, `cli/`, holding nothing else. Not beside the
app's own program: on PATH that folder would bring the app's program and anything else
in it, and on Windows `httpdesk.exe` beside `HttpDesk.exe` is the same file name (so is
`Contents/MacOS/httpdesk` beside the app's program on a case-insensitive Mac disk). So it is a bundle
resource, not a Tauri `externalBin` (which goes beside the app's program, and on Linux
into `/usr/bin`, a system-wide install). `scripts/build-cli.mjs` builds `httpdesk-cli`
and copies it into such a folder as `httpdesk` (`.exe`): with `--bundle`,
`src-tauri/cli/` (git-ignored), which `tauri.cli.conf.json` maps into the resources as
`cli/` (`Contents/Resources/cli/` on macOS, `/usr/lib/HttpDesk/cli/` in the Linux
packages, `cli\` beside `HttpDesk.exe` on Windows); without it, `target/<profile>/cli/`,
beside the app's program in development (`pnpm build:cli`, which `beforeDevCommand` runs
before `pnpm dev`). The resource is in a config of its own because tauri-build fails when
a resource path is missing, which would break every `cargo build` and `cargo test` that
hasn't built the CLI first; the release workflow builds the CLI for each bundle's target
and passes that config to `tauri build`.

**Signing.** Being a resource, the CLI isn't signed the way an `externalBin` would be,
but today nothing is: the release workflow configures no Apple or Windows certificate
("Known limitations"), so the CLI is exactly as signed as the app. On Apple Silicon both
carry only the ad-hoc signature the linker gives every arm64 program, which is what
lets them run; the README's `xattr` step for an unverified app clears the quarantine of
everything in the bundle, the CLI included. When signing is added (checked against
tauri-bundler 2.10, the version `@tauri-apps/cli` 2.12 uses): the Windows NSIS and MSI
bundlers sign every unsigned `.exe` among the resources with the app's certificate, so
`cli\httpdesk.exe` is covered; the macOS bundler signs the app, its frameworks and
`externalBin` programs but copies resources as they are, so the workflow must
`codesign` `src-tauri/cli/httpdesk` itself (the same identity, hardened runtime,
timestamp) before bundling, or notarization rejects the app. The Standalone build
carries the CLI's bytes, so signing the CLI before `HTTPDESK_EMBED_CLI` embeds it would
cover the copy it writes. The workflow says so at its CLI step.

`cli::locate` looks for `cli/httpdesk` under the app's resource folder, then beside its
own program, when a Terminal starts. A Terminal of an app that carries it gets the
folder first on `PATH` (the rest is the app's own PATH) and the program's absolute path
in `HTTPDESK_CLI` (`cli::terminal_env`), for shells whose startup files reset PATH. A
login shell may reorder PATH (macOS's `path_helper` puts the system folders first);
that is harmless, since nothing else is named `httpdesk`. Only the Terminal's own
environment changes: the app's PATH, and every other program's, stay as they are, and
nothing is written outside the app's own files.

**The Standalone build** (#329) is one program file with no resources, so it carries
the CLI inside it: under the `standalone` feature `src-tauri/build.rs` embeds the program
(`include_bytes!`) that `HTTPDESK_EMBED_CLI` names (relative to `src-tauri/`; the build
fails if it isn't a file), else `src-tauri/cli/httpdesk[.exe]` if `build-cli.mjs
--bundle` built it, else none, with a build warning, so `cargo test` and `clippy` with
the feature needn't build the CLI first. (build.rs makes the git-ignored `src-tauri/cli/`
folder and watches it, so a CLI built there later is picked up.) The release workflow
sets `HTTPDESK_EMBED_CLI` to the CLI its Windows job has just built for the installer.
At each Terminal start `cli::locate` writes the program to `cli/httpdesk.exe` in the
app's config folder, beside `settings.json`, unless the copy there is already this one
(same bytes), so later Terminals reuse it and one a Terminal is running is never
touched; a copy from an older or newer version is replaced, by writing beside it and
renaming over it. If it can't be written (or, on Windows, replaced while another
version's copy is running), the Terminal starts without the command. Tests stand in a
script for the embedded program (`cli::Embedded`, managed state).

### Terminals driving the app

In a Terminal, `httpdesk` can ask the HttpDesk window it runs in (ADR-0016, #321). The
first command is `httpdesk status [--json]` (#330); `send` (#335) and the others
(`open`, `response`, `problems`) add a command each along the same path:

```
httpdesk status ──(socket: one JSON line)──▶ shell (live.rs) ──(event terminal-command)──▶ page (terminalCommands.svelte.ts)
       ◀──────(one JSON line: the reply)──── shell ◀──(invoke terminal_command_reply)──── page
```

Nothing in the shell does what a command asks. The page does it, so the window's rules
apply and the user sees it.

**The socket** (`src-tauri/src/live.rs`, `live/unix.rs`, `live/windows.rs`). One per running app, opened at
setup (`live::start`) and removed at exit (`RunEvent::Exit`). On macOS and Linux it is a
Unix domain socket `<process id>.sock` in the folder `httpdesk-<user id>` under
`$XDG_RUNTIME_DIR`, else `$TMPDIR`, else `/tmp` (not the config folder: a socket path is
at most 104 bytes on macOS). The folder is made with mode 0700; one that is already
there must be a real folder (not a link) owned by the user, and is closed to others if
it wasn't (`/tmp` is everyone's to write in). One that is someone else's is refused, and
the socket goes in a new folder beside it instead, `httpdesk-<user id>-<16 random hex
digits>`, made with mode 0700 by this call (a name already taken is never used: another
is tried), and removed with the socket (#350, ADR-0016). Before listening, the socket
files there whose process has gone, and one under this process's own id (a crashed
run), are removed. Never a TCP port: web pages can reach those.

When no socket opens though access is on (a path over the socket length limit, a base
folder that can't be written, no new folder either), `Server::problem` keeps why, in a
sentence, until the socket opens or access is turned off (`Server::stop` clears it).
Settings → General shows it under the switch (`terminal_access_problem`, which the page
asks when Settings opens and after the switch is saved), and Terminals start with
`HTTPDESK_UNAVAILABLE` set to it instead of the socket and token: the CLI then says
"Terminal access isn't available in this HttpDesk" and why (exit 3), rather than that
this isn't a Terminal in HttpDesk.

On Windows the socket is a named pipe, `\\.\pipe\httpdesk-<256 random bits>`, with a new
name each time it is opened (so `HTTPDESK_SOCKET` there is a pipe's name, and no folder
or stale file exists). Its security descriptor makes the user the app runs as its
owner and gives its protected access list one entry, all access for that user; it is
made with `PIPE_REJECT_REMOTE_CLIENTS`, so a client on another machine is refused; the
first instance is made with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a pipe another program
made under that name is never joined; and its handles aren't inherited by the programs
the app starts. Each connection has an instance of the pipe to itself, and the next
instance is made before a connection is served: while the app listens the pipe is
never missing, only busy for a moment, and the CLI tries a busy pipe again for up to
5 s. A pipe's read has no timeout of its own, so the 5 s a client has to send its
request are counted by looking at what has arrived (`PeekNamedPipe`) before reading.
After a reply is written the app's end stays open until the CLI has closed its own (5 s
at most), so the reply is never lost with the instance. Closing the socket waits for
the listening thread, so the pipe is gone once the connections already made have ended.
The CLI opens the pipe as a file (`std::fs`), only when the name starts with
`\\.\pipe\` (the token is never written to a file or sent to another machine), and at
identification level, so the app can't act as the caller.

**The off switch** (#332). Settings → General's "Let programs in Terminals use
HttpDesk" is `AppSettings.terminal_access` (`terminalAccess`), on by default and for
settings saved before it existed (`on_unless_false`). While it is off, `live::start`
opens no socket, so `Server::access()` is `Access::Off` and new Terminals get none of
the variables.
`save_settings` acts on a change at once: off closes the socket (`Server::stop`, which
also cancels every command waiting on the page, telling the page so: a send that is
going out doesn't carry on for a program that was turned away) and ends every open Terminal's token
(`Terminals::end_access`), so those Terminals stay without access even once it is
turned back on; on opens the socket again for Terminals started afterwards. The CLI
needs no setting of its own: with no socket it reports "not connected" (exit 3), and
`check` and `guide` work on files as they do outside HttpDesk.

**The token** (`src-tauri/src/terminals.rs`). `Terminals::start` reads how a Terminal
reaches the app (`live::Server::access`: `Socket(address)`, `Unavailable(why)` or `Off`).
With a socket it makes the Terminal a token of 256 random bits
(`httpdesk_core::live::new_token`), keeps it in the `Terminal` and nowhere else, and
gives the shell `HTTPDESK_SOCKET` (the socket's path) and `HTTPDESK_TOKEN`; unavailable,
it gives the shell `HTTPDESK_UNAVAILABLE` alone. Values of those three the app itself was
started with are never passed on. Access turned off while a Terminal starts (between
reading the access and listing the Terminal) still ends its token: `end_access` counts
switch-offs (`access_ended`, changed with the list locked), and a Terminal whose count
changed since it read the access is listed without its token (#348). A count, not a
comparison of the socket's address before and after, since a socket turned off and on
again meanwhile can come back at the same path. `Terminals::holding(token)` finds the Terminal a token was
given to, comparing every token in constant time. The token lives exactly as long as
the Terminal's entry: closing the Terminal, its shell exiting, another workspace
opening and a page reload (both close every Terminal, ADR-0012) and quitting all end
it (turning access off ends it too, by emptying it in place), with no second list to keep in step. It names its Terminal by the shell-side
Terminal id (a count over the app's life, not the tab's position). A program that
copies a token elsewhere is still that Terminal (ADR-0016, "What the boundary
protects").

**The protocol** (`crates/httpdesk-core/src/live.rs`, which the shell and the CLI both
build on). JSON lines, one request and one reply per connection:

```json
{"version":2,"token":"9f2c…","command":"status","args":{}}
{"result":{"workspace":"/work/shop","environment":"dev","production":false,"tab":{"file":"/work/shop/api/pets.http","request":"List pets"},"trusted":true}}
{"error":{"code":"not-ready","message":"HttpDesk isn't ready: its window is showing a dialog. Try again once it's closed."}}
{"pending":{"reason":"waiting-for-user","dialog":"production-confirmation","message":"HttpDesk is waiting for the user to answer the protected-environment confirmation for Create pet. …"}}
```

The shell reads at most 64 KB, within 5 seconds of the connection. It checks the
version first and alone (`Request::parse`): any line whose `version` isn't 2 (1 had no pending reply) is
answered `unknown-version` with a message that says to open a new Terminal, whatever
else it holds, so an old `httpdesk` in a Terminal that outlived an update fails
plainly. Then the token: missing, wrong or ended is `bad-token`. Only then is the
command forwarded; the shell doesn't look at its name or arguments. Paths in arguments
and results are absolute (the CLI knows the working directory, the page the workspace).
Error codes are stable kebab-case strings (`ErrorCode`; `--json` shows them) and each
has its exit code (`ErrorCode::outcome`, an `Outcome`: core owns the exit codes, the CLI uses them): 1 the send went out and failed
(`send-failed`), 2 a bad invocation (`unknown-command`, `bad-arguments`, `not-found`,
`ambiguous`, `outside-workspace`), 3 not connected or not ready (`not-connected`,
which only the CLI says, `bad-token`, `unknown-version`, `bad-request`, `not-ready`),
4 refused (`unsaved-edits`, `wrong-environment`, `already-sending`, `declined`,
`blocked`, `cancelled`, `not-sent-yet`, `no-requests`, `run-in-progress`, and any code
a CLI doesn't know). A pending reply is no error and has no code: it exits 5
(`Outcome::Pending`). Its `reason` is `waiting-for-user` (with the `dialog`),
`waiting-for-server`, or, for a Pending run, `requests-to-send`, with the rows so far in
`pending.result` (the result's shape).

**The forwarded-command message.** The shell emits the event `terminal-command`:

```json
{ "id": 7, "terminal": { "id": 2 }, "command": "status", "args": {} }
```

`id` is the shell's number for the command (a count), `terminal.id` the Terminal the
token names. The page answers by invoking `terminal_command_reply { id, reply }`, where
`reply` is `{"result":…}` or `{"error":{"code","message"}}` (with `sent` for a send
that went out and got no response: its `request`, `sentAt` and `environment`); the shell writes it to
the CLI as it is. Before that the page invokes `terminal_command_accepted { id }` as
soon as the event arrives. Commands reach the page one at a time in the order they
arrived (one forwarding thread): the next is forwarded once the page has accepted or
answered the one before. A command the page has accepted waits for its reply with no
time limit (a send can wait on the user in a dialog) and holds up nothing else. A page
that says nothing for 3 seconds isn't loaded or isn't listening: the command fails as
`not-ready`, and a late reply to it is dropped. Commands still waiting when the page
reloads (`page_loaded`) fail as `not-ready` too; those still waiting when the socket
closes are cancelled (below).

**A cancelled command** (#337). While a command waits for the page's reply, its
connection's thread looks every 200 ms (`LOOK_EVERY`) whether the program still waits
(`Connection::hung_up`: on Unix a `recv` with `MSG_PEEK | MSG_DONTWAIT` that reads
nothing more, on Windows `PeekNamedPipe` failing, so an interrupted or killed CLI is
seen without the CLI doing anything)
and whether its token still names its Terminal (`Terminals::holding`, so every way a
Terminal ends counts: closed, its shell exited, another workspace, access turned off).
When either fails the shell forgets the command (a reply the page still gives is
dropped), answers the connection `cancelled` ("The Terminal this was run in has closed,
so it was cancelled.", for a program that outlived its Terminal) and emits the event
`terminal-command-cancelled`:

```json
{ "id": 7 }
```

It goes through the forwarding thread, so it always follows the command it cancels; a
command cancelled before its turn is never forwarded (its cancellation still is, and
the page ignores an id it doesn't have). The page (`cancelTerminalCommand`) aborts the
`AbortSignal` the command was given: for a send, the dialog it waits on closes as
cancelled and a send that is going out is cancelled as the tab's Cancel button does
it. A `Connection` that can't tell (the default `hung_up`) is cancelled only by its
Terminal closing. Closing the socket (`Server::stop`: access turned off, or the app
quitting) cancels every waiting command the same way, answered `cancelled`. A reload
doesn't: its commands are answered `not-ready` and the page, which is gone, isn't told.

**A command that is let go of: a Pending send** (#360, ADR-0016 amended). A program
can stop waiting without cancelling: `httpdesk send --wait <seconds>` puts the wait in
the request's arguments (`"wait"`, `WAIT_ARGUMENT`), and the shell keeps the time, so
the CLI's one request and one reply stay as they are. The connection's thread notes
when the wait ends (from when the request arrived, as the program's own clock runs) and,
looking as above, sends `ToPage::LetGo(id)` once it has: the forwarding thread emits
the event `terminal-command-let-go` with `{ "id": 7 }`, after the command itself. The
page (`letGoOfTerminalCommand`) asks the command what it waits on (`Waited.pending`,
which `send` sets to `pendingSend`): the user, in the dialog of that tab's send
(`app.sendWaitsOn(tabId)`, read from the `send` a `DialogAsker` now carries: `trust`,
`production-confirmation`, `prompt-form` or `new-server-confirmation`), or the server
(anything else while the send is under way: going out, or about to). It answers with `terminal_command_reply` and a
`{"pending":{"reason","dialog"?,"message"}}` reply, which reaches the CLI like any
reply and ends the waiting. Nothing is cancelled and the command isn't stopped: with
its reply given, no connection watches for a hang-up or a closed Terminal on its
behalf, so neither cancels it, and `sendTab` runs to its end as for any Terminal send
(the dialog keeps its line, History its mark: both were made from the `origin` when the
send began). The reply the page gives when the send finishes is dropped by the shell.
A command that has nothing to say (its result already in, or not yet at its send)
says nothing, and its real reply follows; the shell asks once, waits for nothing on
the forwarding thread and makes up no reason, so other Terminals' commands go on
reaching the page. The CLI refuses a `--wait` over a day, and a wait too long for the
shell's clock is kept as none. A hang-up or a
closed Terminal before the wait runs out still cancels, and a command without `wait` is
never let go of. The timer is the server's and looks at no command name, so any
command can carry `wait` (`response --wait`, #363, below, uses it as `send` does). The
CLI prints `httpdesk: pending: <message>` on standard error, or the reply itself with
`--json`, and exits 5.

**The page** (`src/lib/terminalCommands.svelte.ts`, started beside the native menu in
`App.svelte`). `runTerminalCommand(message)` is the one entry: it refuses with
`not-ready` while the app is starting, has no workspace, or a modal or dialog is on
screen (`modalOpen()`, the rule `canRun` applies to a menu command, ADR-0005), asked
when the command arrives and never while it runs. One dialog isn't the window's own: a
dialog a Terminal send or Terminal run waits on (`app.dialogAskedByTerminal`). While it
is on screen the commands that only read (`READS`: `status`, `problems`, `response`,
`runner`) are answered, and the others (`send`, `open`) are still `not-ready`, with a
message saying the user is being asked about a Terminal's request or Run: they would
change the window under the question (opening another request replaces the Preview tab
the waiting send is in). One more exception (`ABOUT_THE_RUN`): while a Run is going or
asking its questions (`runnerStore.busy`), whoever started it, `run` and `runner` are
answered behind any modal, the user's own Run's dialogs included: `runner` only reads,
and `run` re-checks `busy` and is refused at once as `run-in-progress`, so neither
changes the window under the question (ADR-0005's rule holds: no command acts). It
then looks the command up in `COMMANDS`
(by name; anything else is `unknown-command`); and turns its result into
`{ result }`, or a thrown `Refusal(code, message)` into `{ error }`. A command is a
function of its arguments and its Terminal that reads and drives the store as the
window's own controls do. `status` returns the workspace root, the selected environment
(null for none) and whether it is a Production environment, the active tab's file and
request (`displayName`; null for a file view; `tab` null with nothing open) and whether
the workspace is trusted.

**The CLI** (`crates/httpdesk-cli/src/live.rs`). `Connection::open` is what "connected"
means: both variables set and the socket taking a connection. `live::call(command,
args)` sends the request and waits for the reply with no timeout; `live::finish` prints
the result (the command's own lines, or the result as JSON with `--json`) and exits 0,
or prints the error's message to standard error (with `--json`, the reply itself to
standard output, unchanged) and exits with its code. Without a connection every live
command says "HttpDesk isn't connected" and exits 3; `check` and `guide` work either
way, and only look to point at the live commands (below). The live commands are one
table, `LIVE_COMMANDS` in `main.rs`: `main` runs a command from it, `--help` lists it
under "Live commands, only in a Terminal in HttpDesk", and a test checks the guide
against that list, so a new live command is one entry there. Each reads its command
line with `live::command_line` (`--json`, `--help`, `--`, an unknown option; a command's
own options through a callback), so they all take and refuse options alike.
`status` prints `connected`, `workspace`, `environment` (with ` (protected)`), `tab`
(as a request is addressed, `<file>#<request>`, the file from the working directory)
and `trusted`, one per line; its JSON is the page's result with `"connected": true`
first.

**Addressing a request** (#333; every command that acts on a request uses it). On the
command line a request is `<file>#<request>`: the file from the working directory, the
request by its `###` name or its `# @name` (or the name the window shows for it,
`displayName`: for a request with neither, its method and URL as written, `GET
{{baseUrl}}/pets`; so `status`'s `tab` can be used as it is, and the guide says so), split at the first `#`, since a request's name
may hold one. The CLI (`address.rs`, `RequestAddress`) refuses a malformed address as a
usage error before connecting and sends `{ "file": <absolute path>, "request": <name> }`;
a command with more arguments adds them beside these. The page
(`terminalAddress.svelte.ts`: `addressedRequest`, `workspaceFile`) finds the request in
the file as the window has it, unsaved edits included, and refuses: a path outside the
workspace root (or climbing out of it with `..`) with `outside-workspace`, a file that
isn't a Request file with `bad-arguments`, a missing file or request with `not-found`
saying which, and a name more than one request answers to with `ambiguous`, listing
each by its place in the file, method and URL.

**Catching up with the disk** (#358). Before it looks anything up, `workspaceFile` has the
window read the named file from disk (`app.catchUpWithDisk`), so `send`, `response` and
`open <file>…` don't depend on the watcher having caught up with an agent's write. A
document without unsaved edits (text typed a moment ago is read first) whose disk text
differs from what it was loaded or saved as (every part of the model, which holds the
text whole, a byte order mark included: `matchesSaved`) is reloaded through the watcher's own path
(`reload`: tabs stay on their requests, the tab shows the new text). A document with
unsaved edits is left alone, and nothing is flagged, so no reload-or-keep banner comes
up on the user's behalf: `send` refuses it as `unsaved-edits`, `response` and `open` use
the window's copy. Whether a file exists is the disk's say: one that reads exists even
when the Explorer's tree doesn't list it yet (just created, or past a truncated tree's
cap), and one that doesn't is `not-found` even while the tree or a tab still shows it
(its document, without unsaved edits, is marked missing as the watcher would), so
`not-found` means only that there is no such file or request. A file gone from disk
whose tab holds unsaved edits is still the window's to address. `problems` and `status` don't catch up:
`problems` is what the window shows, which can lag the disk briefly; `check` reads it.

**`open`** shows the user something and closes nothing: `{ file, request }` focuses the
request's tab, or opens it as the Preview tab (`openRequest` with `preview`, so a kept
tab stays kept); `{ file, line }` does the same with the file view at that line
(`openFileView`); `{ panel: "problems" }` shows the Problems panel. Focus stays where
it is (most likely in the Terminal). The result is what was shown, the request by the
name the window shows; the CLI prints `opened <file>#<request>`, `opened <file>:<line>`
or `opened the Problems panel`.

**`problems`** (#334). The page waits until every edit made so far is read
(`WorkspaceProblems.current()`: an open document's edits still waiting out
`PROBLEMS_READ_DELAY_MS` are read at once, readings and a scan under way are waited
for), then lists `app.problems.list`, the panel's own list, in its order: per entry
`file` (absolute), `line`, `column` (1 for a Portability note, which has none),
`severity` (the panel's tone: a note is `warning` when Settings → Portability makes
notes warnings), `code`, `editor` (a note's) and `message`, `check --json`'s fields.
Each panel entry carries its code for this (`ProblemEntry.code`, from
`Underline.code` for the page's own checks): the parser's problem codes,
`undefined-variable`, `duplicate-name`, `missing-auth-configuration` (only the page
checks Auth configurations), and a note's construct. It is the panel's list, not
`check`'s: Undefined variables are those of the selected environment and are
warnings there, and `environments` is never given. The CLI shows each file from the
working directory as `check` does (`check::relative`, so `../a.http`), prints lines
with `report::line_of` (the same as a `Finding`'s), and exits 1 when any entry is an
error. Tests: `e2e/terminal-problems.spec.ts` (the panel's order, unsaved edits),
`tests/cli/problems.rs`.

**`send`** (#335; `src/lib/terminalSend.svelte.ts`, `crates/httpdesk-cli/src/send.rs`).
`httpdesk send [--env <name>] [--wait <seconds>] [--full] [--json] <file>#<request>` makes a **Terminal send**. The CLI
names the request as every live command does (`address.rs`) and sends
`{ "file", "request", "full" }`, and `"env"` with `--env`. The page finds the request
(`addressedRequest` in `terminalAddress.svelte.ts`, with its refusals), and refuses
before it opens or sends anything (#336) when `env` isn't the selected environment
(`wrong-environment`: `--env` is an assertion, the reason names the selected one and
says to ask the user to switch, and the selection never changes) or the request has
unsaved edits (`unsaved-edits`, `isRequestDirty` once text just typed is read:
neither the window's text nor the file's is sent). It then opens the
request as a navigation does (`openRequest` with `preview`: the tab it is open in, else
the Preview tab) and sends it with `AppStore.sendTab(tabId, origin)`. That is the one
send flow: `send(tabId)`, the user's own, is `keepTab` and then `sendTab`, so a Terminal
send differs only in not keeping the Preview tab and in carrying its origin (the
Terminal number its tab shows and its Terminal name then, `SendOrigin`, from
`Terminals.origin` by the shell-side id the command came with; both null if the window
no longer has that Terminal), which is on the tab's `RunState` and goes to the shell as
`send_request`'s `origin`. The response view shows it (`OriginMark`: the name, else
"Terminal <number>"; `src/lib/sendOrigin.ts` words the mark, its tooltip and the dialog
line alike), and History stores it with the entry (`history::Origin`, the store's
nullable `origin` column, added by its first migration: `MIGRATIONS` in core
`history.rs`, run by `user_version`; older entries have none) and shows it in the
lists and in an opened entry. `# @no-log` and the History switch apply as to any send. `sendTab` resolves with how the send ended (`SendOutcome`),
which the command turns into its reply:

```json
{"result":{
  "request":{"method":"GET","url":"https://api.example.com/pets?key=••••••••","headers":[["Authorization","••••••••"]],
             "body":null,"bodySize":0,"bodyMore":0},
  "sentAt":"2026-11-04T07:00:00.000Z","environment":"dev","timeMs":38,
  "response":{"status":200,"statusText":"OK","headers":[["content-type","application/json"]],
              "body":{"text":"{\"items\":[…","size":10000,"more":5904}},
  "tests":[{"name":"is 200","passed":true,"message":null}],"logs":[],"warnings":[],"failed":null}}
```

`sentAt` is when the page handed the send to the shell (UTC; its dialogs answered, any
token still to acquire, and the request itself read before that: a Run reads all of its
own as it starts), `environment` the one it went out with (null for none) and `timeMs`
the response's time, rounded: from the send's `SendOutcome`, so `response` gives the
send's own, whatever is selected since. `response.body.text` is the first 4096 bytes of the body as text (cut between
characters), or all of it with `full`; `size` is the body's bytes and `more` how many
`text` leaves out. A body that isn't text has `text` null and `more` equal to `size`.
`request.body` is the request's **body echo** (`SentRequest.bodyEcho`, below), cut like
the response body at 4096 bytes between characters unless `full`; `bodySize` is how many
bytes of body were sent and `bodyMore` how many bytes of the echo `body` leaves out (the
two needn't add up: a file that isn't text is one short line). Null without a body.
`failed` is null unless a response came and the send still failed: a test that failed
or a response handler that broke, with the reason. The CLI then prints the result and
exits 1; an error status alone is not a failure. A send that got no response is an
error reply with what the tab's error panel says, worded from the error masked as
History masks it (`masked_send_error`, below), never from the error the window shows,
which can quote a Secret or prompt answer in the URL; if the shell no longer holds the
masked error, the reply is the error's heading alone and says the window shows why
(#347). Its code is `send-failed` when it went out (a
network error; exit 1), `blocked` when the app stopped it before anything went out
(`BLOCKED` in `terminalSend.svelte.ts`: an unsent request or an unmatched path behind
a Request variable, a file that can't be read, a pre-request script that failed,
scripts that aren't trusted, an undefined or circular variable in the URL, an invalid
URL, a token that couldn't be had; and, checked before anything opens, the request's
text in its tab's Source view not parsing, which `sendTab` would refuse as
`invalidSource`). The others are `cancelled` when the user
cancelled it from the window or closed its tab, `declined` when the user said no to
the Prompt variables form, the production confirmation or the trust question, and
`already-sending` when the request's tab is sending already (the first send
carries on). All of these but `send-failed` exit 4, and each code is stable.

**A Terminal send's dialogs** (#337). The Prompt variables form, the production
confirmation and the trust question are the ones the user's own send shows, opened by
the same code in `sendTab`, with one more line under the message (`DialogState.asker`,
drawn by `Dialog.svelte`): "A program in Terminal 3 asked to send this request.", or
`the Terminal "agent"` when the Terminal has a Terminal name (the `origin` `send` fills from
`Terminals.origin`; the number is the one on the Terminal's tab, not the shell's id). `sendTab` makes the
line from its `origin` (`askerLine`, `src/lib/sendOrigin.ts`) and passes it with the command's `AbortSignal` as a
`SendAsker` to `askPrompts`, `askNewServer`, `confirmProductionSend` and `Trust.scriptsAllowed`, each of
which asks it for the `DialogAsker` of its own dialog (naming the tab and the dialog, for a Pending send);
`openDialog` closes such a dialog as cancelled when the signal aborts, on screen or
still queued, and `sendTab` cancels the send itself if it is already going out (only
that run: a later send in the tab is the user's). Nothing is sent and no script runs
until the user answers, and the CLI waits with no time limit unless it was given one (`--wait`, a Pending send, above). Saying no is `declined`
(exit 4) with a message naming what was declined. "Send without scripts" sends, and
the result's `warnings` carry the shell's "Sent without scripts: …" line, as they do
for every later Terminal send while that choice holds; "Trust and run" trusts the
workspace as it does for the user. The user types a Prompt variable's value; it comes
back only masked, in `request`.

`request` is the request as sent with credential headers, Secret values and prompt
answers masked as History masks them (ADR-0009), and the page never masks. Every
`send_request` from a tab, and every request of a Run, makes its `send::Attempt` note
the values to mask and keep its body and body echo whole up to History's cap, recorded or
not and whoever sends it (`Attempt::for_history`).
When a send from a tab ends, the shell keeps `history::masked_request` (the
response's request, else the one that went out) by run id until the page takes it with
`masked_sent_request` (once; a page reload drops what wasn't taken). Its body and echo
are masked whole and only then cut (`Masking::whole_then_cut`), so a masked value across
the cut leaves none of itself behind. When any send from a tab fails (not cancelled),
the shell keeps its error masked the same way (`history::masked_error`, a
`MaskedSendError` of the `SendError` shape) by run id until the page takes it with
`masked_send_error`; the page keeps it on the run as `RunState.maskedError` for
`httpdesk response`. The response is as received, and the window's own Request view and
error panel show the request and the error unmasked as they do for the user's send.

The **body echo** (`exec::BodyEcho`, built from the request's lines as
`PreparedRequest::body_echo`, carried as `SentRequest::body_echo`, cut at 64 KB like
`body_preview`; #351) is the body's text as
sent, with each File line whose file isn't text as one line naming it as written, its
mark and the bytes sent for it (`< ./agreement.pdf (227589 bytes)`). Whether a file is
text is `exec::decode_text`'s answer for the Content-Type it is sent as: the part's, in
a multipart body, else the request's as written (an implied one doesn't count), in its
charset. A body sent without one built from its lines (a token request) is echoed from
its bytes the same way, or as `[N bytes of <type>]` (`BodyEcho::of_bytes`;
`PreparedRequest::echo` gives either). An echo that names something in place of bytes
that aren't text is `binary`. The echo never carries a file's
bytes that aren't text, which `body_preview` does. The Request tab shows the echo
(#352), live and in an opened History entry, whose echo is masked; its title keeps
the size of what was sent (`bodySize`). Only an entry recorded before the echo was kept
(no `bodyEcho`) shows `body_preview` there instead. History keeps a body that is all
text (`PreparedRequest::body_is_text`: its echo isn't `binary`, the one rule) up to
its 10 MB cap in `body_preview`; one that isn't keeps its echo
alone, with no `body_preview` (#353, ADR-0009), so the store grows by the echo, not
the file.

Without `--json` the CLI prints a `sent:` line (when, the environment, the time), the
request as sent on `>` lines (its body echo, and, when that was cut,
`[N more bytes not printed (M bytes sent): …]`), the status and
response headers on `<` lines, a blank line and the body (with a note of what was cut,
or that it isn't text), then `tests:`, `log:` and `warning:` lines; a failure's reason
goes to standard error. A send that went out and got no response prints the first two,
from `error.sent`. With selectors the `sent:` line goes to standard error with the
tests, the log and the warnings.

**`response`** (#339; `response` in `src/lib/terminalSend.svelte.ts`,
`crates/httpdesk-cli/src/response.rs`). `httpdesk response [--wait <seconds>] [--full] [--json]
<file>#<request>` reads how a request's latest send went, its response if the window holds it, without
sending it or opening or changing a tab. It is addressed as `send` is and sends the same
`{ "file", "request", "full" }`; the CLI shares `send`'s option loop and printing
(`send::call`, whose `--full` hint names the command). The page finds the request's tab
and answers from its `RunState` with `sendResult`, so the result is `send`'s shape.
Responses live only on a tab's run (ADR-0006: closing the tab releases the body), so a
request with no tab has none. `request` is the masked request the page took from
the shell when the send ended, the user's or a Terminal's, kept on the run as
`RunState.sentRequest` (for one that failed, on its `SendOutcome`;
`AppStore.keepSentRequest`, which
`sendTab` calls before it records the send as ended, so `response --wait` collecting a
Pending send echoes it too) and
carried over a later cancelled send as the response is; a request a Run sent last has
the one its `run-progress` event carried (`RunItem.sentRequest`), a user's Run included.
**It reports the latest send** (#361), never an earlier response:
the Session keeps, per request (`exchangeKey` of its file and request key), how its
latest send went (`SessionStore.startSend` / `latestSend`, a `LatestSend`: `sending`, or
`sendTab`'s `SendOutcome`), recorded by `AppStore.sendTab` for every send that gets past
its own refusals, the user's and a Terminal's alike, and forgotten with the Session
(Clear Session…, another workspace). A latest send that ended without a response is
refused as `send` refused it (`endedRefusal`, shared with `send`): `declined` or
`cancelled` (exit 4) even when the tab still shows the response before it, `blocked`
(exit 4) or `send-failed` (exit 1) with its masked reason and what went out (`sent`). Otherwise `not-sent-yet`
(exit 4): the request has no latest send in this Session, or the tab's run isn't the one
the latest send left (the tab closed, or shows a response from History, not from this
run of the window). A failed test is `failed` as in `send` (exit 1).
**A latest send still under way** (#363; a Pending send, or any send going out, the
user's included) is answered at once with a pending reply (exit 5), the same one a
let-go `send` gives (`pendingSend`: its tab's dialog, or the server), or reason `other`
between the two. The command throws `StillPending` (`terminalRefusal.ts`) and the
dispatcher replies `{ "pending": … }`. With `wait` in its arguments (`response --wait
<seconds>`), it instead sets `waited.pending` and waits for the send to end (the
`LatestSend` of kind `sending` carries an `ended` promise, resolved however the send
ends), then reports the new latest send; when the server's timer runs out first, the
shell lets go of it as of a `send`, and the CLI exits 5 again. A hang-up stops only the
waiting (the reply is `cancelled`, going nowhere): the send isn't the response's to
cancel. Tests: `e2e/terminal-response.spec.ts`, the `response` tests of
`e2e/terminal-pending.spec.ts`, `tests/cli/response.rs`, the `response --wait` tests in
`terminal_access.rs`, and the fixture's "the response of …" samples, one per
latest-send state.

**Selectors** (#359; `crates/httpdesk-cli/src/select.rs`). `send` and `response` take
`--jsonpath <path>`, `--header <name>` and `--status`, repeatable and mixable. The CLI
applies them; the page is unchanged. With any selector the CLI asks for `"full": true`,
so a value past the first 4 KB is found, and evaluates JSONPath with core's
`JsonDocument::matches`, the RFC 9535 evaluation Request variables use (`first`),
copying each match from the body's own text minified (`9007199254740993`, `10.50` as
sent). It prints one line per selector in order: a single string match unquoted,
anything else compact JSON, several matches one JSON array; `--header` matches in any
case and joins a repeated header's values with `, `, as Request variables do. The `>`
and `<` lines aren't printed, the tests, log and warnings go to standard error and the
exit is unchanged (a `failed` result still exits 1, after the values). A selector that
selects nothing (no such header, no match, a body that isn't JSON or isn't text) prints
no value, names it on standard error and exits 1; with `--json` that is
`{"error":{"code":"no-match",…}}`, said by the CLI, not the page. Otherwise `--json` is
the page's reply plus `selected`: `{"selector":"jsonpath","path":…,"value":…}`,
`{"selector":"header","name":…,"value":…}`, `{"selector":"status","value":…}`. A
`--jsonpath` that isn't one (no leading `$`, not parsing) is a bad command line, before
anything is asked. Tests: `tests/cli/selectors.rs`, and the fixture's "send with
selectors".

**The guide and the hint** (#340). Connected (`Connection::open` succeeds; nothing is
sent), `httpdesk guide` prints a second build of the guide: `guide.md`'s lines between
`<!-- connected -->` and `<!-- end -->` kept and those between `<!-- not connected -->`
and `<!-- end -->` dropped, which puts in the topics `app` and `waiting` (each live command, a
Terminal send, the refusals by code, dialogs going to the user, the selected
environment being the user's) in place of "you can't send requests from here". Not
connected it prints the other build, without them. `build.rs` writes both, in parts
(`guide.rs`, `FILES` and `CONNECTED`). Connected, `check` ends its lines (not its
`--json`) with one line naming `httpdesk send`. `tests/cli/connected.rs` covers both
against the fake app, and fails when a command `--help` lists as live isn't in
those topics.

**Tests.** Two seams and one file between them (#321): `forwarded-commands.json` in the
core's fixtures holds sample forwarded messages, the page's reply to each and what the
CLI prints for it. Seam 1 (`src-tauri/src/ipc_tests/terminal_access.rs`) runs the real
`httpdesk` binary (built by the test with a nested `cargo build -p httpdesk-cli`)
against the app under the mock runtime, the test answering as the page from the
samples. Seam 2 (`e2e/terminal-commands.spec.ts`) delivers each sample message to the
page through the mock (`__mock.terminalCommand`) and expects the sample reply. The
CLI's tests serve the sample replies from a fake app (`tests/cli/fake_app.rs`). No
test runs socket → real webview → page. A Terminal send has its own tests at each:
`e2e/terminal-send.spec.ts` (the window showing it, the Preview tab staying one, the
selected environment and the Session used and changed, the reply's shape, the 4 KB cut
and `full`, the masked request, failures, cancelling, addressing),
`e2e/terminal-send-refusals.spec.ts` (unsaved edits, `env` against the selection,
already sending, and each blocked send, with nothing sent),
`e2e/terminal-dialogs.spec.ts` (each dialog naming the Terminal by number or Terminal
name, the reply for accept, decline and "Send without scripts", a cancelled command
closing its dialog or cancelling its send, and which commands are answered meanwhile),
`tests/cli/send.rs` (what the CLI asks, prints and exits with) and
`ipc_tests/terminal_send.rs` (the shell masking the request of a send, the user's own included,
its body and body echo masked whole before the cut, a multipart text field masked in the
echo beside a file part that is one line, a failed or blocked send's reason kept masked
for the page (`masked_send_error`), also for the user's own send, and none kept for a
send that got a response, and stopping one before a new server).

**Servers a Session-only value may go to** (#346, ADR-0016 as amended). `servers.rs` in
the core: every send notes the origins its remembered Prompt answers (`PromptAnswers`)
and its tokens (`AcquiredTokens`, by configuration) went to; a send whose
`SendContext::sender` is `Sender::Terminal` fails with `ExecError::NewServer` before
anything goes out when one would go to an origin it hasn't, unless that origin is the
one the user allowed for this send (`allowedServer` on `send_request`). The page asks
first (`new_server`, from the URL as it resolves before any script): the Prompt form
again, fields empty, or a token confirmation, each naming the Terminal and the host.
Covered by `crates/httpdesk-core/tests/oauth_servers.rs` (a rewritten request, a
changed `baseUrl`, a token to a new host, the user's own sends),
`ipc_tests/terminal_send.rs` and `e2e/terminal-servers.spec.ts` (the mock keeps the
rule for Prompt answers).
**`run` and `runner`** (#385–#389; `src/lib/terminalRun.svelte.ts`,
`crates/httpdesk-cli/src/run.rs`, `runner.rs`). `httpdesk run [--env] [--wait] [--json]
<target>…` sends `{ "targets": [{ "path" } | { "file", "request" }], "env"?, "wait"? }`;
the page finds each target as `send` finds a request (`addressedRequest`,
`workspaceFile`) and starts a Terminal run through `RunnerStore.runForTerminal`, the
store a user's Run goes through, with the Terminal's `origin` and the command's
`stopped` signal: its up-front dialogs carry a `DialogAsker` naming the Terminal and
which dialog it is (`run`), and an aborted signal closes them or stops the Run as Stop
does. It refuses before anything is sent: `run-in-progress` (any Run going or asking),
`wrong-environment`, `no-requests`, `unsaved-edits` (naming each), `declined`, and
`cancelled` (its program left before the Run started). It answers `{ rows, stopped }`,
one `RunRow` per request (`passed`, `failed`, `cancelled`, `not-run`; status, time,
test counts, and a failed one's reason in one line, from the masked error as `send`
gives it). The CLI prints a row per request and a summary and exits 0, 1 when a request
failed, 4 when the Run was stopped in the window (with `--json`, the rows beside an
`error` with code `cancelled`), 5 pending. `--wait` sets `waited.pending` to
`pendingRun`: the dialog the Run waits on (`app.runWaitsOn()`), or the requests still
to send with the rows so far, and the Run carries on as a Pending run.
`httpdesk runner [--wait] [--json]` reads the current Run (`RunnerStore.current`),
whoever started it, its rows each with `terminal` (`originLabel`, null for the user's);
`not-sent-yet` before any Run; a Run still going answers at once with `StillPending`, or
with `wait` once it settles (`RunnerStore.settled`). Tests: `e2e/terminal-run.spec.ts`,
`terminal-run-servers.spec.ts`, `terminal-run-history.spec.ts`,
`terminal-run-pending.spec.ts`, `terminal-runner.spec.ts`, the Run tests of
`terminal-response.spec.ts`; `tests/cli/run.rs`, `tests/cli/runner.rs`; the `run`
tests of `terminal_access.rs` (Ctrl+C without `--wait` cancelling, `--wait` running
out) and `ipc_tests/runner.rs`, `ipc_tests/history.rs`.

What a Terminal can't do (ADR-0016) is checked whole in `e2e/terminal-boundary.spec.ts`:
every command, its refusals and arguments that ask for more leave the saved settings
(trust among them), the env files and the selected environment as they were.

### Test strategy

| Layer | Tests |
|---|---|
| Format | `crates/httpdesk-core/tests/format.rs`: JetBrains, VS Code and response handler (`fixtures/handlers.http`: inline, multi-line, file, redirect) fixtures (the JetBrains one with the pre-request examples from JetBrains' docs), handler and pre-request parts, scripts added, edited and removed in place (the rest of the request kept as written), byte-identical round-trip (LF, CRLF, BOM, no final newline), mixed line endings kept as written, item/section/auth/body enablement, API key, query escaping, field safety, edge cases. `tests/round_trip.rs`: every `.http` file in the repository saves back byte for byte and parses with problems to the plain parse (well-formed ones with none), and proptests that arbitrary `.http`-shaped text (broken request lines, stray headers, unclosed `{% %}`, `#~` lines, mixed line endings, a BOM) saves back byte for byte as a file and as a single request (`parse_request` / `request_source`). `tests/parse_problems.rs`: one fixture per problem code (`fixtures/problems/<code>.http`) with its exact line, column, severity and code, and each placed in its request's source by `request_problems`, with a body file (`missing-file.http`) named at its `< path` line |
| Execution | `tests/preview.rs`: the resolved preview gives the same method, URL, headers and warnings as `prepare` (query encoding with and without `# @no-auto-encoding`, every auth kind, bodies), dynamic variables stay placeholders, a body file is never read but its implied Content-Type is shown, a request that can't be sent is shown with the reason, prompted values are shown (masked ones masked) with unanswered prompts as written, and a pre-request script is never run (the preview says so). `tests/exec.rs`, against a wiremock server (and a hand-rolled trickle server for timeouts): disabled components are never sent, auth kinds, variables, JSON/form/multipart/file bodies, redirects, idle and connect timeouts, phase timings (fresh and reused connections, redirect chains), query encoding, send errors and their kinds (refused port, `.invalid` host, self-signed and expired certificates from an rcgen test server, a server that hangs up, timeouts, unresolved variables), custom methods, binary and text responses (by the outcome's body bytes and kind; a text kind with no text is binary), content encodings (gzip, br, deflate, zstd, unsupported and undecodable bodies being binary), transferred size, the final request after 302/303/307 and cross-origin redirects, the client pool (a second send reuses the connection; a client in use or with other settings isn't shared), rate-limited download progress, cookies set on redirect hops (listed, and sent on the next hop), a reused client listing only each request's own cookies, and the Session's cookie jar: a login cookie sent on the next request to the same host and under its path only, not to another host, after it expires or once the server deletes it; a `Secure` cookie kept but not sent over plain http; `# @no-cookie-jar` neither sending nor keeping cookies; no cookie sent back without a jar; a written `Cookie` header sent instead of the jar's; concurrent sends on different pooled clients sharing one jar; and the jar listing its cookies and deleting one or all. `src/cookies.rs` unit tests cover Set-Cookie attribute parsing. `tests/tls_behind_proxy.rs` (its own binary, as it sets proxy variables): behind a CONNECT proxy a rejected certificate isn't probed directly, and NO_PROXY exempts the host |
| Scripts | `crates/httpdesk-core/tests/scripts.rs`, against a wiremock server: passing and failing `client.test`s and `client.assert`s with names and messages, a thrown value (`null`, `undefined`, a number, text, an object, an `Error` and a `TypeError`) reading the same in a test and at the top level, the `response` API (status, headers in any case, JSON and text bodies, content type), a throwing or unparseable handler keeping earlier tests and reporting its handler line, every unimplemented JetBrains API failing by name, attempts to read files, open sockets and spawn processes all failing (nothing leaks to the server, no process runs), an endless loop stopped at the 5 s limit (even when it catches) and unbounded allocation at 64 MB, both keeping the response, a handler file next to the `.http` file running and reporting its tests and errors by file and line, a missing handler file, a folder, one outside the workspace (by `..` or through a symlink, even when it doesn't exist) and no open workspace each becoming a failed test, a redirect running nothing, writing no file and warning on the send and the preview, a fresh context per handler, and `client.log` lines kept in order as text (objects as JSON, values JSON can't write as text), kept when the handler later fails, and stopped at 64 KB with one line saying so, and `script/api.json` naming exactly the API the prelude implements. `tests/pre_request_scripts.rs`, against a wiremock server, runs pre-request scripts as the shell does: `request.variables.set` values reaching the URL, a header and the body, `request.variables.get`, `request.environment.get` reading private environment values, `request.variables.set` winning over the environment, File variables and the request's own variables (Rider's order, #129), a thrown error, a syntax error, the time and memory limits, an unsupported `request.*` API each sending nothing and reporting the line counted from the first `<` line, a script file next to the `.http` file running before the request is built, and one that throws (named by file and line), is missing or is outside the workspace sending nothing, and tests and asserts in a pre-request script coming back as results; through `send::send`, a send blocked by an unsent or unmatched Request variable running no pre-request script (no `client.global.set`) and reporting the block, in an untrusted workspace too, a script still defining a name the URL uses, and cancelling a send stopping its running pre-request script, what it set before standing |
| OpenAPI | `tests/openapi.rs`: 3.0 YAML and 3.1 JSON fixtures, insta snapshots of generated files, grouping, selection, auth, env and secrets output, validation errors, external refs; the "Generate Auth configurations" choice (#276): off, an `oauth2` fixture's files, environments and warnings as before; on, an Auth configuration per `oauth2` scheme in every environment equal to `fixtures/openapi/generated-auth-configurations.json` (authorization code with PKCE and the default redirect URL where the scheme has that flow, else client credentials, the flow's URLs, the scopes its operations require), `clientId` and the `clientSecret` Secret, the reference written and read back as a Bearer header, the redirect-URL warning, and the fallbacks with their warnings (implicit- or password-only, OpenID Connect, no usable flow, a name a reference can't hold); written to a workspace as the app writes them, the core's reader (`auth::configurations` and `resolve`) accepting each one with no unsupported key once the client is filled in and reporting the missing key before, a second import keeping an edited configuration, and a generated request sent with `send::send` acquiring its token from the spec's token URL with the filled-in client. `src/lib/openapiAuthConfigurations.test.ts` checks the Environments modal's form edits each configuration of the same fixture, with a field for every key |
| Body formatting | `tests/body_format.rs`: tokens kept byte for byte (64-bit integers, `10.50`, `1e3`, `-0`, escapes, duplicate keys), nesting limit, invalid JSON, and a proptest that minify strips only insignificant whitespace and undoes pretty; Compare's text (`compare_text`): members sorted by key at every level with every token kept, key order and spacing comparing equal, array order and duplicate keys kept, XML as Pretty and other or unparseable text as it is, deep nesting on a small stack. `tests/xml_format.rs`: declaration, DOCTYPE, comments, CDATA, self-closing elements, mixed text kept as written, attributes containing `>`, minify, invalid XML. `tests/hexdump.rs`: line layout and the 64 KB preview limit. `tests/pretty_response.rs`: which responses get Pretty text (by content type, else the first character) |
| JSONPath filter | `tests/json_filter.rs`: filter selectors pick exactly the expected nodes; matched numbers, strings and escaped keys come back byte for byte; duplicate keys; exact number comparisons (19-digit ids, around 2^53, decimals and exponents); invalid expressions, bodies and too-deep bodies; the shape summary (keys merged across items, the key cap, computed once per document) |
| Session | `tests/session.rs`: a new Session remembers no prompt answers and has no cookies; answers are kept per request, added to by later answers, and forgotten per request. `tests/exec.rs`: clearing the Session forgets its cookies, prompt answers and exchanges, and keeps cookies set afterwards. `tests/request_variables.rs`, against a wiremock server: a token from a named login response sent in a later header and body (JSONPath and a case-insensitive header), the request as sent read with its full body and headers, a string match inserted raw and anything else as JSON from the first match, an unsent request and an unmatched path (missing header, non-JSON body, an XPath matching nothing) each blocking the send with its own report and nothing sent, a token from an XML login response sent by XPath, an XPath inserting an element's content as XML and any other node's value (attribute, text, a function's result, the document), `asJson.` / `asXml.` reading a body whose content type says otherwise, a JSONPath into XML or an XPath into JSON saying which the body takes, exchanges kept per file, the last sent of two same-named requests supplying the exchange, a dotted reference never falling back to a File variable while a plain one is the File variable, a `###`-only name being Undefined, the preview showing the value or the blocking error, and REST Client's documented chain in `fixtures/vscode.http` running through File variables; the Named exchanges list (by file, then name, with status and time received), removing one making its references unsent while another file's stays, and what a reference reads for its hover (unsent, its value, why it matches nothing, a long value shortened) |
| Runs | `tests/runner.rs`, against a wiremock server: a file's login (`# @name`) then a call using its token, run in order with the call authorized and the Session updated; a 404 with no tests not a failure, a failing `client.test` and a blocked send failures, and the run going on after them; Stop cancelling the request in flight with nothing sent after it, Stop ending a response handler that is running, and Stop during the delay between requests stopping at once; a send blocked by an unsent request counting as blocked, its pre-request script never run; Stop on first failure ending the run at a failing test or a blocked send; across two files, a cookie set by the first sent by the second, a Global variable set by the first file's handler used by the second, and a `{{login.response…}}` in the second blocked as unsent rather than reading the first file's `login` |
| Global variables | `tests/global_variables.rs`, through `send::send` against a wiremock server: a token login's handler stores with `client.global.set` sent as `{{token}}` by later requests in the same file and another; a set one no longer an Undefined variable; `get`, `clear` and `isEmpty` across sends, objects stored as JSON; a handler that throws keeping what it set before the throw; a pre-request script reading and setting one that its own request uses; a new Session and Clear session having none; every pair of the six places #129 measured (public and private environment, Global, a File variable, `request.variables.set`, an answered prompt) and all at once sending Rider's value (a prompt winning in HttpDesk); a request's own `@name` beating the file's and a Global; and a Global replacing a Secret not masked in the preview |
| Acquired tokens in the Session panel | `tests/oauth_held_tokens.rs`: what `auth::actions::held_tokens` lists after sends and Tests (configuration, expiry, order, the not-used-by-sends mark as values change or the configuration goes, never a token value) and that `AcquiredTokens::discard` drops one token only, so the next send acquires another. Over IPC in `ipc_tests/auth.rs`; the section itself in `e2e/session-acquired-tokens.spec.ts`; its wording in `src/lib/authStatus.test.ts`. |
| Auth configurations | `tests/oauth_client_credentials.rs` (helpers shared by the `oauth_*.rs` files in `tests/oauth/mod.rs`), `.http` text sent through `send::send` and `run::run` with a real Session against a wiremock server playing the API and the identity provider: a `Bearer {{$auth.token("api")}}` request sent with the token the `Token URL` returned, the token request a client-credentials one with HTTP Basic credentials and the `Scope`; the configuration taken from the nearest shared file defining the environment for the request's folder, and not from `$shared` or the private file; its `{{variables}}` resolved from the environment (a Secret from the private file, a shared variable, never a File variable), and an undefined one blocking the send with nothing sent to the identity provider; a second send reusing the token (with no `expires_in`, and with a long one), one inside the expiry margin replaced on the next send, a token per environment and per folder's file, and none reused after the configuration's resolved values change (a changed variable, an edited key); `Client Credentials` as `basic`, `in body` (in any case) and `none` (which needs no client ID or secret), and an unknown value reported; `Custom Request Parameters` as a string, an array, and an object with or without `Use`, those for the auth request left out; `"Acquire Automatically": false` blocking a send with nothing sent until the explicit action acquires, and again once the token expires or the configuration changes; values that came from Secrets (client ID, scope, a parameter, part of the `Token URL`) masked in the kept token request, in the error of an unanswered token request (its URL included) and in an identity provider's refusal that repeats them (JSON-escaped too), a Secret the configuration trimmed, and one in the `Token URL`'s host in a network error; the entries the Environments modal's form writes (`fixtures/auth-form-cases.json`) each giving the token request the fixture describes, and hand-written `"false"` / `" In Body "` read as the form shows them; an `expires_in` too large to count held for the Session instead of panicking; a 401 from the API returned as received with one token request and one send; an identity provider's refusal, an unanswered token request and a response with no `access_token` each blocking the send as an `auth` error (the refusal with status and body, no History entry, and the token request kept masked in the Session); a missing configuration and no environment as their own reasons, not an Undefined variable; the reference used in a query param, another header and the body, and through a File variable; History masking the token in the URL, headers and body of the very send that acquired it, holding one entry and no token text in its files, and the Session's exchanges holding only the named request; Clear session discarding the token and no file of the workspace holding one; the token request following the environment's `SSLConfiguration` and the TLS settings; a Run acquiring once, reusing the token and masking it in both exports; acquisition in a workspace that isn't trusted; a preview making no request and showing the token marked once held. Unit tests in `vars.rs` (the reference read with any quoting, the problems it reports, the preview's marks, the catalogue) and `env.rs` (an environment's Auth configurations under ADR-0004's lookup, not read from `$shared` or the private file, kept on save). `src/lib/authReference.test.ts`, `src/lib/authErrors.test.ts`. `e2e/auth-client-credentials.spec.ts`: autocomplete and the hover card for `$auth.token`, the resolved preview before and after a send acquires, and the identity provider's refusal as the send's error. **Sign-in:** `tests/oauth_sign_in.rs`, the same seam with a stand-in browser (an `OpenUrl` that asks the mock identity provider for the authorization URL and follows its redirect to the real loopback listener): the authorization URL's parameters (client ID, scope, redirect URL, `state`, S256 challenge) and the token request exchanging the code with the matching verifier, the tab's page, and the listener closed afterwards; a token reused, and an expired one meaning another sign-in; PKCE off only for `"PKCE": false`; the object form (`plain` with the given verifier, SHA-256 under both names in any case with a generated verifier, a missing method, an unknown method reported); a public client (client ID in the body, no `Authorization`, whatever `Client Credentials` says) and a client with a secret (HTTP Basic, the record masked; `in body` and `none` placing or omitting its ID and secret in the code exchange); callbacks with a wrong or missing `state` or on another path rejected while the send keeps waiting, the genuine one accepted, and nothing listening after it; the waiting observer told the host, and a cancelled send closing the listener; the timeout; three sends sharing one sign-in, one tab and one token request, which survives the first waiter being cancelled; `Redirect URL`s that aren't loopback with a port refused with the reason, `127.0.0.1` accepted, a missing one named; a port in use failing with no tab opened; the provider's error in the callback as the send's error and escaped in the page; `Custom Request Parameters` by `Use`; a Run blocked on a sign-in and using a token acquired by one. **Refresh and ID tokens (#274):** `tests/oauth_refresh.rs`, the same seam and browser: an expired token replaced by its refresh token with no browser; a refused refresh, or none held, signing in again; a rotated refresh token replacing the held one and one not repeated staying; `$auth.idToken` and `"Use ID Token": true`, the ID token kept or replaced by a refresh, and one the provider didn't return blocking the send; Force acquire ignoring both tokens; a refresh carrying the token request's custom parameters and the client where `Client Credentials` says (a public client: its ID alone); the refresh token never sent once the configuration changed; concurrent sends sharing one refresh; a Run refreshing but not signing in; ID and refresh tokens masked in History and the kept token request and gone on Clear session; a sign-in finished after Clear session leaving no token. **Problems (#268):** `tests/oauth_problems.rs`, the same seam: a reference to either token of a configuration the environment lacks, or with no environment, as its own reason in the send and in the preview; each unsupported grant and `Type` named; each missing required key (and an empty one) named, for both grants; `Type`, `Grant Type` and `Use` in any case; a `Mock` configuration sending its `Token` and `ID Token` with no token request, as written in the preview before a send and marked after, masked in History with neither in the store, `Use ID Token`, an edited `Token` used next, and one with no `Token` or no `ID Token` reported; keys not acted on as one warning on the response and in the preview, for the request that uses the configuration only, with the send going out; `$processEnv`, `$env.` and `$dotenv` in a configuration (in a URL, a key, a custom parameter, through an environment variable) refused naming the key, with nothing sent and no browser opened, while environment variables, Secrets and generated values resolve; `Redirect URL`s with a port only in their path, query or fragment refused; a broken configuration not stopping a request that uses another. Unit tests in `auth/config.rs` (the written port), `env.rs` (the notices for `$shared` and the private file, left out on save) and `vars.rs` (the catalogue with `$auth.idToken`). `src/lib/checks.test.ts`, `src/lib/codemirror/underlines.test.ts` (the missing-configuration check, its sections, fixes and underlines), `src/lib/authStatus.test.ts` (the hover card's text), `src/dev/coreMessages.test.ts`. `e2e/auth-problems.spec.ts`: the missing-configuration problem in the check strip, the Problems panel and the send error, each "Open Environments" landing on that environment's Auth configurations; another environment and none; the hover card before and after a send, never showing the token; the modal's notice. `e2e/auth-sign-in.spec.ts`: the waiting state with its host and Cancel, the send going out once signed in, and a cancelled wait recording nothing. The Auth editor (#270): command tests in `src-tauri/src/ipc_tests/auth.rs` against a local identity provider (Acquire or refresh asking it only when no token is valid, Force acquire always, the token a later send carries, the status with its expiry, per environment, not held once the configuration's resolved values change; the last token request with its status, the provider's error body and the client's credentials masked; a missing configuration and no environment as the send's reasons with nothing asked of the provider; Clear session discarding both, and no file holding the token); `src/lib/authStatus.test.ts` (the status wording, when to read it again, the token request as text) and the name completion and configurations in scope in `src/lib/authReference.test.ts` and `src/lib/vars.test.ts`; `e2e/auth-editor.spec.ts` (the Type list; a Bearer token that is one whole reference, however written, shown as OAuth 2.0 and anything else as Bearer Token, the file unchanged; choosing OAuth 2.0 with one, several and no configurations; typing a reference into the Bearer Token field and switching back to Bearer Token; a configuration the environment lacks; the Rider-and-not-VS-Code note; the status before and after each action and after a send, with nothing moving; another environment and none; the last token request, refused and given, never showing a secret or a token; the link to the Environments modal; autocomplete of names after `$auth.token(`). The editor (#272): `env.rs` unit tests for saving (the set's configurations written to the public file only, with the Secret in the private one; an edit keeping unknown keys, the rest of `Security`, non-object entries, `$shared`'s and the private file's `Security` and the key order, byte for byte when nothing changed; rename, copy and delete; the last one deleted leaving no empty `Security`; a renamed environment keeping its configurations; a folder below the root); `tests/oauth_saved_configuration.rs` (a configuration saved through `env::save_folder` as the form writes one acquires a token like a hand-written one, and a copy in another environment uses that environment's Secret, and an authorization-code configuration of a public client as the form writes it, no `Client Secret` and `"PKCE": false`, signs in and is sent with the token); `ipc_tests/folder_envs.rs` (`save_environments` with the set the page sends); `src/lib/authConfiguration.test.ts` (the key spellings against `auth/config.rs`, each field kind's reader and writer, the client-secret rule and literal detection, parameter rows round-tripping, names, copies; the authorization-code grant's keys and defaults, switching grant and back, the required and `Redirect URL` flags with each reason, the reasons and rows of a configuration shown read-only, the optional client secret); `e2e/auth-configurations.spec.ts` (each environment's configurations and the form's values; create with the secret saved as a Secret and a send then acquiring; edits making the modal unsaved, saved or discarded; the secret of a referring configuration editing its Secret; rename, delete and name checks; Copy to another environment; the literal-secret warning and Move to private file; unknown keys, hand-written values and another grant kept on save; duplicating or renaming an environment); `e2e/auth-authorization-code-form.spec.ts` (the grant picker showing only the chosen grant's fields; a public client set up in the form saved without a Client Secret or Secret, `"PKCE": false` and `Use ID Token` written, then signing in and sent; a confidential client's secret kept as a Secret; a missing `Redirect URL` flagged as required and a non-loopback one with its reason, without moving the fields below; switching grant keeping shared values and giving back the other grant's on a switch back, with only the saved grant's keys written; an unsupported grant and a `Mock` shown read-only with the reason and kept on save). The review of #266 added: in the `oauth_*.rs` files, the required-key rule with `"Client Credentials": "none"`, a non-boolean `Acquire Automatically` refused, and `TokenStatus` saying an expired token is refreshable and whether a send acquires; `src/lib/checks.test.ts`, `codemirror/underlines.test.ts` and `problemsList.test.ts` (a missing configuration reached through a variable, placed where the request uses the variable); `src/lib/authStatus.test.ts` and `authErrors.test.ts` (the wording for an expired or not-automatically-acquired token, the *Acquire token* fix); `e2e/auth-editor.spec.ts` (a refused token request of a send, and a token acquired before the API failed, showing in the Auth editor at once; *Acquire token* on a blocked send; leaving the editor cancels only a sign-in), `e2e/auth-client-credentials.spec.ts` (a reference held in an environment variable), `e2e/auth-problems.spec.ts` (the underline and Problems panel entry through a variable) and `e2e/auth-configurations.spec.ts` (the client-credentials form's required flags; the notes under the Client Secret and beside a switch replacing one another without moving a field, measured; the list's arrow keys). Test (#300): `tests/oauth_test_configuration.rs`, the same seam, `auth::actions::test` with an `EnvironmentSet` as the Environments modal holds it (the edited values asked with, variables from the edited set over the saved files' and masked, a refusal and an unusable configuration as the `TokenTest`'s error, a sign-in) and the Session after it (the token held for the values tested: replacing the saved configuration's token when they are the same, used once edits are saved and never if not, the saved configuration's token kept meanwhile; `token_status_in_set`; `Acquire Automatically` not part of the fingerprint); `src/lib/authStatus.test.ts` (`testWorkedText`); `e2e/auth-configurations.spec.ts` (Test with edits saving nothing then put to use by Save, changed back or discarded, without edits, refused, with form problems, with a sign-in and Cancel) |
| History request bodies | `tests/history_request_body.rs`, through `send::send_attempt` and `history::Pending::finish` into a store against a wiremock server (#353): a binary `< ./file` body stored as its echo line alone, no text from its bytes, the store growing by the echo and not the file; a multipart upload's echo kept with its text parts as sent and the file part as one line, a Secret and a prompt answer in a text field masked; a Secret across the echo's 64 KB cut masked before the cut; a text body, and a multipart body of text parts, still kept past 64 KB and not marked truncated. `tests/exec.rs`: `PreparedRequest::body_is_text`, true unless its echo is `binary`, for a line-built body and one echoed from its bytes. |
| Run export | `tests/run_export.rs`: a run across two files exported as JSON with every request's file, name, method, URL as sent, status, time, tests and failure reason (test, network, blocked); a Secret in a header, the URL path and query, a network error and a test name and message masked in both exports, with no response body; the JUnit export valid against Jenkins' `junit-10.xsd` (vendored in `tests/fixtures`, checked by a small validator for the subset of XML Schema it uses, which also rejects what the schema does), with a suite per file, a case per request, each failure with its reason and skipped requests that didn't run; a user's own test named "Response handler" failing as a test, a handler error as a script failure |
| Env, vars, workspace | `tests/reference_parity.rs` runs `references::reference_problems` through the cases in `tests/fixtures/reference-cases.json` (line, column and message of each Undefined variable, Circular reference and shared `# @name`), which `src/lib/referenceParity.test.ts` runs the Problems panel's list through too. Unit tests in each module. `tests/resolution_parity.rs` runs the resolver (with env files loaded from disk, including folders below the root, and named requests with their exchanges for Request variables) through the cases in `tests/fixtures/resolution-cases.json`, which `src/lib/vars.test.ts` runs the frontend resolver through too |
| IPC | `src-tauri/src/ipc_tests.rs` and `ipc_tests/` (`app_info.rs`, `auth.rs`, `bodies.rs`, `confinement.rs`, `copying.rs`, `deleting.rs`, `fetch.rs`, `folder_envs.rs`, `global_variables.rs`, `history.rs`, `history_retention.rs`, `layout.rs`, `paths.rs`, `pre_request.rs`, `preview.rs`, `problems.rs`, `renaming.rs`, `reply.rs`, `request_variables.rs`, `runner.rs`, `script_files.rs`, `scripts.rs`, `session.rs`, `source.rs`, `terminal_access.rs`, `terminal_links.rs`, `terminal_send.rs`, `terminals.rs`, `usages.rs`, `watcher.rs`, `window_state.rs`, `workspace_problems.rs`, `auth_sign_in.rs`): the real command handlers invoked with frontend-shaped JSON through Tauri's mock runtime. Covers the full open → edit → toggle → send → save → reopen slice, `preview_request` agreeing with what `send_request` sends (environment, Secret, File variables, implied Content-Type, a missing body file, an undefined host), the Session's prompt answers (`session.rs`: answers given with `answer_prompts` reach the preview and the send of that request only and are never written to disk, `forget_prompt_answers` forgets them, and opening another workspace forgets every one; a cookie set by one send is sent on the next, is never written to disk, and is gone once another workspace opens; `session_cookies` lists the jar with each cookie's attributes, a cookie deleted with `delete_cookie` isn't sent on the next request, `clear_cookies` stops all of them and keeps prompt answers, and `clear_session` forgets cookies and prompt answers; `global_variables.rs`: a token a trusted handler stores sent from another file and listed by `session_globals`, `delete_global` making it undefined again, `clear_globals`, `clear_session` and another workspace leaving none, and none ever written to disk), runs (`runner.rs`: `run_requests` reporting each request as `run-progress` events in order with each response's body kept for the viewer, and `cancel_request` stopping a run during a request that never answers, with nothing sent after it and every request reported; a finished run exported with `export_run` as JUnit and JSON holding no Secret value; with `delayMs` the requests arriving at least that far apart; with `stopOnFailure` nothing sent after a network error; the runner options surviving a restart), History (`history.rs`: a send from a tab recorded with the request as sent (`Authorization`, `Proxy-Authorization` and `Cookie` masked, and a Secret's value in the URL, a header and the body and prompt answers masked wherever they show, none of them anywhere in the store's files), the body echo an opened entry's request carries (a binary multipart part as one line naming it and its size, a Secret masked), its source text, the response as received and its tests, opened by `open_history_entry` under its own response id whose body is fetched and released; a refused connection, a timeout and a cancel recorded with the request that went out, but not a user's Run's sends (a Terminal run's are, marked with its Terminal) or sends blocked by an unsent Request variable or an untrusted script; each workspace's History kept apart, surviving reopening and a restart, in the config folder and never the workspace; a named request's entries listed after its URL changes, an unnamed one's by method and URL; the workspace's entries narrowed by status class (2xx … 5xx, or no response) and by text in the URL, method, file or name, alone, together and with a request, a page at a time; a request marked `# @no-log` sent but not recorded; the History switch on by default, nothing recorded while it's off and the switch surviving a restart; `clear_all_history` deleting every workspace's entries and their bytes from disk while an opened entry's body stays until released; `history_location` naming the store in the config folder; an entry's source text parsed back by `parse_request` into the request as written, its `{{variables}}` and credential unresolved and unmasked, for Restore request; `history_retention.rs`: a text response body over 10 MB kept cut off at 10 MB (`bodyKept: truncated`), one within it whole, a binary one over it keeping only its headers and size (`headersOnly`, nothing in the store), the request as sent keeping its body past the live preview's 64 KB up to 10 MB in the store, and an opened entry's request carrying only the live send's 64 KB preview (with the bytes sent when the kept body, masked, is longer), marked `bodyTruncated` only when the 10 MB cap cut its body off; a binary `< ./file` request body and a multipart upload with a binary part kept as their echo alone (no `bodyPreview`, the files not in the store) and opened showing it with the size sent, and an entry stored before #353, its binary body made text and no echo, opening as before; retention defaulting to 50 per request, 30 days and 200 MB, keeping each request's newest entries within its workspace, removing entries past the age limit, keeping all History under one size cap by removing the oldest entries whatever their workspace, each applied at once when lowered in settings; `delete_history_entry` and `clear_workspace_history` deleting from disk while an opened entry's body stays until released, and leaving other workspaces' History), Request variables (`request_variables.rs`: a send reading an unsent request blocked as `unsentRequest` with nothing sent, the preview saying so, the named request's exchange then read by the preview and the send, and opening another workspace forgetting every exchange; `named_exchanges`, `remove_named_exchange` and `clear_named_exchanges` (keeping prompt answers), `open_exchange` returning the response under its own id whose body outlives the tab's release, and `request_variable` reading unsent, a value and an unmatched path), Beautify saving exact numbers through `format_body`, XML through `format_body`, `hexdump` of a stored body by response id, filtering a sent response through `filter_response` and its shape summary through `response_shape`, the send reply carrying no body for text or binary responses and a body kept as received being binary in every view (`reply.rs`), fetching a body by response id as raw bytes: Raw decoded from its charset, Pretty with exact numbers, Compare's text with JSON keys sorted, a binary body's bytes, and refusals for non-JSON, unparseable and unknown ids (`fetch.rs`), bodies kept until released: the first of 25 responses still saved, filtered and opened in Pretty, and a released response or a page load dropping the body and its parsed JSON (`bodies.rs`), Copy body as text or base64, released, and with no or a failing clipboard (`copying.rs`), environments (matrix edits keeping Secrets only in the private file, and the List | Matrix choice, List by default, surviving a restart), per-directory environments (requests in sibling folders sending with their own folder's values; an environment the folder doesn't define sending with none and warning; saving a nested folder's environments leaving the root's files untouched, keeping Secrets in that folder's git-ignored private file, and not being reported by the watcher), environment settings (production, colour) surviving a restart without touching the env files, the sidebar shown by default and hidden surviving a restart (a missing or non-bool `sidebarHidden` shows it), the zoom at 100% by default and surviving a restart (a missing, non-numeric or out-of-range `zoom` is 100%), the Preview tabs switch on by default and turned off surviving a restart (a missing or non-bool `previewTabs` is on: `the_preview_tabs_switch_is_on_unless_saved_off`), response handlers and workspace trust (`scripts.rs`: a handler in an untrusted workspace refused before anything is sent, but a send blocked by an unsent request reporting that block instead, Send without scripts, a trusted workspace returning tests with the body still kept, trust surviving a restart and revoked, a page saving older settings keeping the trust, nothing written into the workspace, the response carrying what its handler logged), script files (`script_files.rs`: a handler file next to the `.http` file returning its tests, one outside the workspace a failed test with the response still sent, a missing pre-request script file blocking the send, a `>>` redirect sending, writing nothing and warning, `check_script_file` and `open_script_file` refusing a missing file or one outside the workspace and opening only a `.js` file inside it), pre-request scripts (`pre_request.rs`: refused unsent in an untrusted workspace, a trusted send carrying the header the script built from a private environment value, a failing script sending nothing and rejecting with `preRequestScript` and its line, Send without scripts naming the skipped pre-request script, and the preview never running it), Find usages (`usages.rs`: references read from disk, from open documents with unsaved edits, and in env values), Rename variable (`renaming.rs`: the env and `.http` writes keep Secrets in the private file and untouched requests byte-for-byte, and aren't reported by the watcher), the preview marking every value a Secret went into (`preview.rs`), OpenAPI generation (`folder_envs.rs` also: an import keeping the env file's Auth configurations, and writing generated ones to the shared file, with the `clientSecret` Secret in the private file, only when the choice is on), confinement, deleting, Windows paths, the file watcher (including self-write suppression, env file saves and an OpenAPI import's env writes not being reported even when writing outlasts the debounce, and reading workspace files not being reported), `send-progress` events for a trickled body, a second send reusing the connection the first left open (the client pool), `app_info` (`app_info.rs`: the version, OS and architecture, `standalone` true only in a build with the `standalone` feature (the Standalone build), and the opener's scope letting through the Documentation, Release Notes and Report an Issue links and nothing outside the project's GitHub pages) the window state saved at quit (`window_state.rs`: size, position, maximised and fullscreen, but not visibility or decorations), a request's problems (`problems.rs`: each problem code placed in its request's source by `request_problems` for a file as opened, and `body_file_exists` answering for a body file relative to the `.http` file's folder, or absolute), the Problems panel's list (`workspace_problems.rs`: every file of a fixture workspace with its problems and the lines only one of VS Code and Rider reads, by line in the file, a file in an ignored folder and HttpDesk-only lines left out; an open document read as given, as text or as a file; `file_problems` reading a file again after a body file turns up or another editor breaks it, nothing for a deleted file, and refusing a path outside the workspace), and each workspace's Layout (`layout.rs`: saved and loaded by canonical root, each workspace its own, under the config folder and never in the workspace, a damaged file loading as none), and the Source view and file view (`source.rs`: `parse_request` giving the request and its problems, every request of the sample files rendered by `request_source` parsing back to the same request, a request saved as written by `save_http_file` being its text in the file, byte for byte, `parse_file_text` giving a file and its problems, and every `.http` file in the repository round-tripping byte for byte through `parse_file_text` and `file_text`). Terminals (`terminals.rs`, against a real PTY running `/bin/sh`, or `cmd.exe` on Windows, through a test-only shell override, reading each Terminal's output through a tap on the Terminals module because the mock runtime delivers no channel message): a Terminal starts in the folder given, typed input runs, a shell that exits sends its exit code last, a closed one sends none, a start in a missing folder fails; on Unix also a resize seen by `stty size`, multi-byte output byte for byte, the `TERM` variables, the `httpdesk` CLI the app carries (a stand-in script, through a test-only override) run by name, its folder first on PATH and the rest the app's PATH, its path in `HTTPDESK_CLI` and run by that once PATH is reset, the app's own PATH unchanged, and an app without the CLI giving the app's PATH and no `HTTPDESK_CLI` (on Windows: `%HTTPDESK_CLI%` and `where httpdesk`), and under the `standalone` feature the first Terminal writing the embedded CLI beside the settings and running it, later ones reusing that copy, another version's copy replaced and one that can't be written leaving the Terminal without the command, a UTF-8 `LANG` when the app has none (unset, empty or `C`) and the user's own kept, bytes that are no text reaching the program as written, close reaping the shell (one that ignores SIGHUP too) and ending the program in its foreground, and every Terminal ended by opening another workspace, a page load and the app's exit; a program that never stops writing held back after a megabyte until the page acknowledges it, with another Terminal carrying on; a started Terminal naming its shell, and the foreground query naming `sleep` while it runs and nothing at the prompt, per Terminal, naming a pipeline's program after its first process has exited, a script run through `env` by its own name and not its interpreter's, a program that only reads a script by the program's, a retitled process by its title's first word (Linux), answering while a write to that Terminal is stuck (and another Terminal carrying on meanwhile), and failing for a Terminal that is gone; `terminals/naming.rs` has unit tests for the naming rule and for reading macOS's `KERN_PROCARGS2`, which only macOS can produce; a Terminal's links (`terminal_links.rs`): `open_terminal_link` opening `http` and `https` URLs as written and refusing `file:`, `javascript:`, app schemes and anything that only looks like a web address, with nothing opened; an OAuth sign-in (`auth_sign_in.rs`): `send_request` opening the identity provider's page through the replaceable browser, emitting `sign-in-waiting` for its run with the host and then with none, and sending with the token once the redirect reaches the loopback listener; `cancel_request` ending the wait and closing the listener; `run_requests` opening no browser and reporting the request as blocked; programs in Terminals using the app (`terminal_access.rs`, on Windows too, against the named pipe, but for the tests of the socket's folder; see "Terminals driving the app"): the real `httpdesk` binary and plain connections against the socket with the test answering as the page from the shared sample commands: a Terminal's `HTTPDESK_SOCKET` and its own `HTTPDESK_TOKEN`, a command forwarded with its Terminal's id and the page's reply returned as it is, a missing or wrong token refused, a token refused once its Terminal closes, its shell exits or another workspace opens, another protocol version told to open a new Terminal, the socket's folder closed to others, a link in its place refused, stale sockets replaced, on Windows the pipe's name random and another for each running app and each time it opens, and its owner and its access list's one entry the user the tests run as, the socket removed at quit, a page that doesn't answer or reloads failing the command as not ready, commands forwarded one at a time in order, a command cancelled in the page when its connection drops, when the CLI waiting on it is interrupted and when its Terminal closes (which answers `cancelled`), and never forwarded when its program left before its turn, and the access switch: on unless saved off and remembered, off at start meaning no socket and neither variable, turned off closing the socket at once so open Terminals' live commands aren't connected (exit 3) while `check` and `guide` still work, turned back on giving access to Terminals started afterwards only, and a Terminal started while access is turned off (and on again) left with no working token; when the socket can't be opened (a path too long) the reason in Settings (`terminal_access_problem`) and from `httpdesk status` (`HTTPDESK_UNAVAILABLE`, exit 3), and a socket folder another user made first leaving access working from a new folder of the app's own, removed at quit |
| CLI | `crates/httpdesk-cli/tests/cli/`: the built `httpdesk` program run as a process (`support.rs`: `Workspace` copies a fixture workspace to a temporary folder and gives each run an empty app config folder through `HTTPDESK_CONFIG_DIR`; `Run` is what it printed and how it exited), asserting on output and exit code only. `check.rs`: every problem code and a missing body file in the core's problem fixtures (those the Problems panel's IPC test reads) at the panel's line, column, severity, code and message, by file then line; only the files and folders given; folders the Explorer ignores and other files left out; paths relative to the working directory; with no path, the workspace the app opened that the working directory is in, else the Git repository it is in, else that folder; `--json`; exit codes 0 (clean or warnings), 1 (an error) and 2 (an unknown option or command, an unreadable path, a file that isn't a Request file); every file byte for byte unchanged. `portability.rs` (the `portability` fixture: a line only Rider reads, one only VS Code reads, one only HttpDesk reads): notes for the editors turned on in the settings and none with both off or no settings; `--portability` overriding them, and a bad list exiting 2; unreadable settings or a switch that isn't a boolean turning nothing on; the settings read from the OS's config folder without the override (Unix); `--json` carrying `severity: note` and the editor; problems before notes on one line, and notes leaving the exit code to errors. `panel.rs`: `check --json` with both editors on equal, problem for problem and note for note (file, line, column, severity, code, message, editor, in order), to what the panel gets for the same files: the core's `workspace::problems` as the `workspace_problems` command sends it as JSON, its marks shown as `shownMarks` shows them, each note at column 1 of its line (a mark is a whole line; the panel has no column for it), over the core's problem fixtures and the `portability` fixture. `guide.rs`: `guide` printing the core and exiting 0 with no app, the core listing every topic, each part under `LONGEST` bytes connected or not, `all` printing every part, an unknown topic refused naming those there are, `app` and `waiting` saying HttpDesk isn't connected outside a Terminal, the guide saying to run `httpdesk check` and that requests can't be sent from here, naming every known directive (`KNOWN_DIRECTIVES`), every dynamic variable with its arguments (`dynamic-variables.json`) and every script API entry and unsupported name (`api.json`, `prelude.js`), its `http` examples parsing with no problems, and each of their `#~` lines reading as a switched-off item (not a comment, an unrecognised line or body text that is sent). `all_environments.rs` (the `environments` fixture: env files at the root and in `billing/`, a script file): with no `--env`, a variable one environment lacks reported once naming that environment, one every environment lacks once as `in every environment`, a folder checked against its own environments plus its parents' (each from the nearest folder that defines it), run from a subfolder of a repository, the same environments as from its root, a workspace with no env files naming none and one with a single environment naming it, a Secret defined only where its private value is, Circular references grouped the same way and a duplicate `# @name` reported once, `--json` listing the environments, every file unchanged. `broken_environments.rs` (the same fixture with an environment file that isn't valid JSON): requests that don't use it checked as before, it reported once as `invalid-environment-file` at its line and column in place of the variables of the requests that use it (in the lines, by file, and in `--json`), a broken root file leaving parse problems reported, and `--env` naming an environment only a broken file may define not a bad invocation. `environments.rs` (the same fixture): `check --env` reporting each Undefined variable at its line and column as an error; a Circular reference as one, with its chain; a duplicate `# @name` on each request as a warning; a folder with its own env files checked against those, not merged with the root's, and the root's used for an environment it doesn't define; a folder that doesn't define the environment checked with none; a Secret, a name a script stores with a literal `client.global.set` (in a Request file or a script file), a name the request's pre-request script sets, a Request variable whose `# @name` exists, Prompt, File and dynamic variables all defined; an environment no folder defines exiting 2 and naming those there are; `--json` carrying `environments`; every file unchanged. `help.rs`: `--help` naming `guide` and `check` in its first lines, `check --help`, `guide --help`, `--version`. `live.rs`: against a fake app's socket, a named pipe on Windows (`fake_app.rs`), the request `status` sends, each shared sample reply as lines and as `--json`, a Production environment and a file view and no tab in `status`'s lines, "HttpDesk isn't connected" and exit 3 outside a Terminal or with the socket gone, `check` and `guide` unchanged either way, each error code's exit code and the reply printed unchanged with `--json`. `run.rs` and `runner.rs`: the targets `run` asks for (from the working directory, each once), its `--env` and `--wait`, the rows and summary each prints and `--json`, exits 0, 1, 2, 4 (a refusal, or a Run stopped in the window, `cancelled`) and 5 (a Pending run, its rows so far), and `runner` with no Run yet. `open.rs`: a request named from the working directory and split at the first `#`, a file line and `problems` sent as their arguments, malformed command lines refused with exit 2 before asking the app, the app's `ambiguous` and `outside-workspace` refusals said with exit 2, not connected outside a Terminal |
| Native menu | `src-tauri/tests/native_menu.rs`: `set_menu` builds the menu bar from the layout the page sends (checkbox items, greyed-out empty Open Recent, the Window and Help menus macOS treats specially), a click sends a `menu` event with the item's id only for the layout's own items, and `set_menu_state` greys out and ticks items by id. Its own test binary with `harness = false`: macOS builds menus on the main thread only and libtest runs tests on other threads, so it runs its tests one after another on the main thread (through `httpdesk_lib::test_support`) |
| CSP | `src-tauri/tests/csp.rs`: `tauri.conf.json`'s policy allows `blob:` for preview frames, images, media and objects and nowhere else, and no `data:` URLs |
| Capabilities | `src-tauri/tests/capabilities.rs`: the webview has no opener permission to open paths (script files are opened by the shell, after confining them) |
| Frontend | `src/lib/platform.test.ts` (OS detection, shortcut formatting and matching per OS including ⌥ dead keys and AltGr, an app shortcut as a CodeMirror key on the app's OS, dialog button order, wording), `src/lib/commands.test.ts` (which command a key runs on each OS, aliases (Zoom In's `+` keys), Linux-only keys, and the modal rule in `canRun`), `src/lib/menuLayout.test.ts` (each OS's menu bar, the shortcuts the shell gets per ADR-0005, Open Recent, item ids sent back, and the predefined items agreeing with the shell's `Predefined` enum), `src/lib/shortcutGroups.test.ts` (the Keyboard Shortcuts window's groups and rows per OS: General first, menus in order without Edit and Window, each command once, primary keys only, `keysOn` and focus notes), `src/lib/about.test.ts` (About's version line, Settings' version label with "(standalone)" in the Standalone build, and the Report an Issue URL), `src/lib/updates.test.ts` (the update check's dialog and what follows it: Install and restart, saving unsaved files first, in an installed build; Open download page, opening the release page and installing nothing, in the Standalone build, and when it can't tell which build it is; up to date and a failed check in both), `src/lib/http.test.ts` (URL ⇄ params sync, form and multipart editors, body mode / Content-Type sync, directives, field checks), `src/lib/store.test.ts` (the store against a mocked backend), `src/lib/compare.test.ts` (Compare's headers text: sorted by name, so order and case don't show), `src/lib/suggest.test.ts` (header-name suggestion matching), `src/lib/vars.test.ts` (what hovering a reference, a Prompt variable or a Global variable shows, where its Edit goes, what autocomplete offers, and a VarField's static rendering marking `{{variables}}` by state), `src/lib/problemsList.test.ts` (the Problems panel's entries by line, each file's portability summary, notes as warnings with the setting, and the toggle's count), `src/lib/checks.test.ts` (which Undefined variables a request would be sent with, in which sections, and their quick fixes; a `# @name` another request in the file shares), `src/lib/exchanges.test.ts` (what a Request variable's hover says it reads and from which exchange, and files named relative to the workspace), `src/lib/sendError.test.ts` (send error headings, hints and fix-it buttons by kind), `src/lib/headers.test.ts` (response header filter, Copy all text, well-known header explanations), `src/lib/status.test.ts` (status code explanations for the status pill's tooltip), `src/lib/jsonpath.test.ts` (filter key completion from a shape, and Copy path: the path at a caret, quoting keys for both RFC 9535 and Jayway, and the same paths from text read in pieces), `src/lib/problems.test.ts` (a request's readings and body-file answers kept for the strip), `src/lib/settled.test.ts` (a settled value, such as the Problems count, staying put while its source keeps changing and following it 300 ms after it stops), `src/lib/codemirror/http.test.ts` (the `.http` grammar: what each line of a block reads as, nested bodies and scripts, and untouched blocks' trees reused after an edit), `src/lib/codemirror/httpCompletion.test.ts` (what's offered where in `.http` text, the directives agreeing with the parser's, and what accepting an option puts in), `src/lib/codemirror/lineEndings.test.ts` (each line's own ending kept through edits in a file with mixed ones, and offsets into such text placed in the editor's document), `src/lib/codemirror/lineMarks.test.ts` (gutter markers placed on their lines and following edits), `src/lib/codemirror/outline.test.ts` (the file view's outline and the request under an offset), `src/lib/codemirror/underlines.test.ts` (where each check is underlined in the text), `src/lib/fileReader.test.ts` (a file view's text read a block at a time gives the file, problems and portability marks the core gives for the whole text, after any edit, and only the blocks an edit touched go to the core), `src/lib/codemirror/docBuilder.test.ts` (a document built from bytes in pieces is the one CodeMirror makes from the whole text, whatever the pieces split: multi-byte characters, `\r\n`, long lines; its longest line), `src/lib/codemirror/longLines.test.ts` (which bodies have lines CodeMirror draws only in part when wrapped, and which may be shown unwrapped: none of their lines over the limit), `src/lib/codemirror/findInPieces.test.ts` (Find next and previous, Mod-d and Mod-Shift-l in pieces choose what CodeMirror's commands choose, matches across pieces, regular expressions' line anchors), `src/lib/codemirror/parseSlices.test.ts` (idle deadlines capped, and the `requestIdleCallback` stand-in), `src/lib/timeSlices.test.ts` (the shared yield and slice budget), `src/dev/perfFixtures.test.ts` (the perf test's bodies: minified JSON of the size asked for, with 19-digit ids and a term only the last item has, its Pretty text as the core formats it, and the BMP image), `src/lib/envMatrix.test.ts` (the Environments matrix: gaps, cell edits, Secret per cell, unsetting a cell, stable row order, sorting by name, adding to all environments, the row filter), `src/lib/envFolders.test.ts` (per-directory environments: a file's folder, the nearest folder's set, every environment name, which folder's files a write goes to), `src/lib/envOrder.test.ts` (the Environment order: applying it to the names the files define, the full order kept for editing, a move among the names a folder shows, and where an added, duplicated or renamed name goes), `src/lib/usages.test.ts` (Find usages rows: one per field, how each field, File variable and environment value is named, nested folders), `src/lib/rename.test.ts` (Rename variable: rewriting references in every field and in env values, the name check, the preview rows, and which usages a rename in a folder covers under ADR-0004), `src/lib/extract.test.ts` (Extract to variable: the name rule, conflicts, and the destinations offered), `src/lib/cookies.test.ts` (the expiry wording of the Cookies tab and the Session panel), `src/lib/panes.test.ts` (pane defaults agree with the Rust shell's), `src/lib/history.test.ts` (History's retention defaults and 10 MB body cap agree with the Rust shell's and the core's; which entries are of one request, by their links as written, for Compare's next newer entry), `src/lib/zoom.test.ts` (the zoom levels, stepping up and down from a level or from between two, how a saved zoom is read, and the range agreeing with the Rust shell's), `src/lib/envColors.test.ts` (each environment colour's light and dark shade keeps 3:1 contrast against the top bar), `src/lib/scripts.test.ts` (a request's scripts listed from its verbatim text, and adding, editing and removing one changing only its own text), `src/lib/scriptApi.test.ts` (script completion offering the implemented `client` (`client.global` included) and `response` API, no `response` in a pre-request script, nothing unsupported, and nothing in strings or comments), `src/lib/popup/place.test.ts` (popup placement: flipping and clamping to the viewport) and `src/lib/popup/tooltip.test.ts` (a tooltip's `aria-describedby` link). Terminals: `src/lib/terminalKeys.test.ts` (where a key pressed in a focused Terminal goes on each OS, the Ctrl+` and Esc exceptions, and the Terminal's own clipboard keys), `src/lib/terminalSummary.test.ts` (what the bottom bar's Terminal slot says for none, idle, one and several running programs) and `src/lib/terminalLinks.test.ts` (which click follows a link on each OS). `src/guardrail/native-widgets.test.ts` fails on any native form widget or `title=` tooltip in the app's sources ([controls.md](controls.md)) |
| Browser | `e2e/*.spec.ts`: Playwright drives the real UI in Chromium (split over 4 CI jobs), served by Vite with the mocked backend (`src/dev/mock.ts`), which parses and renders `.http` text with the core's own parser and serializer built to WASM (`crates/httpdesk-text-wasm`, `src/dev/textCore.ts`; its calls are tested natively in `crates/httpdesk-text-wasm/tests/invoke.rs`). `e2e/perf/` is its own project (`pnpm test:perf`, its own CI job): a 50 MB JSON body and a 25 MB image, where each step of the scenario fails if the main thread ran any task over 50 ms; and a 1,000-request file typed in, where each keystroke's work (its task and the frame that paints it, from a Chrome trace) must fit in a frame, 16 ms, for every keystroke, by its median over five rounds of typing the same text, and no task may run over 50 ms but one that moves every request after one that appeared or went along, up to 100 ms (`large-file.spec.ts`). `e2e/webkit/` is a WebKit project (`pnpm test:webkit`, its own CI job) for what only the app's webview on macOS and Linux gets wrong: the file view's text scrolling by wheel and arrow keys, which `contain: strict` on its box broke in WebKit alone. `PERF_CPU_THROTTLE=2` slows the page's CPU to about CI's speed. Terminals, each spec against the mock's fake Terminal: `terminal-links.spec.ts`: ⌘-click on macOS and Ctrl-click on Windows and Linux on an http(s) URL in a Terminal opening it, a plain click or the other OS's key opening nothing, a URL wrapped over two lines opened whole, `file:` and app-scheme URLs not being links, a failure shown in a toast. `terminal.spec.ts` (the fake Terminal): the Ctrl+` cycle on each OS and the menu item, typing and echo, output kept through hiding and switching panels, the shell told the fitted size and each resize, a character split between two messages, another workspace ending the Terminal, nothing saved or restarted on reload, a shell's exit hiding the panel, a failed start saying why, a flood of output, the page acknowledging the output it has drawn, a mouse report's bytes reaching the shell intact, Ctrl+` and back showing the focus ring where focus returns, and the menu item ticked while the panel shows; `terminal-tabs.spec.ts`: Ctrl+Shift+` on each OS and View → New Terminal adding a focused tab, Next / Previous / Close Terminal from the menu and when they're enabled, a tab's click, arrow keys, × and middle-click, the last Terminal's close hiding the panel and the next show starting a fresh one, a shell's exit closing only its tab, tab names following the reported program (never on Windows), and a failed start keeping its tab; `terminal-keys.spec.ts`: on each OS the keys a focused Terminal takes (Ctrl+W, Ctrl+C, Ctrl+R, Esc, typing) and the ones that stay the app's (⌘ keys on macOS, Ctrl+Shift keys on Windows and Linux), ⌘K clearing a focused Terminal only, the Terminal's own copy, paste and select all, its context menu and each item of it, and Linux's Edit menu acting on a focused Terminal; `terminal-confirm.spec.ts`: the question before another workspace opens and before the window closes while a Terminal runs a program, naming every program once, one question together with unsaved changes, none for idle shells and none on Windows; `terminal-bottom-bar.spec.ts`: the bottom bar's Terminal slot, there with no Terminal too, counting them without moving anything, its name saying which program a Terminal runs with the panel hidden too, every Terminal asked which program it runs while there is one and none after, the count alone on Windows, its click starting a Terminal with none, showing and hiding the panel, its tone, focus ring and name; `terminal-explorer.spec.ts`: Open in Terminal on a folder and on a file, beside Terminals already open, and its place in the menu on each OS; `terminal-theme-zoom.spec.ts`: a chosen theme and the OS appearance recolouring open Terminals, hidden ones too, and zoom refitting them and telling the shell; the OpenAPI import dialog's "Generate Auth configurations" switch (`openapi-auth-configurations.spec.ts`): off by default and an import then asking for no Auth configurations, and turned on saying the reference is not for VS Code, asking for them, and showing the redirect URL to register; commands from Terminals (`terminal-commands.spec.ts`): each shared sample forwarded command answered with its sample reply, `status` for a Production environment, a Trusted workspace and a file view, not ready under a modal, an unknown command refused; the access switch (`terminal-access-332.spec.ts`): on by default in Settings → General, saved off and still off after a reload, on for settings saved without it; `terminal-run.spec.ts`, `terminal-run-servers.spec.ts`, `terminal-run-history.spec.ts`, `terminal-run-pending.spec.ts`, `terminal-runner.spec.ts`: a Terminal run in the Runner panel named after its Terminal with no tab changed, its refusals, up-front dialogs and new servers, History, Pending runs and Stop, and `runner` (see "`run` and `runner`"); `terminal-open.spec.ts`: `open` of a request that wasn't open as the Preview tab and of an open one focusing it (kept stays kept), by `# @name`, a name two requests share refused listing both, a missing file, one outside the workspace and one that isn't a Request file refused, a file view at a line, the Problems panel, and nothing to open refused |
| Release | `scripts/check-release-version.test.ts` |
| Visual | `pnpm dev` in a browser with the mocked backend (`src/dev/mock.ts`); in the three OS webviews, the [manual OS rendering check](os-checklist.md) |

### Known gaps / next steps

* Cookies can't be edited or added by hand in the Session panel (out of scope for #107).
* Renaming an Auth configuration in the Environments modal doesn't rewrite the
  `{{$auth.token("name")}}` references to it, and *Rename everywhere…* on a variable
  doesn't rewrite a reference to it inside an Auth configuration (#272).
* A `{{$auth.…}}` reference that only a File variable's or an environment variable's
  value holds, naming a configuration the environment lacks, is underlined and listed
  in the Problems panel where a request uses that variable, not at the variable's own
  definition (#268).
* The mock backend (`src/dev/mockAuth.ts`) models neither refresh tokens nor an
  `OAuth2` configuration's ID token (#274).
* Renaming an environment keeps its variables and Auth configurations but not its other
  non-scalar entries (`SSLConfiguration`, other keys of `Security`): those are kept by
  environment name.
* Scripts implement only
  `response.*`, `client.test`, `client.assert`, `client.log`, `client.global.set/get/clear/isEmpty`,
  `request.variables.set/get` and `request.environment.get` (#107).
* A Basic auth username containing `:` can't be represented (RFC 7617), so saving one is
  refused with an error, and the auth editor flags it inline.
* A description line typed as `@word` comes back as `@ word` after a save (§2).
* On macOS, a logout or shutdown (unlike ⌘Q) relies on the unsaved flag the frontend
  reports, so it isn't blocked when nothing is unsaved; a flag that never arrived would
  let it through without asking. The flag says nothing about Terminals: a logout or
  shutdown ends a program running in one without asking.
* No code signing or notarization in the release workflow (when it is added, the CLI in the macOS bundle's resources needs signing of its own: see "Signing" under "The `httpdesk` CLI").
