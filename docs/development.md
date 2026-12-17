# Development and releases

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

Use `./quill` to run the source checkout. Changes in the checkout do not update
an installed copy. See [CONTRIBUTING.md](../CONTRIBUTING.md) for setup and checks.

## Token cost

Quill exists partly to save an agent tokens, and the offline suite proves it.
For ten jobs (C1–C10: reading an issue tree, listing ready issues, cascade
close, move, worktree create, list, sweep and land, commit, and opening a pull
request), `test_cost.ts` measures the **token cost** of the quill command and
of its **baseline route**, the cheapest plain `git` or `gh` calls an agent
would make instead. A job's cost is the tokens of the commands typed and the
output read, plus `PER_CALL_TOKENS` (50) per call, plus, for commit and pull
request, the diff the agent would read and the text it would write. Quill's
own AI provider tokens are reported apart, never in the agent's total. Tokens
are estimated as UTF-8 bytes ÷ `BYTES_PER_TOKEN` (2.2, the ratio measured with
`--exact`). Offline measurements count each Quill status timestamp with a
one-digit hour so local time and time zone cannot change the byte count.

`test_fixtures/cost/budget.json` holds each job's budget. The suite fails with
`C<n> costs <q> tokens, budget <b>` when a command grows, and with
`C<n> costs <q> tokens, baseline <g>: not cheaper` when a command stops beating
its baseline, unless the job is listed as a known loss with its issue. When a
command gets cheaper, it passes and prints
`C<n> now <q> tokens, budget <b>: lower the budget`. Only the maintainer raises
a budget.

`./scripts/measure [--repo <path>] [--issue <n>]` prints the same comparison as
a table, reading C1, C2 and C6 live from a repository (read-only on GitHub) and
running the rest offline.

- `--exact [--model <m>]` counts input tokens through Claude Code on your
  subscription (`haiku` by default) instead of estimating, and prints the
  observed bytes per token. It uses the lowest of three empty-input counts and
  retries negative differences twice. Three negative differences for the same
  text exit 1 with
  `Claude Code reported fewer input tokens than for empty text`.
- `--record` writes the C1 and C2 GitHub fixtures from a public repository and
  prints `Wrote <path>` for each. For a private repository it exits 1 without
  writing and prints
  `Record blocked: <owner>/<repo> is private; fixtures would publish its issues.`

Maintainers use `./deploy` to commit and publish all working-tree changes.
It runs `./scripts/check --live`, verifies an isolated install, commits and
pushes the changes, publishes the release, then updates the local installation.
`./deploy --resume` continues a failed release.
See the [release guide](releasing.md) for version selection, prerequisites,
publication boundaries, and recovery.

Plain `./deploy` keeps an unpublished prepared version. If the current version
is already published or tagged remotely, it increments the patch version.
`./deploy --no-bump` requires an unpublished current version.
