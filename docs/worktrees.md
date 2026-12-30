# Worktrees

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

## Start a worktree

Run `quill worktree start --kind issue --topic retries --from main` from the main checkout on its base branch. It creates the worktree through the same path as `create`, or finds or adopts an existing linked worktree with that name. From inside a recorded linked worktree, `quill worktree start` needs neither a name nor network access. A legacy `drive-base` record also counts.

Success exits 0 and prints `Created worktree: <path>` or `Found worktree: <path>`, `Branch: <branch>` and `Base: <base>`. Creation retains Git's output and the .gitignore notice, including the existing create failure behavior. Enter the returned path with `cd`. If you name a different branch inside a recorded linked worktree, it prints `Note: this worktree holds <branch>, not <named branch>.`

An unrecorded linked worktree is adopted in place. Supply a name to name a detached HEAD or rename its branch, or omit the name to keep its branch. A detached HEAD requires a name. Start preserves files, index and commits. It refuses to adopt the base branch itself or rename a branch with a remote-tracking copy, and blocks an in-progress Git operation (including bisect). The start commit is the best common ancestor with the local base and its remote copies, including its configured upstream under any name and its own name on every remote. Without shared history, use `--from <branch>`. Both Git config keys are recorded together. If writing fails, start reports the kept branch and path. Repeat start to finish adoption. Adoption prints `Adopted worktree: <path>`, `Branch: <branch>`, `Base: <base>`. If a post-checkout hook fails after Git has attached HEAD to the requested branch at the original commit, adoption completes. Without `--from`, start fetches the remote default branch's commit while preserving local remote-tracking refs.

Start never sweeps or calls AI. Creation requires a name and `--from` must name a local branch. A main checkout on another branch or detached HEAD, a taken branch name without a worktree, or a missing registered worktree blocks start with exit 1. Use `create` for a task description or creation from a different checkout.

Start reports these diagnostics on stderr when blocked:

```text
Start blocked: the main checkout is on <branch>, not <base>. Switch it back, or use quill worktree create.
Start blocked: a new branch needs a name. Pass --kind and --topic, or --branch.
Start blocked: a Git operation is in progress. Finish or abort it first.
Start blocked: <branch> has a remote branch, so it can't be renamed. Run start without a name to keep it.
Start blocked: this worktree holds the base branch <base>. Detach it, or start from the main checkout.
Start blocked: branch <branch> already exists. Choose another topic.
Start blocked: the worktree for <branch> is missing from disk. Run git worktree prune first.
Start blocked: <branch> shares no history with <base>. Pass --from <branch>.
Start blocked: --from must name a local branch.
Start blocked: use quill worktree create to describe a task.
Start blocked: Git could not rename <branch>.
Start blocked: Git could not name the detached HEAD.
Start blocked: could not write the base record. Kept worktree <path> on branch <branch>. Run start again to finish adoption.
```

## Create a worktree

Creation and adoption check the repository's [branch-names](configuration.md#repository-setup-file)
patterns, including AI-proposed names. A mismatch exits 1 and prints
`Branch name blocked: <branch> matches none of quill.json's branch-names:`,
each pattern on its own line, and
`Rename it, or pass --any-name if the user chose this name.` Use
`--any-name` on start or create when the user chose the name. Found,
landed, swept and removed branches are exempt.

Run `quill worktree --help` for command syntax and examples. Describe the
task to create a linked worktree:

```sh
quill worktree create "fix retries when PR creation fails"
quill worktree list
# If the proposed branch was issue/retries:
quill worktree remove issue/retries
# From inside a linked worktree:
quill worktree remove
```

Quillmit asks your configured AI provider to propose a branch kind and topic
and explain its choice. With `--kind` or `--prefix`, the AI proposes only the
topic. Quillmit supplies branch names, registered worktrees, and the first 120
lines of the main root's `AGENTS.md`, when present. Ignored file contents are not
collected. If an existing linked worktree looks relevant, the preview offers
**Use existing worktree** and prints its path without changing it.

