# Spec: Scripted worktree operations — V1

Status: approved 2026-11-28

## Objective

Agents and people repeat the same few git operations around a worktree. They
cut a branch with a conventional name, merge it back once it's reviewed, and
clean up what has merged. Each tool and agent skill carries its own recipe
for these today. Liad's agent framework (tenet) has three of them, two run by
a subagent at a time.

This effort makes them `quill worktree` commands that need no AI: one place,
one naming pattern, and the safety checks `remove` already applies.

**Users.** A script or agent calling quill with flags and `--no-preview`, and a
person at a terminal. Both read the same output.

**Generic by design.** Quill ships good-pattern defaults: worktrees under
`.worktrees/<branch>`, and four branch kinds. Anything more specific, such as
a team's own prefix, goes through a flag. No caller's conventions are built
in.

### Assumptions (correct any before approval)

1. **Branches only.** A recorded base is a local branch name, never a commit.
   Merging targets the base's local branch.
2. **One merge style.** `land` makes a `--no-ff` merge commit. Squash and
   rebase landing are GitHub's job, through a PR, and `sweep` recognises their
   result afterwards.
3. **No pushing.** `land` never pushes. The only remote write anywhere is
   deleting a merged branch, and only behind `--delete-remote`.
4. **Optional `gh`.** `gh` is optional for `sweep` and `--delete-branch`.
   Without it, only merges git can see are recognised.
5. **Additions only.** `remove` without new flags behaves exactly as today:
   same checks, same output, branch kept.

## Interface

`quill worktree` is a public CLI contract. Every flag, exit code and output
line below is part of it, because callers parse them.

### Shapes

```zsh
# scripts/worktree: new and changed entry points (zsh functions, wt_ prefix as today)

wt_branch_name(kind|prefix, topic) -> branch
  # fails: UnknownKind, KindAndPrefix, BadTopic, BranchAndTopic
wt_base_of(branch) -> base | none
  # reads branch.<branch>.quill-base, then branch.<branch>.drive-base; --into overrides both
wt_merged(branch, base) -> merged | not-merged
  # crosses: network (gh, when installed); ancestry first, gh only when ancestry says no
wt_remove(target, delete_branch, delete_remote, discard_ignored)
  # fails: today's removal blocks, plus NotMerged; crosses: network (fetch, push --delete)
wt_land(branch, into?, verify?, keep)
  # fails: NoBase, BaseNotCheckedOut, BaseDirty, BranchDirty, Conflict, VerifyFailed; repeatable
wt_sweep(dry_run, delete_remote, discard_ignored)
  # crosses: network (fetch, gh); repeatable
```

new terms: *Branch kind*, *Topic*, *Base*, *Land*, *Sweep*?

### I1 `create`: naming and base

```
quill worktree create [intent] [--kind K | --prefix P] [--topic TOPIC] [--branch NAME] [--from REF] [--remote R] [--no-preview]
```

| Flags | Branch |
| --- | --- |
| `--kind feature --topic parser-retries` | `feature/parser-retries` |
| `--prefix mst-ctrl --topic battle-choice` | `mst-ctrl/battle-choice` |
| `--prefix release/0.8.0 --topic notes` | `release/0.8.0/notes` |
| `--kind issue "retries fail on 502"` | `issue/<AI topic>` |
| `"retries fail on 502"` | `<AI kind>/<AI topic>`, the kind picked from the four |
| `--branch fix/retries` | `fix/retries`, as today |

- **I1.1 Kinds.** `--kind` takes `feature`, `issue`, `change-request` or
  `release`. `--prefix` takes any value that makes `<prefix>/<topic>` a valid
  ref. The two are mutually exclusive.
- **I1.2 Topic.** `--topic` takes a kebab-case slug: words of lowercase
  letters and digits joined by single hyphens, with no leading, trailing or
  doubled hyphen. It requires `--kind` or `--prefix`. `--branch` can't be combined with `--kind`, `--prefix` or
  `--topic`. Without `--topic`, the AI proposes the topic, or the whole name
  when no kind or prefix is given.
- **I1.3 Layout.** Unchanged: the worktree goes at `<main>/.worktrees/<branch>`,
  nested.
