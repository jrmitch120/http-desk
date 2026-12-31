## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `jrmitch120/http-desk`, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Secrets

`http-client.private.env.json` files hold real credentials: never print their contents. Search with tools that skip git-ignored files (`rg`, `git grep --untracked`), not `grep -r`. `scripts/agent-secret-guard.mjs` enforces this in Claude Code and GitHub Copilot CLI.