The preview shows the proposed branch, exact starting commit, and destination.
Use arrows or a mouse click to select an action, then Enter to approve it.
Esc edits the task description. Regenerate requests another proposal. Ctrl-C or
Cancel stops without changing `.gitignore` or creating a branch or worktree.
Provider options such as `--claude` and `--provider` also apply. Of the worktree
commands only `list` takes `--config`: `start`, `create`, `remove`, `land` and `sweep`
exit 1 with `Worktree command blocked: --config is available only with quill
worktree list. Other worktree commands use your personal quill.config.` before
reading the file, because a config file runs as shell code.

New worktrees live at `<main-worktree>/.worktrees/<branch>`. A branch such as
`issue/retries` uses nested directories. Calls from a linked worktree still use
the main checkout's directory. On creation, Quillmit adds `/.worktrees/` to the
main root's `.gitignore`, creating that file when needed. Existing contents are
preserved. The change is not staged or committed, and only then does Quillmit print
`The root .gitignore update is not staged or committed.` Git manages all worktree links.
The worktree starts with committed files; local edits and ignored files are not copied.

By default, Quillmit fetches the remote's default branch and starts from that
commit. It uses `origin`, or the only remote. If there are several remotes and no
`origin`, specify `--remote name`. The new branch does not track the base branch.
Set its own upstream when you first push it. For example, from the new worktree,
use `git push --set-upstream origin HEAD` if `origin` is the intended remote.
Quillmit prints the worktree path; use `cd` to enter it.

For an explicit starting point or a repository without remotes:

```sh
quill worktree create "fix local import" --from HEAD
quill worktree create "extend parser" --from feature/parser
quill worktree create --kind feature --topic parser --from origin/staging
```

`--from` resolves an existing local ref or commit without fetching it. The
repository must have at least one commit. Bare repository layouts are not supported.

Create records the base under `branch.<branch>.quill-base` and the exact
starting commit under `branch.<branch>.quill-start` in repository Git config.
The base is the remote default branch's local name, the local branch named by
`--from`, the branch name without the remote prefix for a remote-tracking
branch, or the current branch for `--from HEAD`. For example, `--from
origin/staging` starts at the fetched `origin/staging` commit and records
`staging` as the base, even if the local branch is behind or absent. An exact
local branch name takes precedence over a remote-tracking ref of the same
short name. Fetch the remote branch first if you need its latest commit.
Land requires a local base checked out in a worktree. Sweep can prove a merge
using the selected remote's base even when the local base is absent.

Successful creation exits 0 and prints `Base: <base>` on stdout when it has
recorded a base. For a commit, tag, detached HEAD, or another ref that does not
name a local or remote-tracking branch, it writes neither key and prints
`No base recorded: <ref> is not a branch.` Create waits up to 2 seconds for
Git's config lock before reporting a config write failure. A config write failure
exits 1, leaves both keys unwritten, and reports the path and branch of the kept
worktree.

Parallel Quillmit worktree commands use a kernel lock in the repository's common
Git directory, shared by the main and all linked worktrees. Creation takes an
exclusive lock for its final destination check and `git worktree add`. Worktree
inventory reads (including those in `land` and `sweep`) take a shared lock and
wait for creation to finish. The kernel releases the lock when its holder exits,
even if killed. Git commands run outside Quillmit do not participate.

Each lock acquisition waits up to 60 seconds. If acquisition fails, the command
exits 1 with one of these diagnostics on stderr. A create that cannot acquire
the lock leaves the branch, worktree and root `.gitignore` unchanged.

```text
Creation blocked: could not acquire the worktree lock within 60 seconds. Retry after other worktree commands finish; check the repository Git directory if it persists.
Worktree command blocked: could not acquire the worktree lock within 60 seconds. Retry after other worktree commands finish; check the repository Git directory if it persists.
Worktree command blocked: could not find the common Git directory. Check the repository.
```

For scripted creation, supply the topic or full branch name:

```sh
quill worktree create --kind issue --topic import --from HEAD
quill worktree create --prefix release/0.8.0 --topic notes --from HEAD
quill worktree create --branch custom/import --from HEAD
quill worktree list --repo /path/to/project
```

