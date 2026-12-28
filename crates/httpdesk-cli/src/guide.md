# Writing .http files for HttpDesk

HttpDesk is a desktop HTTP client whose collection is a folder of plain `.http` files
(the JetBrains HTTP Client / VS Code REST Client format). The user edits the same files
in HttpDesk's window, and often in Rider or VS Code too, and commits them to git. So a
good edit is one that:

1. HttpDesk reads the way the user meant (the window shows the right method, params,
   headers, auth, body, and which of them are switched off).
2. Doesn't send anything different in Rider or VS Code, unless the user chose a
   construct that only one editor runs.
3. Changes only what was asked. HttpDesk writes untouched requests back byte for byte,
   and the user reviews your change as a git diff, so reformatting other requests is noise.
4. Keeps secrets out of committed files.

This guide comes from the `httpdesk` program installed with HttpDesk, so it describes
that version. Run `httpdesk check` before you finish (see "Before you finish").

<!-- not connected -->
You can't send requests from here: `httpdesk` reads files, and only the user can press
Send in HttpDesk. Say what the user should send to try your change. If they asked you
to check that an endpoint works, you can call it with `curl`, but don't claim HttpDesk
ran it.
<!-- connected -->
You're in a Terminal of the running HttpDesk, so you can also work with its window:
send a request as if the user pressed Send, run several as one Run in its Runner panel,
show them what you changed, and read what they have open. Before your first `send` or
`run`, read `httpdesk guide app` and `httpdesk guide waiting`.
<!-- end -->

## Topics

This is the core of the guide, enough for a small edit. The rest is in topics, each
printed by `httpdesk guide <topic>`. Read a topic **before** you write what it covers:

<!-- generated: topics -->

## File anatomy

```http
@baseUrl = https://api.example.com/v1
@limit = 20

### List pets
# Returns all pets, optionally filtered by status.
# @param limit: Max results. Default: 20.
# @header Accept: What the client takes back.
GET {{baseUrl}}/pets?limit={{limit}}
#~ &status=sold
Accept: application/json
#~ X-Debug: true

### Create pet
# @name createPet
POST {{baseUrl}}/pets
Content-Type: application/json
Authorization: Bearer {{token}}

{
  "name": "Rex"
}

> {%
    client.test("Created", function () {
        client.assert(response.status === 201, "Expected 201 but got " + response.status);
    });
%}
```

- **`###`** starts a request; the text after it is the request's **name** (shown in the
  explorer). Only the first request in a file may omit it. Always write one.
- **File header**: text before the first `###`. `@name = value` lines there (or
  anywhere in the file) are **File variables**, usable as `{{name}}` by every request in
  the file. A request's own `@x = …` wins over one elsewhere.
- **Description**: plain `#` (or `//`) comment lines above the request line.
- **Directives**: `# @tag value` lines above the request line. The `@` must come right
  after `#`/`//` or one space; `#   @x` is description text.
- **Request line**: `[METHOD] URL [HTTP/version]`. No whitespace in the URL outside
  `{{ }}`, or it doesn't parse. The query can continue on indented lines starting `?` or `&`.
- **Headers**: `Name: value`, one per line, directly under the request line.
- **Body**: after one blank line, up to the next `###` or a response handler.
- **Response handler**: `> {% … %}` at column 0, after the body.

## Switching things off: `#~` lines

