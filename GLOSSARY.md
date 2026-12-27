# HttpDesk

A desktop HTTP client whose collection is a folder of plain `.http` files, editable
both in HttpDesk and in JetBrains / VS Code.

## Language

### Variables

**File variable**:
An `@name = value` line anywhere in a `.http` file; every request in that file can use it.
Where it's written is only placement. A request's own declaration wins over a same-named one elsewhere in the file.
_Avoid_: in-place variable

**Request variable**:
A `{{name.response…}}` or `{{name.request…}}` reference to the latest exchange of the request named `# @name name` in the same file.
It is VS Code REST Client syntax; Rider refuses to send a request that contains one.
_Avoid_: response reference, chained variable

**Global variable**:
A value a script stores with `client.global.set`, which later requests in the workspace can use as `{{name}}`.
It lasts as long as the Session.
_Avoid_: session variable, client variable

**Secret**:
An environment variable whose value lives only in the private environment file, which is kept out of version control.
The shared environment file holds at most an empty placeholder for it, never the value.
_Avoid_: private variable, credential

**Undefined variable**:
A `{{name}}` reference with no definition in scope: not in the request, the file, the Global variables, the selected environment or the shared variables, and, for `{{name.response…}}`, no `# @name name` in the file.
A circular reference, an unanswered Prompt variable, a Request variable whose request hasn't been sent or whose path matches nothing in its exchange, and a `{{$auth.…}}` reference naming no Auth configuration in the selected environment are reported separately, not as undefined.
_Avoid_: unresolved variable, missing variable

**Circular reference**:
A `{{name}}` whose value leads back to a name already being resolved, such as `a → b → a`, or a request's `@host = {{host}}/v2`.
It is reported with the chain followed, never as an Undefined variable.
_Avoid_: cycle, recursive variable

**Prompt variable**:
A variable declared with `# @prompt name [description]` whose value the user types when sending the request.
It overrides any other variable of the same name, and its value is never written to disk.
The answer is remembered for the request in the Session, with the servers it has been sent to; a Terminal send or Terminal run asks again before it goes to another server.
_Avoid_: input variable, ask variable

**Protected environment**:
An environment whose Sending is set to Protected (in its Settings), rather than Standard: sending anything but GET, HEAD or OPTIONS with it selected asks for confirmation first.
The setting is an app setting, not part of the env files; the settings file and the code call it `production`.
Many users name an environment "production", so the UI calls the setting Protected and never uses "production" for it.
_Avoid_: production environment, live environment

**Environment order**:
The order the user has put a workspace's environments in, by name, which every list of environments follows; the shared variables always come first and aren't part of it.
Like the Protected setting, it is an app setting kept per workspace, not part of the env files; an environment it doesn't place yet comes after those it does.
_Avoid_: environment sort, environment position

### Authentication

**Auth configuration**:
A named entry under an environment's `Security.Auth` in the environment file, describing how to obtain an OAuth 2.0 token; a request refers to it as `{{$auth.token("name")}}`.
It is the JetBrains convention, and belongs to the environment, not to a request.
A request that sends its token, access or ID, as its whole Bearer token has the authorization type **OAuth 2.0**.
_Avoid_: OAuth profile, auth provider, token config

**Acquired token**:
What HttpDesk obtained from an identity provider for one Auth configuration.
It is the access token together with the ID token and the refresh token that came with it, when they did.
It is held in the Session, never written to disk, and masked wherever a Secret is.
It is held for the values its Auth configuration resolved to when it was acquired (grant, URLs, client, scope, parameters, PKCE, Use ID Token): a send uses it only while the saved configuration still resolves to those values, and otherwise acquires another.
The Session also remembers the servers each configuration's tokens have been sent to; a Terminal send or Terminal run asks before taking one to another server.
_Avoid_: cached token, access token (for the concept), OAuth secret

### Bodies

**File line**:
A body line `< path` or `<@ path` that stands for a file's content, read when the request is sent; `<@` also fills in the `{{variables}}` in that content.
It starts at the beginning of the line, and whitespace follows the `<` or `<@`: `<path` and an indented `< path` are body text.
_Avoid_: file reference, body file line, input file

**Whole-file body**:
A body that is a single File line.
_Avoid_: file body, file mode

### Sending

**Exchange**:
One send: the request exactly as it went out, and the response or error that came back.
_Avoid_: call, transaction