`--kind` accepts `feature`, `issue`, `change-request` or `release`.
`--prefix` accepts a custom prefix when the resulting branch name is valid
in Git. Use either `--kind` or `--prefix`. For a versioned release, use a prefix
such as `release/0.8.0`.

`--topic` takes a kebab-case slug of lowercase letters and digits with single
hyphens between words. Use it with `--kind` or `--prefix`. Quillmit joins the
kind or prefix to the topic with a slash. `--branch` takes the full name and
excludes `--kind`, `--prefix` and `--topic`.

With `--topic` or `--branch`, create runs without AI, fzf or a terminal. With
an AI task description, `--no-preview` skips interactive approval. `--repo`
selects the repository. Naming validation failures exit 1 and print one
blocked line to stderr.

The naming and base-record diagnostics are:

```text
Creation blocked: <flag> requires a value. Pass a value after <flag>.
Creation blocked: --branch cannot be combined with --kind, --prefix or --topic. Choose one naming method.
Creation blocked: --kind cannot be combined with --prefix. Choose one.
Creation blocked: unknown --kind. Choose feature, issue, change-request, release.
Creation blocked: --topic requires a branch kind or prefix. Pass --kind or --prefix.
Creation blocked: --topic must be a kebab-case slug. Use lowercase letters, digits and single hyphens between words.
Creation blocked: invalid branch name. Supply a valid Git branch name.
Creation blocked: the provider did not return a supported branch kind. Retry or supply --branch.
Creation blocked: the provider did not return a kebab-case topic. Retry or supply --branch.
Creation blocked: could not write the base record. Kept worktree <path> on branch <branch>. Check the repository Git config.
Worktree command blocked: --kind, --prefix and --topic apply only to create. Use quill worktree create.
```

List and remove do not require AI or fzf. List shows cached push status; it does
not fetch. Use Git to create a worktree for an existing branch; Quillmit creation
requires a new branch and an unused destination.

Removal accepts a branch name, directory name, or exact registered path, and
with `--delete-branch` a local branch that no longer has a worktree. If you
omit the target, Quillmit selects the linked worktree that contains the current
directory. With `--repo`, it selects the linked worktree that contains that path.
The main checkout remains protected. Removal:

- Refuses the main worktree, foreign worktrees, locked worktrees, and detached HEAD.
- Refuses staged, unstaged and untracked changes, and active Git operations.
- Refuses ignored files by default.
- Fetches and verifies the branch's remote upstream when any remote is configured.
  A missing upstream, missing remote branch, failed fetch, or unpushed commit blocks removal,
  except when the branch has no configured upstream, has commits of its own, and its
  tree exactly matches its recorded local `quill-base` branch. Plain removal still
  preserves the branch in that case.
- Allows removal without a remote when the worktree is clean and attached to a local branch.
- Uses `git worktree remove` and preserves the local branch and its commits by default.

```sh
quill worktree remove [name|path] [--delete-branch [--delete-remote]] [--discard-ignored]
```

With `--delete-branch`, Quillmit verifies the branch against its recorded
`quill-base` (or legacy `drive-base`). It checks whether the branch tip is an
ancestor of the local or freshly fetched base and then looks for a merged PR
for the exact tip with `gh`. A branch without `quill-start` requires the PR
proof. Quillmit blocks if it cannot find the recorded base. A branch whose
tip equals `quill-start` can be deleted locally because it has no commits of
its own. Both cases skip the feature branch's upstream and unpushed-commit
checks, so a merged branch can be removed even if its remote branch is gone.
When PR proof is needed, remove, land and sweep pin `gh pr list -R` to the
GitHub repository in the base remote's fetch URL. Quill uses the base's configured
remote, falling back to `origin` or the sole remote for a base without a
configured remote or one that tracks a local branch. For hosts Quill does not
recognize directly, it uses `gh repo set-default --view` as a local probe. Exit
4 from this probe means `gh` is unauthenticated. Quill prints the applicable
note once per command when the probe returns 4, `gh` is missing, or the remote
cannot be identified as GitHub. In those cases, it relies on the other proof
described for each command. A `gh pr list` failure stops remove, land, or
sweep with exit 1 and reports the `gh` exit status.