- **I1.4 Base record.** `create` writes `branch.<branch>.quill-base`:
  - The remote's default branch by default.
  - The branch `--from` names, when it names one.
  - The current branch, for `--from HEAD`.
  - Nothing, for a commit or a detached HEAD, and it prints
    `No base recorded: <ref> is not a branch.`

  Whenever it records a base, it also records `branch.<branch>.quill-start`,
  the commit the branch starts at. This is what stops a branch with no commits
  of its own from counting as merged (I2).
- **I1.5 Output.** Today's lines, plus `Base: <base>` when a base is recorded.

### I2 Merged

A branch whose tip still equals its `quill-start` has **no commits** and is
never merged. Sweep prints `kept <branch>: no commits yet`, and land fails with
`Land blocked: <branch> has no commits.`

A branch with no `quill-start` was made before this effort. It counts as
merged only when `gh` finds a merged PR, because ancestry can't tell a fresh
branch from a merged one. Without `gh`, sweep prints
`kept <branch>: no start recorded; merge unconfirmed`.

When a branch's base no longer exists, quill never guesses another base:

- Sweep prints `kept <branch>: base <base> not found`.
- Land fails with
  `Land blocked: base <base> not found. Pass --into <branch>.`
- Remove fails with `Removal blocked: base <base> not found.` It takes no
  `--into`: deleting a branch needs proof against its real base.

