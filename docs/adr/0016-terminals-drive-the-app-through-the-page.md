---
status: accepted
---

# Terminals drive the app through the page, over a local socket

Agents running in a Terminal (ADR-0012) could only write files: they couldn't send a request or see the app's state. The `httpdesk` CLI now reaches the running app over a local socket, and every command it sends is forwarded to the page, which handles it like a menu command (ADR-0005) and replies. Nothing calls the send code in the shell directly. The send flow's rules live in the page (the trust prompt, the Production environment confirmation, the Prompt variable dialog, History, the response view), so going through it applies them without a second copy, and the user sees everything a Terminal does: a Terminal send is shown in the window and marked with its Terminal in History.

## What the boundary protects

A program in a Terminal already has the user's shell: it can call any URL with `curl` and read the private environment file. The socket and its token therefore don't sandbox that program. They keep out other processes and web pages, and they say which Terminal asked. The app's rules on a Terminal send keep the user in the loop; masking Secrets in what goes back and refusing a second send of a request already sending are courtesy and visibility, not security controls. There is no rate limit.

## How it is set up

- **One socket per running HttpDesk**, since a window holds one workspace: a Unix domain socket in a folder only the user can read (under `$XDG_RUNTIME_DIR` or `$TMPDIR`, not the config folder, whose path nears macOS's 104-byte limit), or on Windows a randomly named pipe whose ACL admits only the current user and no remote client.
- **One random token per Terminal**, given to its shell as `HTTPDESK_TOKEN` beside `HTTPDESK_SOCKET`, valid until that Terminal closes. Opening another workspace closes every Terminal, so every token ends with it.
- **JSON lines**, one request and one reply per connection, each request carrying an integer protocol version. An unknown version is answered with an error that says to open a new Terminal.
- **One app setting, on by default, turns it off**: no socket is created and the variables aren't set, and the CLI works on files alone, as it does outside HttpDesk.
- **Commands are handled one at a time.** When a send needs the user, the app's own dialog says which Terminal asked and the CLI waits with no timeout; interrupting the CLI closes the dialog and cancels.

## What a Terminal can't do

- Change trust, settings or environment files.
- Change the selected environment. A send uses the user's selection; naming another environment is refused, so the user is never left on an environment they didn't pick.
- Send a request whose tab has unsaved edits: it is refused, since neither the tab's text nor the file's is what both sides expect.
- Act while the page isn't ready. Commands fail then; nothing works headless.

## Considered options

- **Call the shell's send code from the socket server.** Rejected: it bypasses the page's rules unless they are rebuilt in Rust, and the user wouldn't see what was sent.
- **A localhost TCP port.** Rejected: web pages can reach those (DNS rebinding).
- **An MCP server.** Rejected for now: every terminal agent can run a CLI, and MCP could wrap it later.
- **A deep-link handler (`httpdesk://…`).** Rejected: one-way, with no result back.
- **Letting a Terminal select the environment.** Rejected: an agent that selects production and stops leaves the user sending to production unawares.

## Consequences

- HttpDesk now accepts commands from outside its window, where before nothing could reach a running instance.
- History records sends the user didn't press Send for; each says which Terminal made it. `# @no-log` and the History switch apply as before.
- A request a Terminal sends that isn't open opens in the Preview tab, and that send doesn't make it a kept tab.
