# HttpDesk

A Postman-style desktop HTTP client whose requests live in plain, portable
**`.http` files** (JetBrains HTTP Client / VS Code REST Client format).

- Point it at any folder; your `.http` files *are* the collection. No import, no database.
- Edit requests graphically: method, URL, params, headers, auth, body, settings.
- **Enable/disable any component** (individual params and headers, or whole
  sections: auth, body). Disabled parts stay in the file as comments, so other
  tools ignore them and HttpDesk restores them exactly.
- Generate requests from **OpenAPI 3.0/3.1** (JSON/YAML, file or URL).
- Environments via `http-client.env.json`; secrets go to
  `http-client.private.env.json`, which is git-ignored automatically.
- **OAuth 2.0** tokens acquired for you from the JetBrains `Security.Auth`
  configurations in the environment file (`{{$auth.token("name")}}`).
- Requests run in Rust (reqwest), never on the UI thread.

Built with Tauri 2, Rust and Svelte 5. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
for the design: parsing strategy, data model, disabled-component encoding,
OpenAPI mapping, sync, and known limitations.

## Install

Download the installer for your platform from the
[latest release](https://github.com/jrmitch120/http-desk/releases/latest):

| Platform | File |
|---|---|
| macOS (Apple Silicon) | `HttpDesk_<version>_aarch64.dmg` |
| macOS (Intel) | `HttpDesk_<version>_x64.dmg` |
| Windows | `HttpDesk_<version>_x64-setup.exe` or `.msi` |
| Windows, no installer | `HttpDesk_<version>_x64-standalone.exe` |
| Linux | `.AppImage`, `.deb` or `.rpm` |

The installers aren't code-signed yet, so Windows and macOS warn you the first
time you open the app. Updates installed from inside the app don't show the warning.

**Windows:** if you see *"Windows protected your PC"*, click **More info**, then
**Run anyway**.

**Windows, no installer:** the Standalone build (`-standalone.exe`) is a single
program file: download it and run it, nothing gets installed. It shares settings
with an installed HttpDesk on the same PC. When a newer version is out it tells
you and links to its release page; download the new file yourself, since it
never installs updates. It needs the WebView2 runtime, which is built into
Windows 11 and on nearly all Windows 10 PCs.

**macOS:** drag HttpDesk to Applications and open it. If macOS says Apple
*"could not verify"* the app, open **System Settings → Privacy & Security**,
scroll down, and click **Open Anyway**. If it says the app *"is damaged and
can't be opened"*, that's the same check: run this once, then open it again:

```sh
xattr -dr com.apple.quarantine /Applications/HttpDesk.app
```

The same command also clears the check for the `httpdesk` command the app puts in its
Terminals, if macOS blocks it there.

## What a saved request looks like

```http
### List pets
# Returns all pets, optionally filtered.
# @param limit: Max results. Default: 20.
GET {{baseUrl}}/pets?limit=20
#~ &status=sold
Authorization: Bearer {{token}}
Accept: application/json
#~ X-Debug: true
```

`#~` marks something you switched off in HttpDesk. `# @param` / `# @header` lines
hold the descriptions shown under each param and header (click one to edit it;
the OpenAPI importer can fill them in). JetBrains and VS Code ignore both.
Requests you don't edit are saved byte-for-byte as they were.

## Using it

| Action | How |
|---|---|
| Open a workspace | Welcome screen → *Open folder…* (the last workspace reopens on start) |
| New file / folder / request | The `+` beside the Explorer's search box, right-click menus, or `+` next to a file |
| New request | `⌘/Ctrl T` (in the current tab's file; a new file if no tab is open) |
| A new request's authorization and headers | A request added to a file starts with the authorization the file's other authorized requests all have, turned on, written into it as an ordinary `Authorization` line; in an empty file, or one whose requests disagree, it starts with No Auth. It also starts with each header every other request of the file has, turned on, with the same value, when the file has at least two other requests; `Content-Type`, `Content-Length` and `Content-Encoding` are never taken. Each section it took says *Taken from the other requests in this file* until you edit or save the request. *Settings → Requests → New requests take the file's shared authorization and headers* turns this off. Duplicate copies its request as it is |
| Send | **Send** button, `Enter` in the URL bar, or `⌘/Ctrl Enter` |
| Save / save all | `⌘/Ctrl S` / `⌘/Ctrl ⇧ S` |
| Close tab / close window | `⌘/Ctrl W` / `⌘/Ctrl ⇧ W` (unsaved edits are asked about first) |
| Search requests | `⌘/Ctrl P` or `⌘/Ctrl K` (shows the sidebar if it's hidden) |
| Focus the Explorer / History | `⌘/Ctrl ⇧ E` / `⌘/Ctrl ⇧ H`, or *View → Focus Explorer / Focus History*; shows the sidebar on that view and puts focus on its list, then arrow keys move |
| Hide / show the sidebar | `⌘/Ctrl B`, *View → Show Sidebar*, or the sidebar icon in the top bar; it comes back at the width it had, and stays hidden after a restart |
| Zoom in / out / actual size | `⌘/Ctrl =` (or `+`) / `⌘/Ctrl -` / `⌘/Ctrl 0`, or *View → Zoom In / Zoom Out / Actual Size*; 50% to 150%, kept after a restart |
| Find usages of a variable | Hover a `{{variable}}` → *Find usages*, or a variable's menu in the Environments modal (List or Matrix); results open in the explorer (shown if it's hidden) |
| Rename a variable | A variable's menu in the Environments modal (List or Matrix) → *Rename everywhere…*; renames it in every environment and, optionally, every `{{reference}}` (files with unsaved edits stay unsaved). Once you type a new name, it lists the files to update; each opens to the requests that change in it |
| Set authorization on many requests | Right-click a Request file, a folder (every request in it and the folders below it, files that aren't open included), a request, or a request of a selection (`⌘/Ctrl`-click or Shift-click; across files) in the Explorer → *Set authorization…* (its title names what it acts on: "Set authorization · api/ and below"): the Authorization editor, every type, with none chosen yet ("Choose…"); once you choose one, a summary of what will change appears below it: one line per group of requests (those that get it, those that have another one, replaced unless you untick *Replace* on that line, and those that already have it, left untouched), with empty groups left out, and a total above them only when several groups change ("7 requests in 3 files will change."); a single line that changes names the files itself ("5 requests in 3 files"). Click a line's count to see its requests, by file. A file with unsaved edits gets a line saying it stays unsaved. *OAuth 2.0* offers the Auth configurations of every env file involved; requests whose env file has no configuration of that name in any environment get a warning line, one per env file, each left out unless you tick its *Set anyway*. *No Auth* removes the authorization from every request that has any, turned off or hand-written (`Authorization: Digest …`) included, and leaves the others alone; it has no *Replace*. The button says what it will do ("Set on 3 requests", "Remove from 15 requests"), "Nothing to change", or what to do first ("Choose a type", "Choose an Auth configuration"); `⌘/Ctrl Enter`, or Enter in a field, applies it. Each request ends with exactly one authorization, written as its own lines; nothing else in the files changes. If a file's text doesn't parse, nothing is changed. Files without unsaved edits are saved at once; one with unsaved edits gets the change and stays unsaved, and so does one that can't be saved (the closing message names both; its *Show files* opens the changed requests in the Explorer, selected). There is no undo: use version control |
| Set a header on many requests | Right-click a Request file, a folder, a request or a request of a selection in the Explorer → *Set header…*: choose *Set* or *Remove* and a header name (suggested as you type; any case matches, and an existing line keeps its own casing). *Set* takes a value (`{{variable}}` completion from every file involved) and adds the header after the last header where it is missing; a request with a different value, the header turned off, the header more than once or its Headers section turned off is replaced unless you untick *Replace*, and ends with exactly one line of it, turned on (its Headers section too), where the first one was. *Remove* takes every line of the header, turned on or off, from every request that has it; it has no *Replace*. `Authorization` is refused, and so is a header a request's API Key auth is sent in: use *Set authorization…*. Counts, saving, refusal when a file's text doesn't parse and no undo are as for *Set authorization…*; only that header's lines change |
| Switch environment | Top-right selector, or `⌘⌥E` (macOS) / `Ctrl Alt E` (Windows, Linux), then type to filter and `Enter`; the window title names the active one |
| Edit environments | Layers icon next to the selector, or `⌘/Ctrl E` |
| Edit Auth configurations | In the Environments modal's List view, pick an environment → *Auth configurations*: create (name and grant type), rename, delete or *Copy to another environment*, fill in the form, and *Test* it from its header (see [OAuth 2.0](#oauth-20)) |
| Rename an Auth configuration | Its *Rename* button in the Environments modal's *Auth configurations*; renames it in every environment of that folder's env file that has it, saved at once, and, optionally, every `$auth.token("name")` and `$auth.idToken("name")` reference in the requests that get it from that env file (files with unsaved edits stay unsaved) |
| Extract to variable | Select text in the URL bar or a value field, then right-click → *Extract to variable…* or `⌘⌥V` (macOS) / `Ctrl Alt V` (Windows, Linux); name it and pick File variable, the selected environment or all environments |
| Settings | *HttpDesk → Settings…* on macOS, *File → Settings…* on Windows and Linux, or `⌘/Ctrl ,` |
| Import OpenAPI | Top bar → *Import OpenAPI* |
| See the `.http` text | `.http` button above the URL bar |
| Move files | Drag and drop in the explorer |
| Reorder requests | Drag a request within its file in the explorer, or `Alt ↑` / `Alt ↓` on it; several selected requests of the file move together |

If a file changes on disk, HttpDesk reloads it. If you have unsaved edits to that
file, it asks whether to reload or keep your version.

Try it with `examples/demo`: open the folder, pick the `petstore` environment
(top right), and send. Its requests go to the public
[Swagger Petstore](https://petstore3.swagger.io) and `httpbin.org`, so no account
or token is needed. To try the importer, use `examples/petstore-openapi.yaml`.

## The `httpdesk` command

Every Terminal in HttpDesk has an `httpdesk` command, for you and for an agent (Claude
Code, Codex, …) working beside your collection. It reads the files alone; the app
doesn't take part.

- `httpdesk check [path…]` reports what the Problems panel would show for those files
  or folders, or for the whole workspace when none is given (Portability notes too, for
  the editors turned on in *Settings → Portability*): one line per problem
  (`file:line:col: severity code: message`), or JSON with `--json`. It exits 1 when there
  is an error, so an agent can check its own work before saying it's done.
- `httpdesk guide` prints HttpDesk's `.http` syntax for agents, a core and topics it lists
  (`httpdesk guide scripts`), each short enough for an agent to read whole: switching things off
  with `#~`, descriptions, auth, variables and environments, chaining, scripts. Tell an
  agent to read it before it edits `.http` files.
- `httpdesk --help` lists the commands, including the live ones (`status`, `send`,
  `response`, `open`, `problems`), which work only in a Terminal in HttpDesk, with its window. There
  `httpdesk guide` explains them and `httpdesk check` ends by naming `send`.
  `send` and `response` take `--jsonpath <path>`, `--header <name>` and `--status` to
  print just those values, one line each, so an agent reads one field, not the whole
  response.
- `httpdesk send <file>#<request>` waits until the send finishes, however long you take
  to answer its dialog; stopping it (Ctrl+C) cancels the send. With `--wait <seconds>`
  it stops waiting after that long without cancelling: it exits 5, saying whether the
  send waits on you (and in which dialog) or on the server, and the send carries on in
  the window as a Pending send, yours to finish or cancel, even if its Terminal closes.
  Agents should pass a `--wait` shorter than their own command time limit.
- `httpdesk response <file>#<request>` reports the request's latest send, never an older
  response: while it is still going it exits 5 at once, saying what it waits on, and
  `response --wait <seconds>` waits for it to finish and then reports it (or exits 5
  again when the time runs out), which is how an agent collects a Pending send's result.

So that agents know the command is there without being told each time, *File → Add
Agent Instructions…* adds a short block to the workspace folder's `AGENTS.md` (creating
it if needed) telling agents to run `httpdesk guide` before editing Request files and
`httpdesk check` before finishing. If a `CLAUDE.md` is in that folder or any folder
above it, Claude Code reads that instead, so the workspace folder's `CLAUDE.md` gets an
`@AGENTS.md` import too. A dialog shows every file it creates or changes, and the text
it adds, before anything is written; nothing outside the workspace folder is touched,
and running it again replaces the block rather than adding a second. Gemini CLI reads
`AGENTS.md` only when its `context.fileName` setting names it.
The first time a Terminal starts in a workspace without them, the Terminal panel offers
the command once; *Dismiss* hides that hint for good in that workspace.

**Ask agent** starts your agent from the window, pointed at what you are looking at. The
response view's *Ask agent* button (the robot icon at its right end) opens a small popover
naming what it's about, with a field for what you want done ("Find out why and suggest a
fix." is filled in when the status is 4xx or 5xx, a test failed or the send failed).
*See what it's told* shows the exact prompt; the button says which agent it starts
("Ask Claude Code"), and its ▾ picks another. Enter opens a new
Terminal with your login shell and types your Agent command into it with that prompt,
for example `claude '<prompt>'`; Esc starts nothing. The prompt names the file, the
request, the environment, the status line and how many tests failed (or that the send
failed, without its error), and tells the agent to run `httpdesk
response` to read the exchange itself: it never holds a response body, a header value, a
variable's value or a resolved URL, because a typed command lands in your shell's
history. HttpDesk never calls a model itself and holds no API key. The command is typed
once the shell has settled at its prompt, and not at all if you type there first.
With *Let programs in Terminals use HttpDesk* off (or Terminal access unavailable), the
popover says the agent can read files but not responses, with a link to the setting, and
the prompt points at the file instead of `httpdesk response`. In a workspace whose
`AGENTS.md` doesn't hold the Agent instructions, the prompt starts with them.

To ask about a request, pick *Ask agent about this request…* in its menu in the Explorer
or on its tab: the prompt names the file, the request and the environment, and the ask
starts empty ("add pagination params"). *Request → Ask Agent…* asks about the active
tab's response once it has one, and about its request otherwise; it has no shortcut of
its own. If the request's file has unsaved edits, the popover suggests saving first, and
the agent is told not to edit the file until you save.

A problem's menu in the Problems panel (right-click, or Shift+F10) has *Ask agent…* too,
with "Fix this." filled in. Its prompt names the file, the line and the problem's code,
and tells the agent to run `httpdesk check <file>`, or `httpdesk problems` when the file
has unsaved edits, since only the window has that text; then, as for a request, the
popover suggests saving first and the agent is told not to edit the file until you save.
The problem's message isn't in it.

Ask agent starts Claude Code until you pick another with the button's ▾; the one you
start with is remembered. Change it there or in *Settings → General → Agent command*
(*Agent settings…* in the ▾ menu takes you there):
Claude Code (`claude {prompt}`), Codex (`codex {prompt}`), Gemini CLI (`gemini -i {prompt}`), GitHub Copilot
CLI (`copilot -i {prompt}`), or *Custom*, a command line of your own in which `{prompt}`
marks where the prompt goes (leave it out and the prompt goes at the end).

To start your agent with nothing to look at, use *View → Start Agent* (⇧⌘A; Ctrl+Shift+A on
Windows and Linux), or *Start Agent* in a Terminal's right-click menu: a new Terminal
with the Agent command typed in and its `{prompt}` left out, with the option before it that
would take it as its value (`gemini -i {prompt}` starts `gemini`; `aider --message {prompt}
--yes` starts `aider --yes`). With no agent chosen yet it starts Claude Code and keeps it as
your Agent command; pick another in *Settings → General → Agent command*.

The command comes with the app and nothing is installed system-wide: a Terminal puts
the app's own `cli` folder first on its PATH, and sets `HTTPDESK_CLI` to the program's
full path in case your shell's startup files reset PATH (`"$HTTPDESK_CLI" check`).
Outside HttpDesk the program still works if you run it by that path. The Standalone
build carries the command inside its one file and writes it beside its settings when
you start a Terminal.

## OAuth 2.0

HttpDesk reads the JetBrains HTTP Client's Auth configurations, so a collection
that gets its own token in IntelliJ IDEA or Rider does so here too. An **Auth
configuration** is a named entry under an environment's `Security.Auth` in
`http-client.env.json`:

```json
{
  "dev": {
    "Security": {
      "Auth": {
        "api": {
          "Type": "OAuth2",
          "Grant Type": "Client Credentials",
          "Token URL": "https://idp.example.com/oauth/token",
          "Client ID": "my-client",
          "Client Secret": "{{clientSecret}}",
          "Scope": "read write"
        }
      }
    }
  }
}
```

Keep the client secret out of that file: `{{variables}}` in a configuration are
filled in from the same environment, so put the value in
`http-client.private.env.json`:

```json
{ "dev": { "clientSecret": "…" } }
```

You don't have to write this by hand. In the Environments modal, pick an
environment and *Auth configurations*: a form creates and edits the entries of
the folder whose files the modal is showing. *New Auth configuration* asks for
the name and the grant type; the list shows each configuration's grant, and
marks one with problems or one HttpDesk can only show (with why requests can't
use it). The form is grouped into Endpoints, Client, Token and Custom request
parameters, each field with a short hint line under it (an ⓘ only where the
help is too long for one line, as for *Use ID Token*). A key the core needs and that is
missing is flagged under its field (in a configuration you just created, once
you leave the field), and *Save* refuses while a new or edited configuration
has such problems, naming them and taking you to the first; ones written by
hand and not edited don't block it. What you type as *Client Secret*
is saved as a Secret in the private file, and the shared file gets only the
`{{clientSecret}}` reference. A client secret someone wrote into the shared
file is shown with a warning and a *Move to private file* button. Keys the form
has no field for, and everything else in the file, are saved as they were.

*Rename* works like *Rename everywhere…* for a variable: it renames the
configuration in every environment of that folder's env file that has it, and,
with *Update references* (on by default), rewrites each `$auth.token("name")`
and `$auth.idToken("name")` in the requests that get the configuration from that
env file, after listing the files and how many requests in each. A same-named
configuration in a nearer folder's env file is another one, and the requests
using it are left alone. The rename is saved at once; files with unsaved edits
get it and stay unsaved. There is no undo: use version control to go back.

*Grant type* chooses between *Client credentials* and *Authorization code* (a
sign-in in your browser), and the form shows the fields of the one chosen;
switching keeps what the two share. For an authorization code configuration it
has *Auth URL*, *Redirect URL*, *PKCE* (on unless you turn it off, which writes
`"PKCE": false`) and *Use ID Token*, and the *Client Secret* may stay empty for
a public client. The form says so at once when a key the grant can't do without
is empty (the *Token URL* and the *Client ID* for both, the *Client Secret* for
client credentials unless they are sent *Not at all*, the *Auth URL* and the
*Redirect URL* for authorization code), and when the *Redirect URL* isn't one
HttpDesk can listen on: it must be `http://localhost` or `http://127.0.0.1`
with a port. A configuration the form doesn't edit (a grant
HttpDesk doesn't support, or a `"Type": "Mock"`, which requests use as
written) is shown read-only with the reason and saved as it was.

A request then uses the configuration by name, anywhere a variable works:

```http
GET https://api.example.com/orders
Authorization: Bearer {{$auth.token("api")}}
```

When you send it with `dev` selected, HttpDesk first asks the `Token URL` for a
token (the client credentials grant, with the client ID and secret as HTTP
Basic) and sends your request with it. The token is kept for the session and
reused until it expires; then the next send gets a new one. It is never written
to disk, History shows it masked, and *Clear session* discards it. If the
identity provider refuses, nothing is sent and its answer is shown as the error.
A 401 from your API is shown as it is: HttpDesk doesn't ask for another token
and send again.

In a request tab, **Authorization** has the type **OAuth 2.0** (between *Bearer
Token* and *API Key*). Choosing it shows an *Auth configuration* list of the
configurations of the request's environment, and picking one writes
`Authorization: Bearer {{$auth.token("name")}}`; with only one, choosing OAuth
2.0 picks it. Nothing is written until one is picked, and an environment with
none says so, with a *Create Auth configuration…* link into Environments.
Beside the list, *Send* chooses *Access token* (the default) or *ID token*, which
writes `{{$auth.idToken("name")}}` instead (see **ID tokens** below).
Nothing new is stored in the file: a request shows as OAuth 2.0 exactly when its
Bearer token is one whole `{{$auth.token("name")}}` or
`{{$auth.idToken("name")}}` reference, however it was
written (typed by hand, or into the *Bearer Token* field), and as *Bearer Token*
otherwise, such as with other text around the reference. Switching an OAuth 2.0
request to *Bearer Token* keeps the reference as the token's text. The *Bearer
Token* pane is just the token.

The OAuth 2.0 pane shows whether a token is held for the selected environment
and when it expires, or that it has expired and the next send refreshes it, or
that a send won't acquire one (`"Acquire Automatically": false`); *Get token*
(always asks the identity provider for a new token, which replaces the one held;
a send still uses the token held while it is valid, or refreshes it), and
the last token request with its secrets masked, for when the identity provider
refuses; a refusal is read out by its OAuth error code ("Unknown client
(invalid_client)"). In the Environments modal the configuration's header has
*Test*: it gets a new token with the values in the form, saved or not, and saves
nothing, then says whether it worked ("Works · access token · expires in
1 h") or why not. The token it gets is the Session's, for those values: tested
without edits, requests use it at once; with edits, once you save them
("save to use it"); discard the edits and the next send gets a token for the
saved configuration. A token is always for the values the configuration had
when it was acquired: edit its Token URL, client, scope or any other value (in
HttpDesk or in another editor) and the next send gets a new one. The note beside the configuration shows the reference as it
is written (`{{$auth.token("api")}}`), which works in Rider and not in VS Code. A
reference to a configuration the selected environment lacks still shows as OAuth
2.0, with that name and the problem. Autocomplete offers the names after
`{{$auth.token(`.

A configuration belongs to a named environment of the shared file (not
`$shared`, and not the private file), in the folder whose file supplies that
environment to the request. Each environment, and each folder's file, has its
own token. This is a JetBrains convention: VS Code REST Client doesn't
understand `{{$auth.token(…)}}`.

### When a configuration can't be used

Nothing is sent, to the identity provider or to your API, when a request's
`{{$auth.…}}` reference can't be satisfied. The send's error says exactly why:

- **No such configuration, or no environment.** A reference naming no Auth
  configuration of the selected environment is reported as that (*no Auth
  configuration `api` in environment `dev`*), with a button that opens the
  Environments window on that environment. It is not an undefined variable.
  With no environment selected the request is blocked too: configurations
  belong to one. The request's check strip and the Problems panel say both
  before you send.
- **A grant or type HttpDesk doesn't support.** `Grant Type` must be
  `Client Credentials` or `Authorization Code`; `Implicit`, `Password` and
  `Device Authorization` are refused, naming the grant. `Type` must be `OAuth2`
  or `Mock`. These values, and `Use`, are read in any case.
- **A missing key.** `Client ID` and `Token URL` for both grants, `Client
  Secret` for client credentials (unless `"Client Credentials"` is `none`),
  `Auth URL` and `Redirect URL` for authorization code. The error names the key.
- **A value that isn't one the key can have.** `"Acquire Automatically"` is
  `true` or `false`: text such as `"false"` is never read as either, and the
  error says so. The same goes for an unknown `Client Credentials`, `Use` or
  code challenge method.
- **A token only you acquire.** With `"Acquire Automatically": false` and no
  valid token held, the error has a *Get token* button: it gets the token
  (signing you in where the configuration asks for it), and you send again.
- **A variable that reads from your computer.** `{{$processEnv NAME}}`,
  `{{$env.NAME}}` and `{{$dotenv NAME}}` are not resolved inside an Auth
  configuration, directly or through an environment variable: the environment
  file of a repository you cloned could otherwise send a value of yours to an
  identity provider of its choosing. Environment variables, Secrets from your
  private file and generated values (`{{$uuid}}`) resolve as usual.

Keys HttpDesk doesn't act on (`Custom Request Headers`, the device and password
keys, anything else) don't stop a send: the response's warnings name them, and
they stay in the file when HttpDesk saves it. A `Security.Auth` under `$shared`
or in the private file is not read; the Environments window says so.

`"Type": "Mock"` needs no identity provider: the configuration's `Token` is
what `{{$auth.token("name")}}` gives and its `ID Token`, if it has one, what
`{{$auth.idToken("name")}}` gives (`"Use ID Token": true` makes `$auth.token`
give the ID token). Both are masked like any acquired token.

```json
"api": { "Type": "Mock", "Token": "a-token-for-testing", "ID Token": "an-id-token" }
```

Looking never acquires: the resolved preview and the hover cards show a token
masked when one is held and the reference as written when not, and neither
makes a token request.

### Signing in (authorization code)

For an API that needs a user, use the authorization code grant:

```json
{
  "dev": {
    "Security": {
      "Auth": {
        "user": {
          "Type": "OAuth2",
          "Grant Type": "Authorization Code",
          "Auth URL": "https://idp.example.com/oauth/authorize",
          "Token URL": "https://idp.example.com/oauth/token",
          "Redirect URL": "http://localhost:8765/callback",
          "Client ID": "my-client",
          "Scope": "openid profile"
        }
      }
    }
  }
}
```

When you send a request that uses `{{$auth.token("user")}}` and no token is
held, HttpDesk opens the `Auth URL` in your own browser, where your password
manager, passkeys and existing sign-in are. The send shows *Waiting for sign-in
at idp.example.com* until you have signed in, and can be cancelled. HttpDesk
then exchanges the code at the `Token URL` and sends your request. The token is
kept for the session. If you don't finish within five minutes the send fails.
Other sends that need the same configuration meanwhile wait on the same
sign-in, so only one tab opens.

**You sign in once.** When the identity provider gives a refresh token with the
access token (many do only when the `Scope` includes `offline_access`), the
next send after the access token expires gets a new one with it, with no
browser. A new refresh token in the answer replaces the one held. If there is
no refresh token, or the identity provider no longer takes it, the send signs
you in again. *Test* in the Environments modal uses neither the held token nor
the refresh token: it always signs you in, which is how you sign in as someone
else (or use Clear session).

**ID tokens.** `{{$auth.idToken("user")}}` gives the ID token that came with
the access token (an OpenID Connect provider gives one when the `Scope`
includes `openid`), and `"Use ID Token": true` in the configuration makes
`{{$auth.token("user")}}` give it too. If the request asks for an ID token and
the identity provider gave none, the send is blocked and says so.

Access, refresh and ID tokens are kept only in the session, never on disk, and
are masked in History and in a Run's export like a secret. *Clear session*
discards them; a sign-in still open in the browser at that moment leaves no
token behind, and the send that was waiting on it fails saying so.

**Seeing what is held.** The Session panel (View → Show Session) lists every
Acquired token under *Acquired tokens*: its Auth configuration, its
environment (and the folder of its env file, when folders have their own),
and how long it still lasts ("Expires in 42 min", "Expired · refreshable").
The token itself is never shown. A token marked *not used by sends* was
acquired with values the saved configuration doesn't have now: a *Test* of
edits you never saved, or values you have since changed. Up to eight are kept
per configuration. *Discard* on a row drops that one token, so the next send
that needs it acquires another (and signs you in again, for authorization
code); *Clear Acquired tokens* drops them all, with each configuration's last
token request, and leaves cookies and the rest of the session alone.

**The `Redirect URL` must be `http://localhost:port/…` or
`http://127.0.0.1:port/…`**, with the port written, and registered with the
identity provider exactly as written. HttpDesk listens on that port of your
computer, only while a sign-in is in progress, to receive the redirect. Rider
shows the sign-in in a browser of its own and accepts any redirect URL, so a
configuration with another kind of URL works there and is refused here, with
the reason. If the port is already in use the sign-in fails saying so; no other
port is tried, because the identity provider accepts only the registered one.

- **PKCE is on unless you turn it off.** With no `PKCE` key, or `"PKCE": true`,
  the sign-in uses SHA-256 with a generated verifier. Only `"PKCE": false`
  signs in without it. (In Rider PKCE is off unless the key is set.) The object
  form `"PKCE": { "Code Challenge Method": "SHA-256", "Code Verifier": "…" }`
  is honoured: the method is `SHA-256` (also written `S256`) or `plain`, in any
  case, SHA-256 when left out, and the verifier is generated when left out.
- **No `Client Secret` means a public client:** the client ID goes in the body
  of the token request and no `Authorization` header is sent, whatever
  `Client Credentials` says. With a secret, the token request authenticates as
  `Client Credentials` says: HTTP Basic unless it is set. A refresh
  authenticates the same way.
- **`Custom Request Parameters`** such as `audience` or `resource` are sent
  with both the authorization request and the token request, unless their
  `Use` chooses one (see the key table below). A refresh is a token request:
  it carries the parameters whose `Use` is `Everywhere` or `In Token Request`.
- **A Run never opens the browser.** A request in a Run that would need a
  sign-in fails as a blocked send; sign in first by sending one request that
  uses the configuration, and the Run then uses that token, refreshing it if
  it expires and a refresh token is held.

### The keys of an Auth configuration

These are the keys HttpDesk acts on, spelled as JetBrains spells them. Values
that are words (`Type`, `Grant Type`, `Client Credentials`, `Use`, the PKCE
method) are read in any case. Every text value may use `{{variables}}` of the
environment.

| Key | Used by | Default | What it does |
|---|---|---|---|
| `Type` | both grants | required | `OAuth2`, the only type supported |
| `Grant Type` | both grants | required | `Client Credentials` or `Authorization Code` |
| `Token URL` | both grants | required | Where the token is asked for |
| `Client ID` | both grants | required | The client's ID |
| `Client Secret` | both grants | required for client credentials (not with `"Client Credentials": "none"`); none for authorization code, which is then a public client | The client's secret. Keep it in a variable of the private file |
| `Client Credentials` | both grants | `basic` | Where the token request carries the client ID and secret: `basic` (an HTTP Basic `Authorization` header), `in body` (the `client_id` and `client_secret` form fields) or `none` (neither is sent, though the `Client ID` must still be written). A client with no secret is a public client whatever this says: its ID goes in the body |
| `Scope` | both grants | none sent | The scopes to ask for, separated by spaces |
| `Custom Request Parameters` | both grants | none | Extra parameters by name. A value is a string, an array (the parameter is sent once per element), or `{ "Value": …, "Use": … }` where `Use` is `Everywhere` (the default), `In Auth Request` or `In Token Request`. The client credentials grant has only a token request, so `In Auth Request` parameters aren't sent with it |
| `Acquire Automatically` | both grants | `true` | With `false`, a send never acquires a token: with no valid one held it is blocked, saying so and offering to acquire one, until you acquire one yourself. A boolean: anything else is reported and blocks the send |
| `Auth URL` | authorization code | required | The page the browser opens to sign in |
| `Redirect URL` | authorization code | required | Where the identity provider sends the browser back: `http://localhost:port/…` or `http://127.0.0.1:port/…` |
| `PKCE` | authorization code | on, SHA-256, generated verifier | `false` turns it off; `{ "Code Challenge Method": "SHA-256" or "plain", "Code Verifier": "…" }` chooses |

For example, an identity provider that wants the credentials in the body and an
`audience` (Auth0), with acquisition left to you:

```json
"api": {
  "Type": "OAuth2",
  "Grant Type": "Client Credentials",
  "Token URL": "https://example.eu.auth0.com/oauth/token",
  "Client ID": "{{clientId}}",
  "Client Secret": "{{clientSecret}}",
  "Client Credentials": "in body",
  "Custom Request Parameters": { "audience": "https://api.example.com/" },
  "Acquire Automatically": false
}
```

An Acquired token belongs to the configuration as it was when the token was
acquired: edit a key, or change a variable the configuration uses, and the next
send acquires a new one with the new settings. HttpDesk keeps the latest token
request of each configuration for the session so you can see why an identity
provider refused it; in it, and in the error of a failed token request, the
client's credentials and every value that came from a Secret (a client ID or a
tenant in the `Token URL` as much as the client secret) are masked.

### Auth configurations from an OpenAPI spec

*Import OpenAPI* has a **Generate Auth configurations** switch, off by default.
Turn it on and each `oauth2` security scheme in the spec becomes an Auth
configuration named after the scheme, in every environment the import
generates, and the requests that use the scheme are written with
`Authorization: Bearer {{$auth.token("scheme")}}`. A scheme with an
`authorizationCode` flow becomes an authorization-code configuration with PKCE
and `"Redirect URL": "http://localhost:8765/callback"`: register that URL with
your identity provider, or change it to the one you registered. Otherwise a
`clientCredentials` flow becomes a client-credentials configuration. The URLs
come from the flow and `Scope` is what the spec's operations require. You fill
in `clientId` (a variable of the environment) and `clientSecret` (a Secret).

Schemes that only have `implicit` or `password` flows, and `openIdConnect`
schemes, keep `Bearer {{accessToken}}`, a token you supply, and the import says
so. Leave the switch off for files you also use in VS Code REST Client, which
doesn't read `{{$auth.token(…)}}`: every `oauth2` scheme then uses
`Bearer {{accessToken}}`, as before.

## Dynamic variables

Values HttpDesk makes up when you send, such as `{{$uuid}}` or
`{{$timestamp -1 d}}`. Typing `{{$` in any field lists them, and hovering one
says what it gives. Both the VS Code REST Client spellings (arguments after a
space) and the JetBrains ones (arguments in brackets) work. Every argument is
optional except `NAME`, and the name of the Auth configuration in
`$auth.token("name")` and `$auth.idToken("name")` (see [OAuth 2.0](#oauth-20)).

<!-- dynamic-variables: generated from crates/httpdesk-core/dynamic-variables.json; src/lib/vars.test.ts checks it -->
| Write | Gives |
|---|---|
| `{{$uuid}}` | Random UUID (v4) |
| `{{$guid}}` | Random UUID (v4), as `$uuid` |
| `{{$random.uuid}}` | Random UUID (v4), as `$uuid` |
| `{{$timestamp [offset unit]}}` | Unix time in seconds, optionally offset (-1 d) |
| `{{$isoTimestamp}}` | Current UTC time in ISO 8601 |
| `{{$randomInt [min max]}}` | Random integer, min ≤ n < max (0, 1000) |
| `{{$random.integer(from, to)}}` | Random integer, from ≤ n < to (0, 1000) |
| `{{$random.float(from, to)}}` | Random number, from ≤ n ≤ to (0, 1000) |
| `{{$random.alphabetic(length)}}` | Random letters (10 by default) |
| `{{$random.alphanumeric(length)}}` | Random letters and digits (10 by default) |
| `{{$random.hexadecimal(length)}}` | Random hex digits (10 by default) |
| `{{$random.email}}` | Random email address |
| `{{$datetime [format [offset unit]]}}` | Current UTC time: rfc1123, iso8601 or a pattern |
| `{{$localDatetime [format [offset unit]]}}` | Current local time, formatted as `$datetime` |
| `{{$processEnv NAME}}` | An environment variable of HttpDesk's process |
| `{{$dotenv NAME}}` | A value from the .env file beside the .http file |
| `{{$env.NAME}}` | An environment variable, as `$processEnv` |
| `{{$auth.token("name")}}` | The OAuth token of Auth configuration name, acquired when the request is sent |
| `{{$auth.idToken("name")}}` | The ID token of Auth configuration name |
<!-- /dynamic-variables -->

## Development

Prerequisites: Rust (stable) with the WASM target, Node 22.12+, pnpm, and the
[Tauri system dependencies](https://tauri.app/start/prerequisites/) (on Linux:
`libwebkit2gtk-4.1-dev librsvg2-dev patchelf`).

```sh
rustup target add wasm32-unknown-unknown   # once: the browser tests' mocked backend
pnpm install
pnpm tauri dev          # run the app (builds the httpdesk CLI first, for its Terminals)
pnpm tauri build        # native bundles (.dmg/.app, .msi/.exe, .deb/.rpm/.AppImage)
```

`pnpm tauri dev` runs `pnpm build:cli`, which builds the `httpdesk` CLI
(`crates/httpdesk-cli`) into a `cli/` folder beside the app's program in Cargo's
target folder, where the app's Terminals find it. Run it again after changing the
CLI. A bundle carries the CLI only when it is built for it first:
`node scripts/build-cli.mjs --release --bundle`, then
`pnpm tauri build --config src-tauri/tauri.cli.conf.json` (as the release workflow does).

Tests:

```sh
cargo test --workspace  # parser/serializer, enablement, execution, env, OpenAPI, IPC + watcher
pnpm test               # frontend helpers (URL⇄params sync, form/multipart editors, …)
pnpm check              # svelte-check / TypeScript
pnpm test:e2e           # browser tests (Playwright, headless Chromium)
pnpm test:perf          # large responses keep the window responsive (e2e/perf)
pnpm test:webkit        # what only WebKit gets wrong (e2e/webkit; `pnpm exec playwright install webkit` once)
cargo fmt --all         # format Rust (CI runs `cargo fmt --all --check`; config in rustfmt.toml)
```

The browser tests in `e2e/` drive the real UI in headless Chromium against the
mocked backend described below. Playwright starts the Vite dev server itself
(on port 1430, or `E2E_PORT`), so nothing else needs to be running. Install the
browser once with `pnpm exec playwright install chromium`. Use
`pnpm test:e2e --headed` or `--ui` to watch them, and
`pnpm exec playwright show-trace test-results/…/trace.zip` after a failure.

The perf tests in `e2e/perf/` walk through a 50 MB response step by step and fail
a step if it blocks the main thread for over 50 ms. They run apart from the
browser tests, since their timings suffer when the machine is busy, so re-run a
failing step on its own before believing it.

UI-only work: `pnpm dev` and open <http://localhost:1420>. Outside Tauri the app
runs against a mocked backend (`src/dev/mock.ts`, never shipped in production
builds). It parses and renders `.http` text with the core's own parser and
serializer, built to WASM (`crates/httpdesk-text-wasm`), and its sample files
are plain `.http` text (`src/dev/*.http`). The dev server builds the WASM when
the mock first loads, and `pnpm test:e2e` builds it before starting (or run
`pnpm build:wasm`); restart `pnpm dev` after changing the Rust. The build output
stays in `target/` and is never committed. To see the model a file parses into:
`cargo run -p httpdesk-core --example dump -- file.http`.

### Layout

```
crates/httpdesk-text/   the .http text model, parser and serializer (re-exported by the core)
crates/httpdesk-text-wasm/  that crate built to WASM, for the mocked backend only
crates/httpdesk-core/   all domain logic (no Tauri): vars, env, exec, openapi,
                        workspace — and their tests (parser/serializer ones too)
src-tauri/              thin command layer, file watcher, IPC tests
src/                    Svelte 5 UI (lib/ = store, API, helpers; components/)
docs/ARCHITECTURE.md    design and decisions
```

### Releases

1. Bump the version (e.g. to `0.2.0`) in all four places:
   - `version` in `package.json`
   - `version` in `src-tauri/tauri.conf.json`
   - `version` under `[workspace.package]` in `Cargo.toml`
   - `Cargo.lock`: run `cargo update --workspace` so the lockfile picks up the
     new version of the workspace's crates (`httpdesk`, `httpdesk-core`, `httpdesk-text`, …)
2. Check that they agree: `node scripts/check-release-version.mjs v0.2.0`.
3. Commit the bump, merge it to `main`, then tag and push:
   `git tag v0.2.0 && git push origin v0.2.0`.
4. `.github/workflows/release.yml` builds installers for all three platforms
   (each with the `httpdesk` CLI in the app's resources), plus the Windows
   Standalone build (`HttpDesk_<version>_x64-standalone.exe`, built with
   `--features standalone`), and attaches them to a **draft** GitHub release. Publish the draft to ship it.
   The workflow fails before building if the tag doesn't match all four versions.

Installed apps check `releases/latest/download/latest.json` on startup (and from
Settings → Updates) and offer to install newer versions. Updates are signed with
a minisign key: the public half is in `tauri.conf.json`; the private key and its
password are the `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets. If that key is lost,
existing installs can no longer verify updates, so keep a backup.

Updater bundles are only produced with `--config src-tauri/tauri.updater.conf.json`
(the release workflow passes it), so local `pnpm tauri build` needs no key.
Windows code signing and macOS notarization are not configured yet. See
[Install](#install) for what users see.

## License

[MIT](LICENSE)