When the user wants something turned off but kept ("disable", "turn off", "comment out
for now", "keep but don't send"), don't delete it and don't use a plain `#`. HttpDesk
writes switched-off items as `#~` comments, which Rider and VS Code ignore as comments
and HttpDesk shows as an unchecked item that one click turns back on.

A plain `#` gets it wrong both ways:

- `# X-Foo: bar` in the header area is just a comment to HttpDesk: the header vanishes
  from the window. `httpdesk check` warns about it (`commented-out-header`).
- `#` in front of each body line, after the blank line, is still the body: **it is
  still sent**. `httpdesk check` warns about it (`commented-out-body`).

| Turned off | Write it as | Where |
|---|---|---|
| Header | `#~ Name: value` | header area (between request line and blank line), where it was |
| Query param | `#~ &name=value` | header area, after the request line, not in the URL |
| Auth | the auth line with `#~ ` in front, e.g. `#~ Authorization: Bearer {{token}}` | header area |
| Whole body | every body line prefixed `#~| `, with **no blank line** before them | header area, after the headers |
| Form-urlencoded field | `#~ &name=value` (`#~ name=value` if it's the first line) | in the body, where the field was |
| Multipart part | every line of the part, its `--boundary` line included, prefixed `#~=` | header area |

A switched-off body (no blank line, so no client sends it):

```http
### Create pet (body off)
POST {{baseUrl}}/pets
Content-Type: application/json
#~| {
#~|   "name": "Rex"
#~| }
```

A switched-off auth header and form field:

```http
### Log in (no auth, remember-me off)
POST {{baseUrl}}/login
Content-Type: application/x-www-form-urlencoded
#~ Authorization: Bearer {{token}}

user={{user}}
&password={{password}}
#~ &remember=true
```

A switched-off multipart part:

```http
### Upload (description part off)
POST {{baseUrl}}/upload
Content-Type: multipart/form-data; boundary=B
#~=--B
#~=Content-Disposition: form-data; name="description"
#~=
#~=A pet photo

--B
Content-Disposition: form-data; name="file"; filename="rex.png"
Content-Type: image/png

< ./files/rex.png
--B--
```

**Whole sections.** To turn off all query params or all headers while keeping each
item's own on/off state, add `# @httpdesk-disabled query`, `… headers` or
`… query, headers` above the request line, and comment every item in that section. Each
item gets one `~` per reason it's off: an item that was on gets `#~`, one that was
already off gets `#~~`.

```http
### Search (headers section off)
# @httpdesk-disabled headers
GET {{baseUrl}}/search?q=cat
#~ Accept: application/json
#~~ X-Debug: true
```

To turn an item back on, remove its `#~ ` (or one `~`); to turn a section back on,
remove the directive and one `~` from each of its items. If you leave any item in a
"disabled" section uncommented, the file wins and the section reads as enabled.

The first form field actually sent never starts with `&` (Rider then sends an empty
body), so after switching off the first field, drop the `&` from the next one.

<!-- topic: requests | Descriptions of params and headers, auth, directives (`# @…` lines), bodies from files and uploads -->
## Descriptions of params and headers

`# @param name: text` and `# @header Name: text` lines, in the comment block above the
request line, show as help text under that param or header in HttpDesk. Both editors
ignore them. Never put them between header lines (Rider breaks there). Several lines for
one item append. A plain comment describing a param is only part of the request's
description.

## Auth

HttpDesk reads auth from the `Authorization` header; there's nothing else to write.

- Bearer: `Authorization: Bearer {{token}}`
- Basic: `Authorization: Basic {{user}} {{password}}` (both editors encode it).
  `Basic user:password` and pre-encoded base64 also read as Basic.
- API key: the header or query param itself, plus a directive naming it so HttpDesk
  shows it on the Auth tab:

  ```http
  ### Pets with an API key
  # @httpdesk-auth apikey header X-API-Key
  GET {{baseUrl}}/pets
  X-API-Key: {{apiKey}}
  ```

  For a query key: `# @httpdesk-auth apikey query api_key` and `?api_key={{apiKey}}` in the URL.
- OAuth 2.0: `Authorization: Bearer {{$auth.token("name")}}`, where `name` is an Auth
  configuration under the environment's `Security` → `Auth` in `http-client.env.json`
  (the JetBrains convention: `"Type": "OAuth2"`, `"Grant Type"`, `"Token URL"`,
  `"Client ID"`, `"Client Secret"`, `"Scope"`, …). HttpDesk acquires the token when the
  request is sent. Write the client secret as `"{{clientSecret}}"` and put its value in
  the private env file.
- Any other scheme (Digest, AWS…) is just a header.

## Directives

Above the request line, one per line. These are all the directives this version of
HttpDesk knows:

<!-- generated: directives -->

Any other `# @tag` is flagged as an unknown directive. Don't invent directives.

<!-- topic: environments | Variables, environment files, where Secrets go, dynamic variables (`{{$uuid}}`, `{{$timestamp}}`) -->
## Variables and environments

`{{name}}` resolves from, highest first: an answered `@prompt` > a pre-request script's
`request.variables.set` > File variables > Global variables (`client.global.set`) > the
selected environment > `$shared`. Values resolve recursively, so an environment's
`"baseUrl": "{{host}}/api"` works.

**Environment files** sit beside the `.http` files. `http-client.env.json` is committed:

```json
{
  "$shared": { "apiVersion": "v1" },
  "dev":     { "baseUrl": "http://localhost:8080", "token": "" },
  "staging": { "baseUrl": "https://staging.example.com", "token": "" }
}
```

`http-client.private.env.json` is git-ignored and holds the Secrets:

```json
{
  "dev":     { "token": "dev-token-here" },
  "staging": { "token": "" }
}
```

- **Secrets** (tokens, passwords, API keys, client secrets) go only in
  `http-client.private.env.json`. The public file may hold an empty `""` placeholder so
  the name shows up. A private value overrides the public one. Never put a real secret in
  a `.http` file or the public env file: they get committed. If the user pastes a secret,
  put it in the private file and reference it as `{{name}}`. Check the private file is in
  `.gitignore`; add it if not.
- **Per folder:** any folder can have its own pair of env files. For each environment
  name, a request uses the **nearest** folder that defines it (its own folder first,
  then each parent up to the workspace root), and that file supplies the whole
  environment: values are not merged across folders. So a `services/billing/` folder
  with its own `staging` must define every variable billing's requests need for staging.
- Add a new variable to **every** environment the requests are sent with, not only the
  one you were thinking of.
- Environment values are strings; numbers and booleans are written into the request as text.
- `SSLConfiguration` (client certificates, `verifyHostCertificate`) goes inside an
  environment in the same files; paths are relative to that file.

**Dynamic variables** are generated when the request is sent (or, where it says so,
read). These are all of them, with their arguments:

<!-- generated: dynamic variables -->

An offset is a number and a unit, e.g. `{{$timestamp -1 d}}` or
`{{$datetime iso8601 2 h}}`. The units are `y`, `M`, `w`, `d`, `h`, `m`, `s` and `ms`.

<!-- topic: requests -->
## Bodies from files

A **File line** is `< path` or `<@ path` at column 0, with a space or tab after `<`/`<@`.
The path is relative to the `.http` file. `< ./payload.json` sends the file's bytes as
they are; `<@ ./payload.json` also fills in `{{variables}}` inside it. `<path` (no space)
or an indented `< path` is sent as literal text. A missing file blocks the send (and
`httpdesk check` reports it).

```http
### Upload
POST {{baseUrl}}/upload
Content-Type: multipart/form-data; boundary=B

--B
Content-Disposition: form-data; name="file"; filename="item.json"
Content-Type: application/json

< ./files/item.json
--B--
```

A body line that looks like syntax (a `###` line, or a column-0 `>>`, `> {%` or
`> file.js`) ends the body. Indent it if it's really content.

<!-- topic: scripts | Using one response in a later request, tests, pre-request scripts, the script API -->
## Chaining requests and scripts

There are two ways to use one response in a later request. HttpDesk runs both, but
**each breaks in one editor**, so pick deliberately and tell the user which one you used.

**Request variables (VS Code REST Client syntax).** No script, no trust prompt. Rider
refuses to send a request containing one.

```http
### Log in
# @name login
# @no-log
POST {{baseUrl}}/login
Content-Type: application/json

{"user": "{{user}}", "password": "{{password}}"}

### Me
GET {{baseUrl}}/me
Authorization: Bearer {{login.response.body.$.token}}
```

Paths: `{{name.response.body.$.json.path}}` (JSONPath), `{{name.response.body.//xpath}}`
(XML), `{{name.response.headers.Header-Name}}`, `{{name.request.headers.Header-Name}}`,
`{{name.request.body.$.path}}`, and `{{name.response.body.*}}` for the whole body. The
named request must be in the same file and sent first; HttpDesk won't send it
automatically.

**Scripts (JetBrains syntax).** A response handler stores a value with
`client.global.set`; later requests anywhere in the workspace use it as `{{name}}`. VS
Code REST Client sends `> {% %}` as body text. Scripts run only after the user trusts the
workspace in HttpDesk, which asks the first time.

```http
### Log in
# @no-log
POST {{baseUrl}}/login
Content-Type: application/json

{"user": "{{user}}", "password": "{{password}}"}

> {%
    client.test("Logged in", function () {
        client.assert(response.status === 200, "Expected 200 but got " + response.status);
    });
    client.global.set("token", response.body.token);
%}

### Me
GET {{baseUrl}}/me
Authorization: Bearer {{token}}
```

If the user names an editor they share files with, choose the syntax that works there.
If they say nothing, prefer scripts when they also want tests; prefer Request variables
for plain chaining.

**Pre-request script**: `< {% … %}` above the request line (after the `###` and
comments), runs before the request is built; typically `request.variables.set("x", …)`.
VS Code breaks on it.

```http
### Order with a fresh id
< {%
    request.variables.set("orderId", "ord-" + Date.now());
%}
POST {{baseUrl}}/orders/{{orderId}}
```

**Script API.** Scripts run in a sandbox (QuickJS, ES2023, 5 s, 64 MB): no `require`,
`fetch`, timers, filesystem or network. `response.*` exists only in a response handler,
`request.*` only in a pre-request script. Only these exist:

<!-- generated: script api -->

A throw in a response handler becomes a failed test (the response is still shown); in a
pre-request script it blocks the send.

Assert messages should say what was expected and what came back, because that message is
all the user sees in the Runner.

<!-- topic: core -->
## Editing an existing file

- Read the whole file first. Match its style: its `###` names, its comment style (`#`
  vs `//`), its blank lines, its line endings (CRLF stays CRLF).
- Change only the requests you were asked about. Don't re-indent JSON bodies, reorder
  headers, rename requests or add `###` names to requests you aren't touching.
- Preserve `#~`, `#~~`, `#~|`, `#~=` lines and `# @httpdesk-…` directives you don't
  understand the purpose of: they're the user's switched-off items, not dead code.
- Don't rename a `# @name`: Request variables in the file refer to it. If you must,
  update every `{{oldName.response…}}` too.
- New request names should be short and say what the request does ("Create pet",
  "List orders by customer"), since they're what the explorer shows.
- Put `# @no-log` on requests that carry credentials, so HttpDesk's History doesn't
  record them.

<!-- connected -->
<!-- topic: app | The live commands: `status`, `send`, `run`, `runner`, `response` (and its selectors), `open`, `problems` -->
## Using the open app

This Terminal is in HttpDesk, and its window answers `httpdesk`'s live commands. They
act on the window the user is looking at, through its own rules: everything you do
there shows in the window, and the user stays in charge of it. Outside a Terminal in
HttpDesk (or with Settings → General → "Let programs in Terminals use HttpDesk" off)
they fail with "HttpDesk isn't connected" and exit 3; `check` and `guide` always work.
When the setting is on but HttpDesk couldn't open its socket, they fail with "Terminal
access isn't available" and the reason, exit 3 too.

Name a request as `<file>#<request>`: the file from the working directory, the request
by its `###` name or its `# @name` (`api/pets.http#Create pet`; quote it in the shell).
A request with neither is named as the window shows it, by its method and URL as
written (`api/pets.http#GET {{baseUrl}}/pets`), which is how `status` prints it too.
A name that more than one request in the file has is an error listing them: rename one.
Every live command takes `--json` and `--help`.

Use `run` whenever you send more than one request as one step: a script, a sequence
that depends on the Session (log in, then call what needs the login), or checking a
file or folder. The user then sees them together in the Runner panel, one row each,
and you get one row each back. Use `send` for a single request, including sending one
request again and again while you fix it. To run requests from different files
together, name them as `<file>#<request>` targets rather than write a throwaway
`.http` file.

- `httpdesk status`: whether the window is connected, its workspace, the selected
  environment (and whether it is a Production environment), the active tab's file and
  request, and whether the workspace is trusted. Run it first: when access isn't
  available (HttpDesk couldn't open its socket), it says so, and why.
- `httpdesk send <file>#<request>`: sends the request from the window, as if the user
  had pressed Send. This is a **Terminal send**: it uses the environment the user
  selected and the window's Session (the login, cookies and Global variables they
  already have, and earlier responses for Request variables), runs the request's
  scripts, shows in the window and goes into History marked with this Terminal. A
  request that isn't open opens in the Preview tab. It prints when it was sent, with
  which environment and how long the response took (`sent:`), the request as sent
  (`>` lines, Secrets and prompt answers masked, a body file that isn't text as one
  line naming it and its size, the first 4 KB of the body), the status and headers
  (`<` lines), the first 4 KB of the body, the test results and what the scripts
  logged; `--full` prints both bodies whole. An error status (404, 500) is still a
  response: exit 0. A send that fails or is blocked says why, with Secrets and prompt
  answers masked too.
- `httpdesk run <target>…`: runs requests from the window as one **Terminal run**: a
  Run in its Runner panel, named after this Terminal, with the Session carried from
  each request to the next. A target is a file (its requests in file order), a folder
  (every request under it, in explorer order) or `<file>#<request>`; targets run in
  the order given, and a request named twice is sent once, at its first place
  (`httpdesk run api/login.http#Log in api/pets.http`). It opens and changes no tab,
  and uses the selected environment and the user's Runner options (the delay, stop on
  failure). It asks up front what the user's own Run asks (Prompt values, Production,
  trust, new servers: see `httpdesk guide waiting`), each dialog naming this Terminal. Like a Terminal
  send, a Terminal run's sends go into History marked with this Terminal. It prints
  one row per request: its state (`passed`, `failed`, `cancelled`, `not run`), status,
  time, test results and, for one that failed, why in one line; then a summary. No
  bodies: `httpdesk response <file>#<request>` prints what the Run got for a request.
  Exit 0 when every request passed,
  1 when any failed (a network error, a script error, a failed test, a blocked send;
  an error status alone passes), 4 when the user stopped the Run in the window (code
  `cancelled` in `--json`, beside the rows).
  Interrupting `run` (Ctrl+C) stops the Run, as the Runner panel's Stop button does;
  pass `run --wait <seconds>` to stop waiting without stopping it (a Pending run: see `httpdesk guide waiting`).