`--delete-remote` requires `--delete-branch`. It targets the same branch name
on its configured remote, or uses `origin` or the sole remote. A missing
remote branch needs no action. If the remote branch exists, its tip must also
be proven merged. A remote branch at the same no-commits tip blocks removal.
Quillmit verifies the push destination and guards the deletion against changes
to the remote tip. It deletes the remote branch first, so a rejected push
leaves the local worktree and branch available for retry.

A cleanup whose worktree is already gone can still finish. With
`--delete-branch`, a name that matches no registered worktree but names a local
branch selects that branch. This covers a partial removal, or a checkout a host
removed with `git worktree remove`. The same base, proof, no-commits and
remote-first rules apply, and the worktree checks are skipped because no
checkout is left to check. Just before deleting, quill confirms the branch still has no
registered worktree and its tip is unchanged. No checkout is removed, so there is
no `Removed worktree:` or `Main worktree:` line, and `--discard-ignored` does
nothing. A worktree that is still registered but whose directory is missing
stays blocked: run `git worktree prune` first. Without `--delete-branch`, an
unregistered name is refused as before.

Ignored files can include `.env` and build directories. Quillmit lists blocking
paths without reading their contents. Preserve or remove them explicitly, or
pass `--discard-ignored` to print one summary line per worktree on stdout,
`Discarding ignored: <count> files in <top-level entries>`, before deleting them.
A top-level directory ends with `/`. Ignored nested Git repositories are deleted
too. Before deleting anything, Quill checks nested repositories at any depth.
A repository with a configured remote blocks removal if it has staged, unstaged
or untracked changes (excluding its own ignored files), or commits reachable from
HEAD, a local branch or the stash that no remote-tracking ref contains. Quill
uses local refs for this check. Repositories without a configured remote are
discarded even with local changes or commits.
A bare clone with a remote and no remote-tracking refs blocks removal and must
be removed by hand.

A registered linked worktree inside the worktree also blocks
`--discard-ignored`. Remove or move it first. Quill discards ignored files before
Git removes the worktree, so the ignored files are already gone if that step
later fails. All other removal checks apply. Remove runs
without AI, fzf or a terminal. It exits 0 on success and 1 when blocked or
when a step fails. Without `--delete-branch` or `--discard-ignored`, Git's own
stderr passes through instead. A command removal depends on also passes through
its exit status; after a failed status, remote list, operation check or unpushed
count, removal carries on. The progress lines and note go to stdout:

```text
Note: gh not found; squash merges are not detected.
Note: no GitHub remote; squash merges are not detected.
Note: gh not authenticated; squash merges are not detected.
Discarding ignored: <count> files in <top-level entries>
Removed worktree: <path>
Preserved local branch: <branch>
Deleted branch: <branch>
Deleted branch: <branch> (no commits)
Deleted remote branch: <remote>/<branch>
Main worktree: <path>
```

The removal flags can add these diagnostics on stderr:

```text
Worktree command blocked: <flag> applies only to remove. Use quill worktree remove.
Worktree command blocked: <flag> applies only to remove, land, and sweep. Use the corresponding worktree command.
Removal blocked: no base recorded for <branch>.
Removal blocked: base <base> not found.
Removal blocked: <branch> is not merged into <base>.
Removal blocked: the remote base could not be verified. Check the remote.
Removal blocked: commit ancestry could not be verified. Check the repository history.
Removal blocked: Git could not list remotes. Check the repository Git config.
Removal blocked: Git could not list worktrees. Check the repository.
Removal blocked: Git could not read branch configuration. Check the repository Git config.
Removal blocked: Git could not read branch refs. Check the repository.
Removal blocked: Git could not list ignored files. Check the worktree.
Removal blocked: Git repositories in ignored directories could not be listed. Check the worktree.
Removal blocked: Git could not verify the nested repository: <path>. Check the repository.
Removal blocked: a nested repository has unpushed or uncommitted work: <path>. Push or preserve the work first.
Removal blocked: Git could not check for an operation in progress. Check the worktree.
Removal blocked: Git could not read the worktree HEAD. Check the worktree.
Removal blocked: Git could not read the worktree branch. Check the worktree.
Removal blocked: Git could not read the upstream ref. Check the repository.
Removal blocked: Git could not count unpushed commits. Check the repository history.
Removal blocked: gh pr list exited <status>. Verify GitHub CLI access.
Removal blocked: --delete-remote requires --delete-branch. Pass both flags.
Removal blocked: no unambiguous remote for branch deletion. Configure a branch remote.
Removal blocked: the remote push destination could not be verified. Check the remote.
Removal blocked: the remote branch could not be verified.
Removal blocked: <remote>/<branch> is not merged into <base>.
Removal blocked: the worktree status could not be verified. Check the worktree.
Removal blocked: ignored files could not be discarded. Preserve or remove them explicitly.
Removal blocked: Git could not remove the worktree. Check its state.
Removal blocked: the branch changed before deletion. Check its state.
Removal blocked: Git could not delete the local branch. Check its state.
Removal blocked: Git could not delete <remote>/<branch>. Check the remote branch.
```

