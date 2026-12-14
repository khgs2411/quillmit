# Constraints

Last reviewed: 2026-12-14 by Liad

The definition of done for any change to quillmit. A change clears every row
before it is handed back. This file is never weakened to make a change pass.

## Floor (always enforced)

- **Tests stay.** No test is skipped, deleted or loosened (assertions removed,
  expected output broadened) without a reason in the commit message.
- **Guards stay.** No existing worktree removal check is weakened. These checks
  are what make quill safe to hand to an agent. A new command may skip a check
  only where its spec proves the check redundant, as `--delete-branch` skips
  the upstream check for a branch proven merged.
- **No secrets** in source or history.
- **The contract is documented.** Every public flag, exit code and output line
  appears in the README or a reference page under `docs/` that it links, and
  `QUILLMIT.md` covers what agents call, because agents parse quill's output.
  Hyrum's law applies here.

## Enforced with commands

| Dimension | Rule | Checked by | Runs at |
| --- | --- | --- | --- |
| Behaviour | Every suite passes: syntax, CLI, release, PR and worktree contracts, real terminal tests | `./scripts/check` | task end, and CI on macOS and Ubuntu |
| Live AI | The live smoke tests pass | `./scripts/check --live` | before every release (`deploy` runs it) |
| Secrets | No findings | `gitleaks dir . --redact --no-banner` | task end, and CI |

The first two rows are this project's own suites. Gitleaks is the outside
opinion. Always run it with `--redact`, so a matched value never reaches a
transcript.

## Checked at review

These rules have no command. The reviewer checks the diff for them:

- The floor's guard rule: compare the removal checks in `scripts/worktree/`
  with the branch point.
- The contract rule: every flag added in `quill`'s parser appears in the
  README or a reference page it links, and in the usage text.

## Measured, not yet enforced

- **Gate speed:** `./scripts/check` (offline) finishes in 30 seconds or less on
  a 14-core maintainer machine (27s after #34, from 280s). Measured by
  `time ./scripts/check`; nothing fails the build over it yet, so a change that
  slows it past 30s is a regression to report in its handoff. Speed never
  comes from skipping, deleting or loosening a test.

## Exceptions

None.
