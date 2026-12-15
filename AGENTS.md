# AGENTS.md

Read [CONSTRAINTS.md](CONSTRAINTS.md) before changing code: it is the definition of done. Never weaken it to make a change pass.

The user documentation is canonical: `README.md` is the front door, and the reference pages it links (`docs/usage.md`, `docs/configuration.md`, `docs/worktrees.md`, `docs/issues.md`, `docs/install.md`, `docs/development.md`, `docs/troubleshooting.md`, `docs/releasing.md`) hold the documented contract. A behaviour change updates the page that owns it.

`./scripts/check` runs `test_tui_real.ts`, which drives the pinned fzf in a real pseudo-terminal. A sandbox without terminal access fails it with `operation not permitted`, which is not a regression: run the full check with scoped terminal access, and if that approval is missing, say so before starting the check.

## Agent skills

### Issue tracker

Tickets live in GitHub Issues on `khgs2411/quillmit`.
PRs as triage input: no

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Shipping

The lead agent carries finished, verified work all the way without a separate request: each ticket lands on the working branch as one squashed commit, the working branch reaches `master` with `git merge --no-ff` or a PR merged with a merge commit (never a fast-forward), and the release runs as [docs/releasing.md](docs/releasing.md) says, ending installed locally.
