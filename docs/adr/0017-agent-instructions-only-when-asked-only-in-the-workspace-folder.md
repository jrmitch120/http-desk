---
status: accepted
---

# Agent instructions are written only when the user asks, only in the workspace folder

An agent in a Terminal can't use `httpdesk` well until it knows the program exists, and nothing told it so: the user had to say "run `httpdesk guide`" in every conversation. HttpDesk now writes **Agent instructions**, a short marked block pointing at `httpdesk guide` and `httpdesk check`, into the workspace folder's `AGENTS.md`, and, where Claude Code would read a `CLAUDE.md` instead (one in that folder or above it), an `@AGENTS.md` import into the workspace folder's `CLAUDE.md`. It does so only from *File → Add Agent Instructions…*, after a dialog has shown every file it creates or changes and the text it adds; and it writes nowhere but the workspace folder, never the repository root, a folder above, or the user's home.

These are the user's own files, often committed and shared with a team. Writing into them unasked, or above the folder HttpDesk was opened on, would change instructions for code HttpDesk knows nothing about. A workspace folder is the collection the user chose to open, so instructions there sit beside the `.http` files they are about, and agents started in that folder (as a Terminal's are) read them.

## How it is kept safe to run again

- The block sits between `<!-- httpdesk -->` and `<!-- /httpdesk -->` lines. Running the command again replaces only what is between them, so a file holds one current copy; every other byte, line endings included, is kept.
- The dialog shows the shell's plan, and the write refuses a plan the disk no longer gives, so what is written is what was shown.
- The block's text points at the guide and copies nothing from it (the guide stays the one copy of HttpDesk's syntax for agents).

## Considered options

- **Write them when a workspace opens, or the first time a Terminal starts.** Rejected: HttpDesk would edit a repository's agent files without being asked. A one-time hint in the Terminal panel offers the command instead.
- **The repository root's `AGENTS.md`.** Rejected: it applies to the whole repository, most of which isn't the collection, and it is often owned by people who never open HttpDesk. Codex and Copilot read `AGENTS.md` files from the root down to the folder they start in, so the workspace folder's is found anyway.
- **A skill in `~/.claude/skills` (or another agent's home folder).** Rejected: it is outside every workspace, applies to every project on the machine, and is specific to one agent.
- **`GEMINI.md` and `.cursor/rules`.** Rejected: one file each per agent, to keep in step. The dialog says Gemini CLI reads `AGENTS.md` once its `context.fileName` names it.
- **Copy the guide into the block.** Rejected: two copies drift; the block says to run `httpdesk guide`.

## Consequences

- An agent started outside the workspace folder (at the repository root, say) may not see the instructions. That is the price of not writing above it.
- The marker lines are a format HttpDesk now has to keep reading in files it wrote in earlier versions.
