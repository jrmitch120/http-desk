# Terminals are user-started shells, outside workspace trust

A Terminal is the user's own login shell (`$SHELL -l`; on Windows `pwsh.exe`, else `powershell.exe`) running in a real PTY, opened in the workspace folder and shown with xterm.js. It is HttpDesk's first child process, even though ADR-0008 kept scripts in-process so they get no process APIs. The two don't conflict: a script is code from a file someone else wrote, run because a request was sent, and a Terminal runs only what the user types. A Terminal is therefore not gated by Trusted workspaces. Instead it starts only when the user opens one: restoring a workspace never starts a shell, and Terminals are never restored after a restart. Its lifetime is the workspace's. Opening another workspace or quitting ends every Terminal, killing and reaping its process, and asks first if one is running a program other than its shell (on macOS and Linux; Windows can't tell). The main use is running full-screen programs such as Claude Code next to the collection, so the emulator has to be a complete one, not a command line imitated in the page.

The backend uses `portable-pty` (ConPTY on Windows). Each Terminal streams its output to the page over its own `ipc::Channel`, in batches. Writes go through without a lock shared by every Terminal. This avoids what we saw in an earlier implementation, where each read was a separate global base64 event and one blocked write stalled every terminal.

## Considered options

- **Gate Terminals behind Trusted workspaces.** Rejected: trust means "run code from these files", and a shell the user drives isn't that. A cloned repository's `.envrc` or prompt hooks can still run when a shell starts there, which is why a shell never starts without the user opening it.
- **Open the OS terminal app instead.** Cheap, but it leaves HttpDesk, and Claude Code ends up in a window that can't sit beside the requests it is editing. Rejected.
- **Command autocomplete drawn over the terminal.** Dropped: it guesses the prompt from the screen, gets in the way of full-screen programs, and the shell's own completion already works in a real PTY.

## Consequences

- HttpDesk now spawns processes and has to clean them up on workspace switch, on quit and on page reload.
- Nothing about Terminals is in the Layout, History or Session; their scrollback is never written to disk.
- Opening a URL from Terminal output goes through a shell-side command that accepts only `http`/`https`; the opener plugin's URL permission stays limited to the GitHub repo.

## Amendment: "only what the user types" becomes "the user's doing"

The reason above, that a Terminal runs only what the user types, stopped being true as soon as an agent such as Claude Code ran in one. The reason that holds is that a Terminal starts only when the user opens one, and what runs in it is the user's doing. Terminals stay outside Trusted workspaces. A program in a Terminal can now ask the app to act ([ADR-0016](0016-terminals-drive-the-app-through-the-page.md)); what it asks for goes through the page, so a Terminal send is gated by trust like any send.

## Amendment: Ask agent opens a Terminal for the user

"A Terminal starts only when the user opens one" now has one more way in: Ask agent opens a new Terminal and types the user's Agent command into its shell ([ADR-0018](0018-ask-agent-launches-the-users-agent.md)). It is still the user's doing: nothing starts until they confirm the popover, which shows what will be started and, on request, what the agent will be told. *Start Agent* (View menu, ⇧⌘A) is one more: it starts the chosen agent with no prompt and no popover, an explicit command like New Terminal. Restoring a workspace still never starts a shell, and such a Terminal is, like any other, outside Trusted workspaces.