- `httpdesk runner`: the current Run, the one the window's Runner panel shows, whoever
  started it (you, another Terminal, or the user). It prints `run`'s rows, each saying
  which Terminal started the Run (`from: the user` when none did), and exits as `run`
  does (0, 1, 4 when it was stopped). A Run still going exits 5 at once, with the rows
  so far and what it waits on. It sends nothing and opens or changes no tab. With no
  Run since the window opened the workspace it says so (`not-sent-yet`). With `--json`
  each row has `terminal` (null for the user's Run).
- `httpdesk response <file>#<request>`: how the request's latest send went, whoever
  made it (you, the user, or a Run either started), never an earlier response. Its
  response is printed as `send` prints it (`--full` too); a latest send that was
  declined, cancelled, failed or blocked is reported with the code and exit `send`
  gave it, and one still going (a Pending send, or a Run still sending it) exits 5
  with what it waits on, as `send --wait` did. It answers at once, sends nothing and
  opens or changes no tab. Its `sent:` line says when that was and with which
  environment, and its `>` lines what went out, whoever sent it (also when it failed on
  the way). To know whether your last edit was in it, compare the `>` lines with the
  file, not the time: a Run reads its requests when it starts, and a send its request
  before its dialogs, so an edit made meanwhile isn't in it. A
  request a Run sent last reports what the Run got for it while the Runner panel still
  shows that Run; otherwise responses live on the request's tab. So a request with no
  tab, or not sent since the window opened, says "not sent yet".
- Selectors, on `send` and `response`: `--jsonpath <path>`, `--header <name>` and
  `--status` print only those values, one line each in the order given, from the
  whole body (not just its first 4 KB). Read the one field or header you need this
  way rather than the whole response. JSONPath is the syntax of Request variables'
  `{{name.response.body.$.path}}`; a string prints without quotes, anything else as
  compact JSON, several matches as one JSON array. `--header` matches the name in any
  case. The `>`/`<` lines aren't printed; test results and the log go to standard
  error, and the exit status stays (a failed test still exits 1, after the values).
  A selector that matches nothing, or `--jsonpath` on a body that isn't JSON, prints
  no value, names the selector on standard error and exits 1, code `no-match`.
  `--json` adds `selected`: each selector with its value.
- `httpdesk open <file>#<request>`, `httpdesk open <file>:<line>`, `httpdesk open problems`:
  show the user a request's tab, a file at a line, or the Problems panel. It never
  closes anything. Use it to point at what you changed or what you're asking about.
- `httpdesk problems`: what the window's Problems panel lists, in `check`'s format, with
  the user's unsaved edits. It shows the window, which can lag the disk for a moment
  after you write a file; `check` reads the files on disk, so use it for files you just
  wrote.

`send`, `response` and `open <file>…` read the file they name from disk first: a request
you just edited is used as it is on disk, and a file you just created is found. A tab
with unsaved edits is the user's and is left as it is: `send` refuses it
(`unsaved-edits`), and `response` and `open` use the window's copy.

<!-- topic: waiting | The user's dialogs, `--wait` and collecting what is still going, refusals and their codes, exit codes -->
## Dialogs, waiting and refusals

What isn't yours to change: the selected environment, the Runner options, trust and
settings are the user's, and no command changes them. `send --env <name>` doesn't
select `<name>`: it sends only if `<name>` is already selected, and is refused
otherwise, naming the one that is. Ask the user to switch, then send again.

Dialogs go to the user. When a send needs them (the workspace isn't trusted and the
request has scripts, a Production environment is selected, or the request has a
`@prompt` variable), the window shows its usual dialog with a line naming this
Terminal, and `send` waits, with no timeout, until they answer. Tell the user what you
sent and why, since they're the one being asked. A prompt answer never comes back to
you unmasked. Interrupting `send` (Ctrl+C) closes the dialog and cancels the send.

Your harness probably stops a command after a minute or two, and a `send` it stops is
an interrupted one: the dialog closes while the user may be typing in it, and the send
is cancelled. So pass `send --wait <seconds>`, shorter than your harness's time limit.
When that time runs out before the send finishes, `send` exits 5 and its last line
says what the send waits on: the user, in a dialog it names, or the server, which
hasn't replied. Nothing is cancelled: the send is now a **Pending send**, which carries
on in the window and is the user's to finish or cancel, even after this Terminal
closes. Tell the user what is waiting for them, and don't send it again meanwhile
(that is refused as `already-sending`). With `--json` the reason is `pending.reason`:
`waiting-for-user` (with `pending.dialog`: `trust`, `production-confirmation`,
`prompt-form` or `new-server-confirmation`) or `waiting-for-server`.

`run --wait <seconds>` works the same way. When the time runs out before the Run
finishes, `run` prints the rows so far, exits 5 and its last line says what the Run
waits on: the user, in one of its up-front dialogs (which stays open, with whatever
they typed), or requests still to send. Nothing is stopped: the Run is now a
**Pending run**, which carries on in the window's Runner panel and is the user's to let
finish or stop, even after this Terminal closes. Don't start another Run meanwhile
(that is refused as `run-in-progress`). With `--json` the reason is `waiting-for-user`
(with `pending.dialog`) or `requests-to-send`, with the rows so far in
`pending.result.rows`.

To collect a Pending send's result, run `httpdesk response --wait <seconds>
<file>#<request>`, again shorter than your harness's time limit: it waits for the send
to finish, then prints its response, or why it got none, as `response` does. If the
time runs out first, it exits 5 again with what the send still waits on; nothing is
cancelled, so run it again once the user has answered. Without `--wait`, `response`
answers at once. To collect a Pending run's rows, run `httpdesk runner --wait
<seconds>` the same way: it waits for the Run to end, then prints its rows; if the time
runs out first it exits 5 again, stopping nothing.

A prompt answer or an acquired token goes only to servers it has already been sent to.
If the request now goes to another host (its URL or `{{baseUrl}}` changed), the user is
asked again before anything is sent: the Prompt form, typed anew, or a confirmation
for the token. Re-sending to the same server asks nothing new. A Terminal run checks
every request it will send the same way, and the user is asked again before the Run
starts, in its one Prompt form (an empty field for each answer, naming its new host)
and one confirmation listing each token and its new host. A request whose new server
only appears during the Run (after a pre-request script, say) fails as a blocked send,
and nothing goes to that server; the Run never stops to ask.

A refused send sends nothing and exits 4, with a reason and a stable code in `--json`
(`error.code`):

- `unsaved-edits`: the request's tab has edits the user hasn't saved. Ask them to save
  or discard them; don't overwrite their file.
- `wrong-environment`: `--env` names an environment that isn't selected.
- `already-sending`: the request is still sending. Wait for that send.
- `blocked`: the window wouldn't send it, and says why: a Request variable whose request
  hasn't been sent yet (send that one first), a missing body file, a pre-request
  script that fails, the request's text in its tab not parsing (ask the user to fix or
  discard it).
- `declined`: the user said no in a dialog. Don't send it again unless they ask.
- `cancelled`: the send was cancelled in the window, or the Run stopped there.
- `not-sent-yet`: `response` of a request with no response, or `runner` with no Run yet.

`run` is refused before anything is sent with the same codes (a request in it with
unsaved edits is `unsaved-edits`, naming each one; a cancelled dialog is `declined`;
`--env` is `wrong-environment`; a target or request that isn't there is `not-found`,
exit 2), and also:

- `no-requests`: the targets add up to no requests.
- `run-in-progress`: a Run is in progress or its dialogs are open, whoever started it.
  Wait for it to end; don't stop the user's Run.

Exit 1 means the request went out and failed: a network error, an error in the
response handler, or a failed test; the reason is on the last line. Exit 2 is a bad command line, or no such
file or request (`not-found`): check the path and the request's name. Exit 3 is not connected, access not available, or the window isn't ready (loading, or showing a
dialog of its own): wait and try again, or ask the user. While a dialog your `send` is
waiting on is open, `send` and `open` aren't ready either (they would change the window
under the user's question); `status`, `problems`, `response` and `runner` still answer.
While a Run's dialogs are open, whoever started it, `runner` answers with what it waits
on and `run` is refused as `run-in-progress`. Exit 5 is
a Pending send: `send --wait` or `response --wait` stopped waiting (or `response` found
the send still going), and the send carries on in the window; or a Pending run: `run
--wait` stopped waiting (or `runner` found the Run still going), and the Run carries
on in the window.

<!-- end -->
<!-- topic: core -->
## Before you finish

Run `httpdesk check` on the files and folders you changed (`httpdesk check` with no path
checks the whole workspace). It reports what HttpDesk's Problems panel would show, one
line per problem (`--json` for JSON), and exits 1 when there are errors. It resolves
each request's variables with every environment its folder has and names the ones a
variable is missing from (`{{host}} is undefined in environment staging`): add it
there too. `--env dev` checks with that environment only. Fix every error, and every
warning you caused. A note (`note[rider]`, `note[vscode]`) marks a line that
editor reads differently; notes show for the editors the user turned on in HttpDesk's
settings, or for those you name with `--portability rider,vscode`. If the user shares
the files with that editor, tell them. Then re-read every file you changed and check:

- Each request has `###` + a name, a request line with no stray whitespace in the URL,
  headers directly under it, and exactly one blank line before any body.
- Every `{{name}}` is defined: a File variable, an env file variable (in each
  environment the user uses), a `@prompt`, a Global set by an earlier script, a dynamic
  `$` variable, or a `# @name` request in the same file.
- No secret values in `.http` files or `http-client.env.json`.
- Switched-off items use `#~` forms, not deleted lines or plain `#`.
- Env files are valid JSON (no comments, no trailing commas).
- If you used Request variables or scripts, you told the user which editor that breaks in.
<!-- not connected -->
- You told the user what to send to try your change: you can't send requests from here.
<!-- connected -->
- You tried your change with `httpdesk send` where a send is safe to repeat, and told
  the user what you sent; or you told them what to send when it isn't.
<!-- end -->
