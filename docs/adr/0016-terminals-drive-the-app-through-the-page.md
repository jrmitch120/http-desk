---
status: accepted
---

# Terminals drive the app through the page, over a local socket

Agents running in a Terminal (ADR-0012) could only write files: they couldn't send a request or see the app's state. The `httpdesk` CLI now reaches the running app over a local socket, and every command it sends is forwarded to the page, which handles it like a menu command (ADR-0005) and replies. Nothing calls the send code in the shell directly. The send flow's rules live in the page (the trust prompt, the Production environment confirmation, the Prompt variable dialog, History, the response view), so going through it applies them without a second copy, and the user sees everything a Terminal does: a Terminal send is shown in the window and marked with its Terminal in History.

## What the boundary protects

A program in a Terminal already has the user's shell: it can call any URL with `curl` and read the private environment file. The socket and its token therefore don't sandbox that program. They keep out other processes and web pages, and they say which Terminal asked. The app's rules on a Terminal send keep the user in the loop; masking Secrets in what goes back and refusing a second send of a request already sending are courtesy and visibility, not security controls. There is no rate limit.

**Amended (#346): values only the Session holds.** "Already has the user's shell" covers what is on disk. It doesn't cover the answers the user typed for Prompt variables, which are never saved, or Acquired tokens, which for an interactive grant stand for the user's own sign-in. Before this amendment a program could get either by pointing a request at a server of its own (in the `.http` file, or through the environment file) and sending it again: the remembered answer and the held token were used without asking. The rule now: **in a Terminal send, a value only the Session holds goes without asking only to a server it has already gone to in this Session; a new server asks.** A server is an origin, the scheme, host and port of the URL the request resolves to.

- Every send notes the servers its remembered Prompt answers and its tokens went to. The user's own sends are never stopped, so every server they go to counts.
- A Terminal send whose answers would go to a new server shows the Prompt form again, naming the Terminal and the host, with the fields empty. One whose token would go to a new server asks in a confirmation naming the Terminal, the Auth configuration and the host. Allowing adds the server; Cancel sends nothing and is refused as declined.
- The page asks before the send, from the URL as it resolves then. The core checks again on the URL as sent, after the pre-request script and the environment file had their say, and stops the send before anything goes out (`NewServer`).
- An answer typed for this very send, or a token just acquired, goes where that send goes.
- The servers are forgotten with the answers and tokens: Clear Session…, another workspace, quit.

It doesn't cover a value taken out through a server the user did allow (in a path on that host, say), or anything on disk. Masking stays a courtesy; the server rule is the control.

## How it is set up

- **One socket per running HttpDesk**, since a window holds one workspace: a Unix domain socket in a folder only the user can read (under `$XDG_RUNTIME_DIR` or `$TMPDIR`, not the config folder, whose path nears macOS's 104-byte limit), or on Windows a randomly named pipe whose ACL admits only the current user and no remote client.
- **One random token per Terminal**, given to its shell as `HTTPDESK_TOKEN` beside `HTTPDESK_SOCKET`, valid until that Terminal closes. Opening another workspace closes every Terminal, so every token ends with it.
- **JSON lines**, one request and one reply per connection, each request carrying an integer protocol version. An unknown version is answered with an error that says to open a new Terminal.
- **When the shared folder is someone else's, a new private folder (#350).** Without `$XDG_RUNTIME_DIR` (and off macOS, whose `$TMPDIR` is the user's own) the folder is `httpdesk-<uid>` under `/tmp`, which another local user can create first. The app still refuses a folder that isn't a real folder of its user's (another user's, or a link), and then makes a new one beside it, `httpdesk-<uid>-<random>`, with `mkdir` at mode `0700`, and puts the socket there. Only a folder this call created is used: if the name is taken, it isn't ours, and another random name is tried. This keeps the guarantee the folder gives (no other user can reach the socket) and takes away a squatter's way to stop Terminal access: in `/tmp`, sticky, no one else can rename or remove the new folder, and the name can't be guessed in advance. The CLI never looks for the folder, since `HTTPDESK_SOCKET` names the socket, so its name needn't be known. The new folder is removed with the socket; one a crash leaves behind is empty and the system's temp cleaning takes it.
- **When the socket can't be opened, the app says so (#350).** For any other reason (a path over the socket length limit, a base folder that can't be written), and when the new folder can't be made either, the reason is kept while the switch is on: Settings → General shows it beside the switch, and a Terminal's shell gets it as `HTTPDESK_UNAVAILABLE` instead of the socket and token, so `httpdesk` says access isn't available and why (exit 3) rather than that this isn't a Terminal in HttpDesk.
- **One app setting, on by default, turns it off**: no socket is created and the variables aren't set, and the CLI works on files alone, as it does outside HttpDesk.
- **Commands are handled one at a time.** When a send needs the user, the app's own dialog says which Terminal asked and the CLI waits with no timeout; interrupting the CLI closes the dialog and cancels.

**Amended: a send can outlive the wait for it.** An agent's harness often stops a command after a minute or two, and a hang-up looks the same as Ctrl+C, so a Production confirmation or a Prompt form could disappear from under the user, along with what they were typing. `send` now takes `--wait <seconds>`. When that time runs out before the send finishes, the CLI exits 5 (pending), saying why: the user hasn't answered a dialog yet, or the server hasn't replied. The send becomes a **Pending send**: it carries on in the window and is the user's to finish or cancel, even after its Terminal closes. `response` reports the request's latest send, so after a Pending send it says pending, declined, cancelled or failed rather than showing an older response, and `response --wait` waits for it. Without `--wait`, `send` still waits until the send finishes, and ending the CLI while it waits still cancels.

## What a Terminal can't do

- Change trust, settings or environment files.
- Change the selected environment. A send uses the user's selection; naming another environment is refused, so the user is never left on an environment they didn't pick.
- Send a request whose tab has unsaved edits: it is refused, since neither the tab's text nor the file's is what both sides expect.
- Act while the page isn't ready. Commands fail then; nothing works headless.

## Considered options

- **Session-only values: accept that a Terminal can obtain them, and say so (#346).** Rejected: a typed answer or a sign-in token isn't on disk, so "already has the user's shell" doesn't cover it.
- **Ask for a remembered Prompt answer on every Terminal send.** Rejected: an agent re-sending the same request while it works would raise a form each time. Keyed to the server, re-sends ask nothing.
- **Forget an answer when the request's text changes.** Rejected: the program can move a request without touching the `.http` file, through the environment file.

- **Squatted socket folder: refuse and only say so (#350).** Rejected: the refusal is right, but it leaves any local user able to switch off another's Terminal access by making one folder. A new, randomly named folder made with `0700` is as private as the shared one, so falling back to it gives nothing away.
- **Squatted socket folder: a folder in the config folder instead.** Rejected: its path nears macOS's 104-byte socket limit, which is why the socket isn't there to begin with.

- **Call the shell's send code from the socket server.** Rejected: it bypasses the page's rules unless they are rebuilt in Rust, and the user wouldn't see what was sent.
- **A localhost TCP port.** Rejected: web pages can reach those (DNS rebinding).
- **An MCP server.** Rejected for now: every terminal agent can run a CLI, and MCP could wrap it later.
- **A deep-link handler (`httpdesk://…`).** Rejected: one-way, with no result back.
- **Cancel the send when `--wait` runs out.** Rejected: the dialog belongs to the user, who may be halfway through answering it; an agent that gives up shouldn't take it away from them.
- **A default time limit on `send`.** Rejected: `send` keeps finishing with the send unless asked otherwise. The guide tells agents to pass `--wait` shorter than their harness's limit.
- **Letting a Terminal select the environment.** Rejected: an agent that selects production and stops leaves the user sending to production unawares.

## Consequences

- HttpDesk now accepts commands from outside its window, where before nothing could reach a running instance.
- History records sends the user didn't press Send for; each says which Terminal made it. `# @no-log` and the History switch apply as before.
- A request a Terminal sends that isn't open opens in the Preview tab, and that send doesn't make it a kept tab.
