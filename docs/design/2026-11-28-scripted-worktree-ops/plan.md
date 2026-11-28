# Implementation plan: scripted worktree operations

Source spec: [SPEC.md](SPEC.md) (approved 2026-11-28). The decisions it rests
on are recorded in [ADR 0003](../../adr/0003-worktree-branches-record-base-and-start-in-git-config.md)
and [ADR 0004](../../adr/0004-quill-merges-and-deletes-only-what-it-proves-merged.md).

Tasks are tracked in GitHub Issues on khgs2411/quillmit, and this list is
their ordered index. Every task clears [CONSTRAINTS.md](../../../CONSTRAINTS.md).
Each one documents its own flags and output lines in the README and the
usage text in `quill`, so the contract rule holds after every merge.

## Overview

Five tasks extend `quill worktree`:
- naming and base recording in `create`
- the merged check and `remove --delete-branch`
- `land`
- `sweep`
- the Agent Guide

All of them touch `scripts/worktree` and `quill`'s parser, so they run in
sequence on one working branch, `feature/scripted-worktree-ops`. The riskiest
piece, the merged check that decides deletion, comes second, right after the
data it needs exists.

## Dependency graph

```
T1 create: naming, base and start record
 └── T2 merged check + remove --delete-branch / --delete-remote / --discard-ignored
      ├── T3 land            (uses T2's remove path for cleanup)
      └── T4 sweep           (uses T2's merged check and remove path)
           └── T5 Agent Guide, CONTRIBUTING lists
```

T3 and T4 don't depend on each other, but both edit `worktree_main`, the
parser and the same test file, so they run one after the other.

## Task list

### Phase 1: Foundation

- [ ] **T1 (#6) Kinded branch names and the base record** (I1, D3, D5, D6, D7).
  Flagged: public contract. Size M: `quill`, `scripts/worktree`,
  `test_worktree.py`, `README.md`.
  - Adds `--kind`, `--prefix` and `--topic`, with their exclusivity and slug
    rules.
  - Gives the AI the kind list.
  - Writes `quill-base` and `quill-start` per I1.4, and prints the `Base:`
    line.
  - Verified at S1, S2 and S6.
- [ ] **T2 (#7) The merged check and `remove --delete-branch`** (I2, I3, D1, D8,
  D9, D10). Flagged: public contract and the removal guards. Size M:
  `scripts/worktree`, `quill`, `test_worktree.py`, `README.md`.
  - Adds the merged check: no commits, ancestry, `gh`, the legacy rule and a
    missing base.
  - Adds `--delete-branch`, `--delete-remote` and `--discard-ignored`.
  - Plain `remove` output stays byte-identical.
  - Verified at S4.

### Checkpoint A (#8): Liad reviews the guard change

This is a ticket assigned to Liad, labelled `ready-for-human`. T1 and T2 block
it, and it blocks T3. It checks that `remove` without new flags is unchanged,
and that the merged check matches ADR 0004.

### Phase 2: Commands

- [ ] **T3 (#9) `land`** (I4, Flow A, D2). Flagged: public contract. Size M:
  `scripts/worktree`, `quill`, `test_worktree.py`, `README.md`.
  - Checks before the merge, then a `--no-commit` merge, verify and commit.
  - Aborts on a conflict or a failing verify.
  - Cleans up through T2's remove path unless `--keep` is passed.
  - A re-run after a failed cleanup finishes the job.
  - Verified at S3 and S6.
- [ ] **T4 (#10) `sweep`** (I5, Flow B). Flagged: public contract. Size M:
  `scripts/worktree`, `quill`, `test_worktree.py`, `README.md`.
  - Takes only candidates with a recorded base, fetches once, and checks each
    with T2's merged check.
  - Prints `swept` and `kept` lines, supports `--dry-run`, and fails on a
    `gh` error.
  - Verified at S5 and S6.

### Phase 3: Agents

- [ ] **T5 (#11) Agent Guide and contributor docs**. Not flagged. Size S:
  `QUILLMIT.md`, `CONTRIBUTING.md`, `README.md`.
  - Adds a Worktrees section to `QUILLMIT.md` naming `create --kind/--prefix
    --topic`, `land`, `sweep` and `remove --delete-branch`.
  - Updates CONTRIBUTING's layout and test lists.
  - Replaces the README's `fix/retries` example with a kinded name.
  - Verified with `./scripts/check` and a review of the docs against the
    usage text.

- [ ] **T6 (#12) Gitleaks in CI**. Not flagged. Size XS:
  `.github/workflows/test.yml`, `CONSTRAINTS.md`.
  - Adds a step that runs `gitleaks dir . --redact --no-banner` on both OS
    runners.
  - The Secrets row's "Runs at" becomes "task end, and CI".
  - Verified locally: the exact CI command fails on a planted fake secret and
    passes on the clean tree. CI only runs on pushes to `master`, so the CI
    proof is the push in the release below.

### Checkpoint: complete, shipped the quillmit way

Each ticket is one commit on the working branch, which reaches `master` as a
`--no-ff` merge or through a PR merged properly, never a fast-forward. quillmit
releases through `./deploy`, as set out in
[docs/releasing.md](../../releasing.md). This effort follows that, not the
tenet effort-close route:

1. **Each ticket lands as one commit.** Every worker branch is squashed onto
   `feature/scripted-worktree-ops` with a message from the checkout's
   `./quill`, so the working branch is linear, one commit per ticket.
2. **Close.**
   - All tickets are closed, and `./scripts/check` passes on the working
     branch.
   - The effort review runs on Opus over the whole branch against `master`.
   - The working branch is merged into `master` with `git merge --no-ff`, or
     through a PR that is merged properly. `master` is never fast-forwarded.
3. **Release.** From the main checkout on `master`, run `./deploy --minor`,
   which releases 0.8.0. It:
   - runs `./scripts/check --live`
   - commits the version
   - pushes `master` and waits for `test.yml`
   - tags and publishes `v0.8.0`
   - installs it locally, which refreshes the Agent Guide
4. **After.**
   - Confirm `quill --version` prints 0.8.0, and
     `quill worktree sweep --dry-run` runs.
   - Remove the effort's worktree and branch.
   - Then open the tenet follow-up that reshapes khgs2411/tenet#244.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| The merged check deletes a branch that holds unmerged work | High | Built second, so the bug surfaces early. S4 and S5 cover fresh, legacy, squash-merged and missing-base cases. Checkpoint A is a human review |
| `--verify` quoting breaks on spaces or dashes | Medium | It gets its own parser case. S3 runs a verify with both |
| `gh` output format drift | Medium | Only the exit status and the count of returned PRs are read. S4 and S5 fake `gh` |
| Four tasks editing the same parser conflict | Low | They run in sequence on one working branch |
| `land` runs in a worktree whose deps differ from the branch's | Low | The verify runs in the base's worktree, as the spec states. The caller owns its setup |

## Open questions

None. Gitleaks in CI was approved as T6.