**History**:
The Exchanges HttpDesk has recorded for a workspace, newest first, kept on disk outside the workspace so they are never committed or shared.
Sends the user makes from a tab, Terminal sends and a Terminal run's sends are recorded; the sends of a Run the user starts and requests marked `# @no-log` are not, and nothing is while the **History switch** (one app setting, on by default) is off. One item is a **History entry**.
_Avoid_: log, request log

**Terminal send**:
A send that a program in a Terminal asked HttpDesk to make: it goes out as if the user pressed Send, is shown in the window and recorded in History, and is marked with its Terminal.
It may be an agent's or the user's own command; HttpDesk can't tell them apart and doesn't try. The environment is the one the user selected, which a Terminal send never changes.
It takes a value only the Session holds (a Prompt variable answer, an Acquired token) only to a server that value has already gone to; for a new server the user is asked first, naming the Terminal and the host (ADR-0016).
_Avoid_: agent send, remote send, CLI send

**Pending send**:
A Terminal send that its program stopped waiting for before it finished. It carries on in the window, still waiting on the user's answer in a dialog or on the server, and is now the user's to finish or cancel; closing its Terminal doesn't cancel it.
_Avoid_: detached send, background send, orphaned send

**Pending run**:
A Terminal run that its program stopped waiting for before it finished. It carries on in the Runner panel, still waiting on the user's answer in one of its up-front dialogs or with requests still to send, and is now the user's to let finish or stop; closing its Terminal doesn't stop it.
_Avoid_: detached run, background run