Otherwise, a branch is **merged** into its base when its tip is an ancestor
of the base,
either the local base or its fetched remote. Failing that, it's merged when
`gh pr list --head <branch> --base <base> --state merged` returns a PR whose
head is the branch's current tip, which covers squash merges. A branch that
gained commits after its PR merged is not merged: those commits are unproven. Without `gh`, only the ancestry check runs, and the
command prints `Note: gh not found; squash merges are not detected.` once.
A repository with no GitHub remote is treated the same way, with a note that
says so. A remote counts as GitHub when its host is github.com, a `*.ghe.com`
host or `GH_HOST`, or when `gh repo set-default --view` recognizes it locally
(configured Enterprise hosts and SSH aliases; settled in #14). A `gh` failure (auth, network) on a GitHub remote stays fatal, the
same in `land`, `sweep` and `remove` (amended after the effort review).

### I3 `remove` extensions

```
quill worktree remove [name|path] [--delete-branch [--delete-remote]] [--discard-ignored]
```

- **I3.1** With no new flags, today's behaviour, unchanged.
- **I3.2 `--delete-branch`.**
  - The branch must be merged (I2), or it fails with
    `Removal blocked: <branch> is not merged into <base>.`
  - A merged branch's commits are already safe in its base, so the upstream
    and unpushed-commit checks are skipped. Every other check stays.
  - After the worktree is removed, it runs `git branch -D` and prints
    `Deleted branch: <branch>`.
  - A branch with no commits (I2) is also allowed, since deleting it loses
    nothing. The line then reads `Deleted branch: <branch> (no commits)`.
    Sweep still keeps such branches.
- **I3.3 `--delete-remote`** works only with `--delete-branch`. It also deletes
  the remote branch, if one still exists, and prints
  `Deleted remote branch: <remote>/<branch>`.
- **I3.4 `--discard-ignored`.** This is decision D1. It lists each ignored
  path as `Discarding ignored: <path>`, then deletes it. Without the flag,
  ignored files still block removal, as today. No flag overrides staged,
  unstaged or untracked changes.

### I4 `land`

```
quill worktree land <branch> [--into BASE] [--verify CMD] [--keep] [--discard-ignored] [--delete-remote]
```

`<branch>` is any local branch; it needn't have a worktree. `--delete-remote`
passes through to `remove` (I3.3), so it deletes only a merged branch's remote
branch.

**Flow A: land a reviewed branch**

```
Actors: Caller, Land (wt_land), Git, VerifyCommand, Remove (wt_remove)
… Shapes above; Git is the git CLI in the named worktree

1. Caller -> Land.run(feature/parser-retries, verify "./scripts/check"): starts
2. Land -> Git config: base master, from quill-base (drive-base if absent; --into wins)
   2a. no base and no --into: fails "Land blocked: no base recorded for feature/parser-retries. Pass --into <branch>."
3. Land -> Git worktree list: master is checked out at /repo; feature/parser-retries at /repo/.worktrees/feature/parser-retries
   3a. master checked out nowhere: fails "Land blocked: master is not checked out in any worktree."
   3b. /repo has pending changes or a git operation in progress: fails "Land blocked: master's worktree has pending changes."
   3c. the branch has a worktree with pending changes: fails "Land blocked: feature/parser-retries has uncommitted changes."
       A branch with no worktree skips 3c.
4. Land -> Git merge-base --is-ancestor: not yet merged
   4a. already merged: prints "Already merged: feature/parser-retries" and skips to 8.
       A branch with no quill-start counts as merged here when the base holds a merge
       commit whose second parent is the branch tip, or gh finds a merged PR at its tip (D9).
       A branch whose tip isn't an ancestor but has a merged PR at its tip (a squash merge)
       is also already merged.
5. Land -> Git merge-tree --write-tree master feature/parser-retries: preview result (#13)
   Git below 2.38: fails "Land blocked: Git could not preview the merge of feature/parser-retries into master. Git 2.38 or later is required."
   A failed preview on a supported Git: fails as 5b.
   The preview writes over or removes a path on disk that master's commit doesn't track
   (an ignored .env, an ignored file where a directory goes, or the reverse): prints
   "In the way: <path>" for each, then fails "Land blocked: merging feature/parser-retries
   would overwrite ignored files in master's worktree." Git's --no-overwrite-ignore is a
   no-op outside a fast-forward, so this check is the protection.
   Land -> Git merge --no-ff --no-commit feature/parser-retries (in /repo): merged, uncommitted
   5a. conflict: git merge --abort; fails "Land blocked: feature/parser-retries conflicts with master." master unchanged
   5b. git fails without recording the merge (no MERGE_HEAD): fails "Land blocked: Git could not merge feature/parser-retries into master. Check the base worktree."
       Git writes the tree before MERGE_HEAD, so land re-runs 3b just before merging (failing
       as 3b) and, after such a failure, restores master as 6a and removes untracked files at
       the paths the preview added, but only when master is still checked out at its pre-merge
       HEAD and every tracked change is a path the preview changes. Otherwise it leaves master
       as it is. INT, TERM or HUP in that window does the same, and exits as 6b.
6. Land -> VerifyCommand zsh -c "./scripts/check" (in /repo): exit 0                            => process
   6a. non-zero: git reset --hard to master's pre-merge HEAD (3b proved its worktree clean);
       prints "Left untracked: <path>" on stdout for each untracked file the verify left,
       never deleting them (one that blocks the reset is moved into a quill-verify-untracked.*
       directory in the base worktree first); fails "Land blocked: verify failed (exit 1)."
       master's HEAD and tracked files unchanged
   6b. INT, TERM or HUP while the merge is open: stops the verify, rolls back as 6a, and
       exits 130, 143 or 129
   6c. the verify committed, switched branches or changed the pending merge: fails
       "Land blocked: the base worktree changed during verification. Check its state."
       without restoring. A verify command must not do these.
7. Land -> Git commit -m "Merge branch 'feature/parser-retries' into master": prints "Merged: feature/parser-retries into master (3f9c2a1)"
8. unless --keep: Land -> Remove.run(feature/parser-retries, delete_branch): worktree removed, branch deleted
   8a. blocked (e.g. ignored files without --discard-ignored): prints the block and exits 1; the merge stays committed
   8b. the branch has no worktree: deletes the branch only (after the merged proof), printing
       "Deleted branch: feature/parser-retries" and no worktree lines
```

Step 4a makes `land` repeatable. If step 8 fails, fix what it named and run
`land` again: it finds the branch already merged and goes straight to
cleanup, including when the worktree is already gone (8b). `land` never pushes, so pushing `master` stays the caller's step.
The commit message uses short names, never `refs/heads/`.

### I5 `sweep`

```
quill worktree sweep [--dry-run] [--delete-remote] [--discard-ignored]
```

**Flow B: sweep merged branches**

```
Actors: Caller, Sweep (wt_sweep), Git, GitHub (gh), Remove (wt_remove)

1. Caller -> Sweep.run(): starts
2. Sweep -> Git config --get-regexp quill-base|drive-base: [feature/parser-retries → master, mst-ctrl/battle-choice → master, issue/slow-list → master]
3. Sweep -> Git fetch --no-tags origin: remote refs current                                    => network
   The fetch goes into temporary refs that borrow the repository's objects, so --dry-run
   writes nothing and the real origin/* refs are left as they were.
4. Sweep -> Git merge-base --is-ancestor feature/parser-retries master: merged
5. Sweep -> GitHub pr list --head mst-ctrl/battle-choice --base master --state merged: #12, squash-merged   => network
   5a. gh fails on a GitHub remote: fails "Sweep failed: gh pr list exited 1." and changes nothing further
6. Sweep -> Remove.run(each merged branch, delete_branch): prints "swept feature/parser-retries", "swept mst-ctrl/battle-choice"
   6a. blocked: prints "kept mst-ctrl/battle-choice: ignored files (pass --discard-ignored)" and goes on
   6b. a merged branch with no worktree: deletes the branch only, as land's 8b, and prints "swept <branch>"
7. issue/slow-list is not merged: prints "kept issue/slow-list: not merged into master"
```

- **I5.1** Only branches with a recorded base are candidates, so a branch quill
  didn't make is never touched.
- **I5.2** A `kept` line never fails a sweep. Only a git or `gh` failure exits 1.
- **I5.3** `--dry-run` prints the same lines with `would sweep` in place of
  `swept`, and changes nothing.
- **I5.4** Repeatable: whenever a run sweeps nothing, it prints
  `Nothing to sweep.` after any `kept` lines.

### I6 Output and exit codes

- Exit 0 means done. Exit 1 means blocked or failed, with one line on stderr in
  `wt_fail`'s form: `<Action> blocked: <reason>. <fix>.` This keeps today's
  convention.
- Progress lines go to stdout, one per completed step, in the exact text above.
- `land`, `sweep`, `remove` and every `create` that has `--topic` or `--branch`
  run with no AI CLI, no fzf and no TTY.

## Tech stack, commands and structure

Unchanged, and documented in [CONTRIBUTING.md](../../../CONTRIBUTING.md): zsh,
git, optional `gh`, and `./scripts/check` as the single gate. This effort
changes:

- `scripts/worktree`: the new functions, and `worktree_main`'s action case.
- `quill`: the dispatch for `land` and `sweep`, the flag parsing for `--kind`,
  `--prefix`, `--topic`, `--into`, `--verify`, `--keep`, `--delete-branch`,
  `--delete-remote`, `--discard-ignored` and `--dry-run`, and the usage text.
  - `--verify` takes one argument that may contain spaces and leading dashes,
    so it gets its own case.
  - The rule rejecting creation flags for list and remove grows to cover each
    action's own flags.
- Docs:
  - The README's Worktrees section.
  - CONTRIBUTING.md's layout and test lists.
  - A new Worktrees section in `QUILLMIT.md`, the Agent Guide, so every agent
    learns the commands.
- Glossary entries for the new terms above, once approved.
- ADR 0003: a worktree branch records its base and start commit in git config
  (`branch.<b>.quill-base`, `branch.<b>.quill-start`), and quill also reads
  the legacy `drive-base`.
- ADR 0004: `quill worktree` may merge, and may delete a branch it has proven
  merged. This narrows the "branch is always preserved" stance without
  dropping it.

## Code style

Follow `scripts/worktree` as it stands: `wt_`-prefixed functions, `print -r`,
`wt_fail` for every block, a re-inventory before any destructive step, and
messages in the form `<Action> blocked: <reason>. <fix>.`:

```zsh
[[ "$(git -C "$target" rev-list --count "$upstream..$head")" -eq 0 ]] || wt_fail 'Removal blocked: unpushed commits exist. Push them first.'
```

## Testing strategy

Every seam runs in `test_worktree.py`'s pattern: real temp repos and bare
remotes, with the AI, fzf and `gh` faked on `PATH`, all under `./scripts/check`.

| Seam | Catches | Misses |
| --- | --- | --- |
| S1 `create` naming (I1) | Every row of I1's table, the exclusivity failures, slug validation, nested layout, the kind list reaching the fake AI | Whether a real model follows the kind list (left to the live smoke test) |
| S2 base (I1.4, I2) | `quill-base` written for the remote default, a `--from` branch and `--from HEAD`; not written for a commit; the `drive-base` fallback; `--into` | A base branch renamed after creation |
| S3 `land` (Flow A) | Clean merge and its exact message; 2a, 3a-3c, 5a and 6a each leaving the base's HEAD and index unchanged; the 4a re-run after an 8a block; `--keep` | Verify commands with side effects outside the repo |
| S4 `remove --delete-branch` (I3) | Merged by ancestry; squash-merged via the fake `gh`; unmerged refused; remote branch gone but allowed once merged; `--delete-remote`; `--discard-ignored` listing then deleting; a branch with no commits deleted with its `(no commits)` line; no new flags means byte-identical old output | Real GitHub API edge cases |
| S5 `sweep` (Flow B) | Only candidates with a recorded base; swept and kept lines; `--dry-run` changes nothing; 5a exits 1; the second run prints `Nothing to sweep.`; a fresh branch with no commits kept; a legacy `drive-base` branch kept without a merged PR from the fake `gh`; a missing base kept | Repos with hundreds of branches |
| S6 no AI (I6) | The scripted paths never call the fake AI or fzf and run without a TTY, as `test_quill.sh:538` already asserts for `list` | — |

## Boundaries

- **Always:**
  - `./scripts/check` passes on macOS and Linux.
  - Every new block uses `wt_fail`'s form.
  - The re-inventory runs before any removal.
- **Ask first:**
  - Any change to `remove`'s default behaviour.
  - A new dependency.
  - The version bump and the release.
- **Never:**
  - Force-remove a worktree with uncommitted changes.
  - Delete a branch that isn't proven merged.
  - Push.
  - Touch a branch with no recorded base in `sweep`.

## Success criteria

1. A script can do all of these with flags alone, never prompted and never
   calling an AI:
   - create `feature/<topic>` or `mst-ctrl/<topic>` with its base recorded
   - land it with a verify command
   - sweep it after its PR squash-merges
2. A conflict or a red verify in `land` leaves the base's HEAD, index and
   working tree exactly as they were.
3. After a cleanup failure, a second `land` and a second `sweep` each finish
   the job without making a second merge commit.
4. `quill worktree remove` with no new flags produces today's output, byte for
   byte (S4).
5. `QUILLMIT.md` documents the commands, so an agent that reads only the Agent
   Guide can use them.

## Out of scope (deferred)

- **Configurable kind lists in `quill.config`.** Four kinds cover the common
  cases, so this waits for a real request.
- **A `status` verb for PR state and checks.** Callers keep `gh pr view`. It's
  a separate contract.
- **Squash or rebase options in `land`.** Those merges belong to the PR.
- **The callers' side.** Tenet's conventions pointing at quill, its skills
  dropping their git recipes, and mission-control's heartbeat all land in a
  tenet follow-up that reshapes khgs2411/tenet#244.

## Decisions (settled 2026-11-28)

- **D1** `--discard-ignored`, as in I3.4.
- **D2** `land` cleans up by default. `--keep` opts out.
- **D3** AI-proposed names use the four kinds. The README's `fix/retries`
  example is updated to match.
- **D4** CONSTRAINTS.md is written before the first ticket, with three bars:
  - `./scripts/check` passes on macOS and Linux.
  - No existing removal check is weakened.
  - Every public flag and output line is documented in the README and
    `QUILLMIT.md`.
- **D5** The flag is `--topic`, matching the glossary term.
- **D6** `quill-start` is recorded, and a branch with no commits is never
  merged (I1.4, I2).
- **D7** `release` is a plain kind. Versioned release branches use
  `--prefix release/<version>`.

- **D8** An explicit `remove --delete-branch` may delete a branch with no
  commits. Sweep never does.
- **D9** A branch with no `quill-start` counts as merged only when `gh`
  finds a merged PR. `land` alone also accepts a merge commit on the base
  whose second parent is the branch tip
  ([ADR 0005](../../adr/0005-land-accepts-its-own-merge-as-proof.md),
  amended after Checkpoint A).
- **D10** A missing base is never guessed: the branch is kept or blocked.
  `land --into` overrides; `remove` has no override (amended at Checkpoint A).

## Open questions

None.