## Land a reviewed worktree

If the base's worktree contains a setup file with
[refused-lines](configuration.md#repository-setup-file), land checks every
commit the base lacks before merging. It exits 1 with
`Land blocked: quill.json refuses these lines. Reword the commits, then retry:`
followed by the commit hashes, subjects and offending lines. The base and
worktree are preserved. There is no bypass. If the branch is already proven
merged, including by a squash merge, land finishes retirement without checking
its commit messages. An invalid setup file still blocks land.

```sh
quill worktree land <branch> [--into BASE] [--verify CMD] [--keep] [--discard-ignored] [--delete-remote] [--repo path]
```

Land reads the branch's `quill-base` or legacy `drive-base`. Use `--into BASE`
to select a different local base or supply a missing one. The base must be
checked out in an available worktree. The branch can be any local branch.
Land checks the base worktree and any registered branch worktree for pending
changes and Git operations, and refuses a branch still at its recorded start.

Land makes a local `--no-ff` merge commit named
`Merge branch '<branch>' into <base>`. Before merging, it previews the result
with `git merge-tree`, which needs Git 2.38 or later. Git's
`--no-overwrite-ignore` does not protect ignored files during a real merge.
So land blocks when the merge would write over or remove a file in the base
worktree that the base doesn't track, such as an ignored `.env`. It lists each
such path as `In the way: <path>`. Pass `--verify './scripts/check'` to run
one quoted zsh command in the base worktree after applying the merge and
before committing. The verify command must not commit, switch branches, or
change the merge in progress.
If it does, land stops without restoring the worktree. A conflict runs
`git merge --abort`. A failed verify or an interrupt while the merge is
open restores the base's original HEAD, index, and tracked files when
the original commit, branch, and merge state are still in place.
Land checks the base again just before merging. An interrupt or failure while
Git is still applying the merge, before the merge is recorded, restores the
same way when the base's branch and original commit are unchanged and every
tracked change in it is one the merge makes. Land also removes the files that
merge had added, since the preview proved nothing was there before. Otherwise
it leaves the base as it is.
Land keeps other untracked files and reports them on stdout.
If an untracked file is in the way of a tracked file that must be restored,
land moves it into a `quill-verify-untracked.*` directory in the base worktree
and reports its saved path. Land runs without AI, fzf or a terminal.

Land accepts a merged PR that matches the branch's current tip. For a branch
without `quill-start`, land also accepts a merge in the base's history whose
second parent is its current tip. If such a tip is already an ancestor of
the base and Quill lacks either proof, land blocks. When PR proof is unavailable,
land prints the applicable removal note above.

Land runs the removal checks and retires the branch by default. A branch
without a worktree produces `Deleted branch: <branch>` with no worktree lines.
`--discard-ignored` discards ignored files in the branch worktree during
retirement and prints the same summary line. If retirement is blocked, the merge stays committed. Fix
the block and re-run land with the same base to finish retirement without
making another merge commit or running verify again, including when Git
already removed the worktree.

Pass `--delete-remote` to also delete the branch's proven merged remote
counterpart through the removal checks. A successful remote deletion prints
`Deleted remote branch: <remote>/<branch>`, including when the branch has no
worktree. `--keep` skips both local and remote retirement. Land never pushes the base.

Land exits 0 on success and 1 when blocked or when a step fails. If interrupted,
it exits 130 for INT, 143 for TERM, or 129 for HUP. It prints one
of these progress lines on stdout, followed by the applicable removal output.
Verify command output also goes to stdout.

```text
Merged: <branch> into <base> (<short-commit>)
Already merged: <branch>
Left untracked: <path>
```

Landing diagnostics on stderr. Retirement reports the removal diagnostics
above, with their `Removal blocked:` prefix, except that a failed worktree listing
just before retirement reports `Land blocked:`:

```text
Use quill worktree start, create, list, remove, land, or sweep.
Worktree command blocked: <flag> applies only to land. Use quill worktree land.
Land blocked: <flag> requires a value. Pass a value after <flag>.
Land blocked: creation flags cannot be used with land. Use quill worktree create.
Land blocked: a branch is required. Pass a local branch name.
Land blocked: no base recorded for <branch>. Pass --into <branch>.
Land blocked: base <base> not found. Pass --into <branch>.
Land blocked: <name> is not checked out in any worktree.
Land blocked: <base>'s worktree has pending changes.
Land blocked: <branch> has uncommitted changes.
Land blocked: branch <branch> not found. Pass a local branch name.
Land blocked: <branch> has no commits.
Land blocked: <branch> is not proven merged into <base>.
Land blocked: gh pr list exited <status>. Verify GitHub CLI access.
Land blocked: Git could not list remotes. Check the repository Git config.
Land blocked: Git could not list worktrees. Check the repository.
Land blocked: Git could not read branch configuration. Check the repository Git config.
Land blocked: Git could not check for an operation in progress. Check the worktree.
Land blocked: commit ancestry could not be verified. Check the repository history.
Land blocked: merge parents could not be verified. Check the repository history.
In the way: <path>
Land blocked: merging <branch> would overwrite ignored files in <base>'s worktree.
Land blocked: Git could not preview the merge of <branch> into <base>. Git 2.38 or later is required.
Land blocked: <branch> conflicts with <base>.
Land blocked: Git could not merge <branch> into <base>. Check the base worktree.
Land blocked: verify failed (exit <status>).
Land blocked: the base worktree changed during verification. Check its state.
Land blocked: could not preserve untracked files before restoring the base. Check the worktree.
Land blocked: could not restore the base after verification. Check its state.
Land blocked: could not list untracked files after verification. Check the worktree.
Land blocked: could not commit the merge into <base>. Check Git's commit settings.
Land blocked: could not abort the merge in <base>'s worktree. Check its state.
```

If you remove the worktree you are currently in, change your shell directory to
the main checkout afterward; Quillmit cannot change its parent shell's directory.

## Sweep merged branches

```sh
quill worktree sweep [--pull | --dry-run] [--delete-remote] [--discard-ignored] [--repo path]
```

--pull first fast-forwards the branch checked out in the main worktree from its
configured upstream, then sweeps, so starting a task is one command. It acts on
the main worktree also when run from a linked worktree or with --repo. It never
merges or rebases. It runs the repository's own Git hooks, some of them even when
the branch is already up to date. A pull that fails exits 1 and sweeps nothing;
Git may already have updated tracking refs, and a failure to remove the
temporary ref is reported after the branch has advanced. --pull cannot be
combined with --dry-run.

Sweep retires local branches with a recorded base, including legacy drive-base
records. It fetches once from origin or an available sole remote when there are
candidates. It checks the local base and its matching fetched ref for ancestry or requires a
merged PR for the exact tip. With no recorded start, only the PR can prove the
merge. A branch still at its recorded start is kept.
--dry-run uses temporary fetched refs and objects to preview eligible branches
without changing the repository, worktrees or remote. --discard-ignored discards
ignored files when applying the sweep and prints one summary line per worktree. --delete-remote also
deletes a proven merged remote counterpart. With both flags, `Would delete
remote branch: <remote>/<branch>` precedes `would sweep <branch>` when the
remote branch would be deleted. A branch with no worktree is
retired through the same checks. No AI, fzf or terminal is required.
When several remotes are configured and none is origin, sweep skips the fetch.
Sweep can still use `gh` for PR proof when the selected base remote identifies
a GitHub repository, as described under removal above.
Sweep exits 0 even when it keeps branches. A Git or gh failure exits 1 and
stops further retirement. If the post-push recheck fails after a remote branch
was deleted, sweep exits 1 and preserves the local branch and worktree for retry.

Sweep reports these lines on stdout. When no branch is swept or would be swept
in a dry run, `Nothing to sweep.` follows any `kept` lines.

```text
Pulled <branch> from <upstream>.
<branch> is up to date with <upstream>.
<branch> is ahead of <upstream>.
swept <branch>
would sweep <branch>
Would delete remote branch: <remote>/<branch>
kept <branch>: <reason>
Nothing to sweep.
Note: several remotes and no origin; merge ancestry is checked against local refs only.
Note: gh not found; squash merges are not detected.
Note: no GitHub remote; squash merges are not detected.
Note: gh not authenticated; squash merges are not detected.
Discarding ignored: <count> files in <top-level entries>
Deleted remote branch: <remote>/<branch>
```

A `kept` line reports one of these reasons.

```text
no commits yet
no start recorded; merge unconfirmed
base <base> not found
not merged into <base>
ignored files (pass --discard-ignored)
a linked worktree is inside the worktree
a nested repository has unpushed or uncommitted work: <path>
staged, unstaged, or untracked changes exist
a Git operation is in progress
the main worktree cannot be removed
the worktree is locked
the worktree match is ambiguous
the worktree is unavailable or detached
the worktree branch changed
the worktree changed during verification
the branch changed during verification
the recorded base changed during verification
the base changed during verification
no unambiguous remote for branch deletion
<remote>/<branch> is not merged into <base>
```

Sweep-specific diagnostics go to stderr alongside the applicable shared
worktree and removal errors documented above. When ignored files keep a branch,
sweep lists their paths on stderr under `Ignored files in <branch>:` with two
spaces before each path.

```text
Ignored files in <branch>:
  <path>
Worktree command blocked: --dry-run applies only to sweep. Use quill worktree sweep.
Sweep blocked: creation flags cannot be used with sweep. Use quill worktree create.
Worktree command blocked: --pull applies only to sweep. Use quill worktree sweep.
Sweep blocked: --pull cannot be combined with --dry-run.
Sweep blocked: the main worktree is detached. Check out a branch before pulling.
Sweep blocked: <branch> has no single configured upstream. Configure an upstream before pulling.
Sweep blocked: Git could not read the main worktree HEAD.
Sweep blocked: Git could not reserve temporary ref <ref>. Check the repository and retry.
Sweep blocked: Git could not fetch the upstream of <branch>. Check the remote.
Sweep blocked: the upstream of <branch> is not a commit. Check the upstream.
Sweep blocked: <branch> could not fast-forward from its upstream. Check the main worktree.
Sweep blocked: Git could not remove temporary ref <ref>. Remove it before retrying.
Sweep blocked: sweep does not accept a name. Omit the name.
Sweep blocked: Git could not list worktrees. Check the repository.
Sweep blocked: the main worktree is unavailable. Check the repository.
Sweep blocked: Git could not read branch configuration. Check the repository Git config.
Sweep blocked: Git could not read branch refs. Check the repository.
Sweep blocked: Git could not list remotes. Check the repository Git config.
Sweep blocked: Git could not locate the repository objects. Check the repository.
Sweep blocked: Git could not prepare the fetch repository. Check the temporary directory.
Sweep blocked: Git could not fetch <remote>. Check the remote.
Sweep blocked: commit ancestry could not be verified. Check the repository history.
Sweep blocked: Git could not list ignored files. Check the worktree.
Sweep blocked: Git could not check for an operation in progress. Check the worktree.
Sweep blocked: Git could not read the worktree HEAD. Check the worktree.
Sweep blocked: Git could not read the worktree branch. Check the worktree.
Sweep blocked: local removal checks failed after deleting <remote>/<branch>. Check the local branch and worktree, then retry.
Sweep failed: gh pr list exited <status>.
```