**Body echo**:
The request body as it is shown: on the Request tab, and to a Terminal's program after any send it is told of, a Terminal's or the user's. Its text as sent, with each file that isn't text standing as one line naming the file and its size, never its bytes; in History and to a Terminal's program, Secrets and prompt answers masked as History masks them.
_Avoid_: body preview (the request's first 64 KB as bytes decoded lossily, shown only for a History entry recorded before the echo was kept), echo body, request dump

**Session**:
What HttpDesk remembers about a workspace from one send to the next: the latest exchange of each named request, Global variables, cookies, prompt answers and Acquired tokens, and the servers those answers and tokens have been sent to.
It lives in memory until the workspace is closed or HttpDesk quits, and is never written to disk.
_Avoid_: context, state

**Trusted workspace**:
A workspace the user has allowed to run scripts. The choice is kept in HttpDesk's settings, never in the workspace, so a cloned repository can't trust itself.
_Avoid_: safe workspace, allowed workspace

**Run**:
Sending a selection of requests (a file, a folder, or chosen requests) in order, with the Session carried from each to the next.
A request in a run fails on a network error, a script error, a failed test or a blocked send; an error status alone is not a failure.
Each request a run sends becomes that request's latest send. One run is in progress at a time; a new one replaces the last one's results.
_Avoid_: batch, collection run

**Terminal run**:
A Run that a program in a Terminal asked HttpDesk to start. It is shown in the Runner panel like the user's own, its title naming its Terminal, and never touches the tabs; it uses the user's selected environment and Runner options, and is refused while a request in it has unsaved edits or another Run is in progress or asking its up-front questions.
Before it starts, the user is asked what any Run asks, and also about each new server a value only the Session holds would go to (ADR-0016); a new server found only during the run makes that request a blocked send.
Its sends are recorded in History, marked with its Terminal.
_Avoid_: agent run, batch send, CLI run

### Portability

**Portability note**:
A mark on a line of a `.http` file that behaves differently in VS Code or in Rider than in HttpDesk.
Notes for an editor show only while the user has that editor turned on in Settings → Portability (one app setting per editor, both off by default); the user's choice says which editors they share files with.
_Avoid_: portability marker, compatibility warning, editor mark

**HttpDesk-only line**:
A line only HttpDesk reads, which both VS Code and Rider ignore: a description, a turned-off section, API key auth.
It is shaded, not noted, and only while either editor is turned on.
_Avoid_: HttpDesk's own line, private directive

### Workspace

**Request file**:
A `.http` or `.rest` file in the workspace, the only kind of file that opens as requests.
_Avoid_: collection file, `.http` file (when `.rest` is meant too)

**Explorer**:
The sidebar tree of a workspace's folders and files, where Request files expand into their requests.
Other files are listed only while the **Show all files** switch (one app setting, off by default) is on; listing a file never makes it part of the collection.
_Avoid_: file tree, sidebar, navigator

**Explorer selection**:
The rows the user has picked in the Explorer: folders, files and requests, mixed.
Delete, Discard changes and Save act on every row in it, a folder standing for every Request file under it for Discard changes and Save. Copy path copies each row's path once (a request's is its file's). Dragging it by a folder or file moves its folders and files and leaves its requests where they are; dragging it by a request reorders its requests of that request's file, within the file, and leaves everything else; Duplicate copies only the requests picked themselves.
Run selection and the Multi-request edits act on its requests, a folder or file standing for every request in it, each counted once.
A menu opened on one of its rows, while it holds more than one, offers only actions that act on the whole selection.
_Avoid_: multi-select, checked items, tree selection

### Editing

**Layout**:
How the user left a workspace: its open tabs in order, which of them is the Preview tab, the active tab, each tab's request section and response view, and which folders are expanded.
It is kept per workspace and comes back when the workspace reopens; pane sizes are an app setting, not part of it.
_Avoid_: session, workbench, restore state

**Preview tab**:
A tab that navigating to a request or file opens, and that the next navigation replaces in place instead of opening another tab beside it. A workspace has at most one.
Changing its request from it, sending from it or double-clicking it makes it a **kept tab**, which only the user closes. A Terminal send doesn't keep it. A Preview tab whose request disappears closes; it never becomes an Orphaned tab. While the **Preview tabs** switch (one app setting, on by default) is off, every tab is kept.
_Avoid_: transient tab, temporary tab, italic tab, pinned tab

**Response position**:
Where a request tab shows the response beside the request: on the right or below.
It is one app setting for every workspace, not part of a workspace's Layout.
_Avoid_: response layout, orientation, layout

**Settings category**:
One of the six groups of app settings in the Settings window (General, Requests, TLS, Portability, History, Trusted workspaces), each a tab in its rail with a page of its own.
Settings opens on the one last shown during this run unless a link names another; a request tab's Settings section is a different thing, the request's own settings.
_Avoid_: section, settings page, settings tab

**File view**:
A tab showing a whole `.http` file as one editable text: file variables, comments between requests and every request together.
It and the file's request tabs edit the same document, so each shows the other's edits; text that doesn't parse leaves the document as it last read.
While its text doesn't parse, the file's request tabs are read-only and say why; while a request's Source view holds text that doesn't parse, the file view and the rest of that request's tab are. Either way nothing else may change what the text stands for: actions such as Rename request or Rename variable are refused, saying why, until it parses, is saved as written, is reverted to the last valid text or has its changes discarded.
_Avoid_: file tab, raw view, file source

**Multi-request edit**:
One change made to many requests at once: every request of a Request file, of a folder and the folders below it, or of a selection.
It is written into each request, so the files mean the same in VS Code and Rider; nothing above a request holds it. Set authorization and Set header are the Multi-request edits.
_Avoid_: bulk edit (that is a grid's edit-as-text mode), batch edit, mass update, apply to all, inherited auth, default headers

**Shared authorization**:
The authorization that the other requests of a Request file agree on: every one that has an authorization has the same one, turned on.
A new request in that file starts with it, and with each **Shared header**, a header every other request of the file has with the same value. It is read from the file each time, never stored.
_Avoid_: default authorization, inherited auth, folder default

**Discard changes**:
Throwing away the unsaved edits of a request, of a Request file, or of every Request file in a folder or the Explorer selection, so each reads again as it is on disk.
Saved edits aren't touched: HttpDesk knows nothing of version control, so this never means reverting to a commit.
_Avoid_: revert (that is Revert to last valid, for text that doesn't parse), reset, git discard

**Orphaned tab**:
An open tab whose request no longer exists in the file on disk (the file was deleted, or the request was changed beyond recognition by another editor).
It keeps the user's edits and last response, and saving writes the request back into the file.
_Avoid_: stale tab, dead tab

### Terminal

**Terminal**:
A shell the user started inside HttpDesk, running in the workspace folder.
It belongs to the workspace: it ends when another workspace opens or HttpDesk quits, and never comes back after a restart. It isn't gated by Trusted workspace: it starts only when the user opens one, and what runs in it is the user's doing. A Terminal send is gated like any send.
_Avoid_: shell session, console, session

**Terminal name**:
A name the user gave a Terminal, shown on its tab in place of anything else: its Terminal title, the program running in it, its shell.
It lasts only as long as its Terminal and is never written to disk; clearing it gives the tab back to those. Names needn't be unique. The bottom bar and the warning about running programs still speak of programs, not Terminal names.
_Avoid_: tab name, custom name, label

**Terminal title**:
What a program running in a Terminal asked its tab to say, shown there unless the Terminal has a Terminal name.
It counts only while a program other than the shell is running: a shell's own title is ignored, and a program's is dropped when it ends. On Windows, which can't tell what is running, it stays until a program clears it. It is text from the Terminal's output, so it is shown as plain text and nothing more; the bottom bar and the warning about running programs don't use it.
_Avoid_: window title, tab title, Terminal name (which is the user's)

**Agent instructions**:
A short block that HttpDesk writes, only when the user asks, into the agent instruction file of a workspace folder (ADR-0017). It tells agents working there to run `httpdesk guide` before editing Request files and `httpdesk check` before finishing, and copies nothing from the guide.
_Avoid_: agent pointer, AGENTS.md snippet, skill

**Ask agent**:
Starting the user's own agent from the window, in a new Terminal, with a prompt about what the user was looking at (a response, a problem, a request) and what they want done.
The prompt names where to look and never holds values; the agent reads the details through `httpdesk`. HttpDesk itself never calls a model (ADR-0018).
_Avoid_: AI assistant, chat, copilot, ask AI

**Agent command**:
The command line, chosen once by the user, that Ask agent and Start Agent type into a new Terminal's shell to start their agent: with a prompt where it holds `{prompt}` (Ask agent), or without it (Start Agent). A preset for a known agent, or one of their own.
_Avoid_: agent path, agent binary, AI provider

**Start Agent**:
Starting the user's own agent in a new Terminal with no prompt, as if they had typed its Agent command themselves (View menu, ⇧⌘A). Ask agent's prompt-free sibling (ADR-0018).
_Avoid_: launch agent, new agent session, agent terminal

**Terminal panel**:
The bottom panel that holds the workspace's Terminals, one tab each.
Hiding it leaves its Terminals running. It is picked in the panel switcher, the row of panel names at the top of the bottom panel area.
_Avoid_: terminal drawer, console

**Active Terminal**:
The Terminal the Terminal panel shows, its tab the selected one. Showing the Terminal panel, or clicking Terminal in the panel switcher, puts focus in it.
_Avoid_: current terminal, selected terminal

**Panel preview**:
What a bottom bar slot shows of its panel, in a card above it, while the user points at the slot or focuses it from the keyboard: what is in the panel now, or what the panel is for while it is empty, and Open panel, at its normal size or as a Filled panel. The panel itself stays closed; the one already open has none.
It never shows a Global variable's value, and never starts a Terminal.
_Avoid_: preview (alone, confused with the Preview tab), peek, hover card

**Filled panel**:
A panel below the requests made to cover the request and response, with the request tabs, sidebar and bottom bar still in view. It goes back to the size it had when the user asks, or turns to something it covers: a request tab, a request in the Explorer, their own Send, a problem, the `.http` source. A Terminal send or Terminal run leaves it filled. Closed, it next opens at its normal size.
_Avoid_: maximized panel, full-screen panel

### OpenAPI

**OpenAPI import**:
The Request files generated from one OpenAPI specification into one folder, together with what produced them: the spec's source, the import's options and the operations picked.
A folder holds at most one; its Request files are those directly in it, not in its subfolders.
Each generated request belongs to its operation through its `# @name`; a request whose name the user changed, or that the user added, belongs to the user, not to the import.
_Avoid_: collection, generated set, sync, re-import

**Update import**:
Bringing an OpenAPI import up to date with its specification while keeping what the user has changed: what only the spec changed is updated, what only the user changed is kept, and where both changed the same thing the user decides.
It is distinct from **Replace**, which writes the generated files again over whatever is there.
When the folder's import was made from a specification of another title, the wizard warns, naming both, and suggests another folder; it doesn't block the update, since a renamed specification is still the same API.
_Avoid_: re-import, regenerate, sync, refresh

### Help

**Keyboard Shortcuts**:
The window that lists every app command that has a shortcut, with its keys on the user's OS, grouped by the menu the command is in, plus HttpDesk's own keys in the request editors.
It only shows keys; it doesn't change them, and commands without a shortcut aren't in it.
_Avoid_: hotkey menu, cheat sheet, keymap

### Distribution

**Standalone build**:
The Windows HttpDesk that is a single program file, run without installing.
It keeps its settings where the installed HttpDesk does, so the two share them. It tells the user when a newer version is out but never installs one; they download it themselves.
_Avoid_: portable build, portable exe (Portability means sharing `.http` files with other editors)
