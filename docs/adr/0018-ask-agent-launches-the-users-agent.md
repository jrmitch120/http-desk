---
status: accepted
---

# Ask agent launches the user's own agent in a Terminal; HttpDesk never calls a model

Agents in Terminals can now check files and drive the window (ADR-0016), but only once the user has started one and told it what to look at. Ask agent closes that loop from the window's side: from a response, a problem or a request, it opens a new Terminal and types the user's own Agent command into its shell, with a prompt naming what to look at. HttpDesk holds no API key, picks no model and shows no output of its own; the agent does its work through the `httpdesk` CLI, so trust, the Production confirmation and masking apply as for any Terminal send.

- **A new Terminal, its login shell, the command typed in.** The user's PATH, version managers and shell setup apply as when they type it themselves, the command is visible in the Terminal, and the shell is still there when the agent exits. This amends ADR-0012's "a Terminal starts only when the user opens one": Ask agent opens one, because the user asked for it in the popover that shows what will be started. *Start Agent* (View menu, ⇧⌘A) opens one too, with no prompt and no popover: like New Terminal, the user's own command is the ask.
- **The agent is chosen as it starts.** With no Agent command saved, the popover starts on Claude Code, named on its button ("Ask Claude Code"), and its ▾ picks another; what it starts is saved then. This replaces the first design's separate first-use question: the button already shows the choice, and Cancel saves nothing. *Start Agent* with none saved starts Claude Code too and saves it: it first opened Settings at the Agent command instead, which read as the shortcut opening the wrong window, and the agent it starts shows its command in the Terminal, where a missing one fails as typing it would. What the agent is told is folded behind "See what it's told", one click away, since the heading already says what it's about.
- **The prompt holds references, never values.** A typed command goes into the shell's history file and is visible to other processes while it runs, so the prompt names the file, request, environment and status line, and the agent reads the rest with `httpdesk`, which masks Secrets and prompt answers.

## Considered options

- **A built-in assistant panel calling a model API.** Rejected: it would need keys, model choice, billing and a second way to act on the workspace beside the CLI, and it would compete with the agents users already run. Launching theirs reuses everything ADR-0016 built.
- **Start the agent program as the Terminal's process, with no shell.** Rejected: it misses PATH entries the shell's startup files add (nvm, asdf, Homebrew), so the agent often isn't found.
- **Type the prompt into a Terminal where an agent is already running.** Rejected: HttpDesk can't tell what that program is doing, and could type into the middle of the user's own input.
- **Put the response in the prompt.** Rejected: it would write response data, which can hold secrets, into shell history.
