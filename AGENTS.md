# AGENTS.md

Read [CONSTRAINTS.md](CONSTRAINTS.md) before changing code: it is the definition of done. Never weaken it to make a change pass.

`./scripts/check` runs `test_tui_real.ts`, which drives the pinned fzf in a real pseudo-terminal. A sandbox without terminal access fails it with `operation not permitted`, which is not a regression: run the full check with scoped terminal access, and if that approval is missing, say so before starting the check.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for khgs2411/quillmit, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
