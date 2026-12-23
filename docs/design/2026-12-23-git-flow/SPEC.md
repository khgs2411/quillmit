# Spec: Worktree start, branch names and refused lines — V1

Status: approved by Liad, 2026-12-23

The rest of the `git-flow` module of Tenet's "rules become checks" effort. Its
first part, [repository hooks](../2026-12-23-repository-hooks/SPEC.md), shipped
in 1.6.0.

## Objective

Three things an agent does today by following prose, done by quill instead:

1. **`quill worktree start`** puts the caller in the right worktree. It finds
   the one that exists, adopts one a host made, or creates one.
2. **Branch names**: a repository lists the names it accepts, and quill refuses
   to create a branch, or open a pull request from one, outside that list.
3. **Refused lines**: a repository lists lines it won't have in a commit message
   or pull request, such as an AI's `Co-Authored-By`, and quill refuses to land
   or open a pull request that carries one.

Quill ships the mechanism and no policy. Both lists live in the repository's
**setup file**, `quill.json`. A repository that lists nothing sees no change in
any existing command. This keeps the line
[ADR 0012](../../adr/0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md)
drew.

### What the evidence says

- **Adopting by hand loses worktrees.** The usual recipe records
  `git merge-base HEAD master` as the start. When local `master` is behind the
  remote, that commit is older than the branch's real start, so the branch looks
  merged. In a scratch repository, 1.6.0 answered `would sweep` for a worktree
  made moments earlier. `start` closes this (S3.3).
- **AI trailers are rare.** Since 1 September, four commits carry one across
  quillmit, tenet and librainian, all dated 17 to 23 October. The check therefore sits only where
  work is about to spread, and never on a commit.

## Commands

| Command | Does |
| --- | --- |
| `quill worktree start [--kind K --topic T \| --prefix P --topic T \| --branch B] [--from BRANCH] [--remote NAME] [--repo path]` | Finds, adopts or creates the worktree |
| `--any-name` on `worktree start`, `worktree create` and `pr` | Accepts a branch name outside the repository's list |

`start` never calls an AI or needs a terminal. The setup file gains two optional
keys beside `hooks`:

```json
{
  "branch-names": [
    "(feature|issue)/[a-z0-9]+(-[a-z0-9]+)*",
    "release/([^/]+/)?[a-z0-9]+(-[a-z0-9]+)*"
  ],
  "refused-lines": [
    "^co-authored-by:.*(claude|codex|gemini)",
    "^\\W*generated with"
  ]
}
```

## Behaviour

### S. `quill worktree start`

It takes the first row that fits, judged from the current directory, or from
`--repo`:

| Where | Result |
| --- | --- |
| Linked worktree whose branch has a recorded base | **Found**. Nothing changes |
| Linked worktree with no recorded base | **Adopted**, in place |
| Main checkout, and the named branch already has a worktree | That worktree, found or adopted |
| Main checkout, on the base branch | **Created**, as `create` does |
| Main checkout, on another branch or detached | Blocked |

- **S1. Output.** Each success prints the same three lines, and exits 0:
  `Found worktree: <path>` (or `Adopted worktree:`, `Created worktree:`),
  `Branch: <branch>`, `Base: <base>`. Creation keeps what `create`
  prints beside them: Git's own lines and the `.gitignore` notice. Quill can't move the caller's shell, so the caller enters the path.
- **S2. Found.**
  - **S2.1** It uses no network and needs no name. The legacy `drive-base`
    record counts as a base.
  - **S2.2** When the caller named another branch, the worktree it stands in
    still wins, and `Note: this worktree holds <branch>, not <named branch>.`
    follows. A later agent may guess a different topic for the same work.
- **S3. Adopted.**
  - **S3.1** With a name, a detached HEAD gets that branch and an existing
    branch is renamed to it. With no name, an existing branch keeps its own and a
    detached HEAD is blocked. The worktree stays where it is, and its files,
    index and commits are untouched.
  - **S3.2** A worktree that holds the base branch itself is never adopted, with
    or without a name, since a branch can't be its own base. A rename is refused
    when a remote-tracking ref has the branch's name. Renaming a pushed branch would
    separate it from its pull request.
  - **S3.3** The base comes from `--from`, or from the remote's default branch,
    fetched as `create` does. The recorded start is the best common ancestor of
    HEAD with the local base **and** its remote copies, whichever exist: the
    base's upstream, whatever its name, and the base's name on every remote. A
    worktree with no commits of its own is then never taken for merged,
    whichever copy is behind.
  - **S3.4** Base and start are written together, as `create` writes them. If
    that fails, quill names the branch it left, and running `start` again
    finishes the adoption.
- **S4. Created.**
  - **S4.1** A name is required. `--from` takes a local branch only, since a
    commit can't be recorded as a base.
  - **S4.2** It is the same code path as `create`, with the same lock, location
    and checks.
  - **S4.3** `start` doesn't sweep. It deletes nothing, so it is safe to run at
    any time and to run twice.
- **S5. Blocked.** Each exits 1, changes nothing, and prints one line on stderr:

| Case | Message |
| --- | --- |
| Main checkout elsewhere | `Start blocked: the main checkout is on <branch>, not <base>. Switch it back, or use quill worktree create.` A detached one reads `on a detached HEAD` |
| No name where one is needed | `Start blocked: a new branch needs a name. Pass --kind and --topic, or --branch.` |
| Git operation in progress in a linked worktree | `Start blocked: a Git operation is in progress. Finish or abort it first.` A rebase or a bisect detaches HEAD, which would otherwise look adoptable. The removal checks don't detect a bisect, and stay as they are |
| Rename of a pushed branch | `Start blocked: <branch> has a remote branch, so it can't be renamed. Run start without a name to keep it.` |
| Worktree on the base branch | `Start blocked: this worktree holds the base branch <base>. Detach it, or start from the main checkout.` |
| New name already taken | `Start blocked: branch <branch> already exists. Choose another topic.` |
| Worktree folder missing | `Start blocked: the worktree for <branch> is missing from disk. Run git worktree prune first.` |
| No shared history | `Start blocked: <branch> shares no history with <base>. Pass --from <branch>.` |
| `--from` isn't a local branch | `Start blocked: --from must name a local branch.` |

A task description is refused with a pointer to `create`. Naming and creation
failures shared with `create` keep `create`'s messages and leave what `create`
leaves.

### N. Branch names

- **N1** `branch-names` is a list of regular expressions in JavaScript syntax.
  A name passes when one of them matches the whole name, case-sensitively. A
  missing key or an empty list accepts every name.
- **N2** It is checked before anything is made, in `create` and in `start`
  whenever it creates or adopts, including when adoption keeps the branch's own
  name. A name an AI proposes is checked too.
- **N3** `quill pr` checks the current branch before it fetches, in every form,
  `--create-from` included. This is what catches a branch made with plain Git.
- **N4** Failure exits 1 with
  `Branch name blocked: <branch> matches none of quill.json's branch-names:`,
  the patterns, one per line, then
  `Rename it, or pass --any-name if the user chose this name.`
- **N5** `--any-name` skips this check and nothing else. It is stateless, so a
  user-named branch needs it again at `quill pr`.
- **N6** A branch that was found, landed, swept or removed is never checked.
  Existing work can always be finished.

### L. Refused lines

- **L1** `refused-lines` is a list of regular expressions in JavaScript syntax,
  each tried against one line at a time, ignoring case. A missing key or an empty
  list refuses nothing.
- **L2** It is checked at two points:
  - **`quill worktree land`**, before merging: every commit on the branch that
    its base lacks. It reads the setup file in the base's worktree. A landed
    commit can only be fixed by rewriting a merge, so this is the last cheap
    moment. A branch already proven merged, by squash included, isn't checked:
    `land` only finishes retiring it.
  - **`quill pr`**: every commit the base lacks, once the base is known and
    before `pre-pr` runs or an AI is called, again when another base is chosen.
    Then the title and body, before the preview, draft or creation.
- **L3** `--create-from` checks the draft before `pre-pr` runs. Its commits are
  those not on any local remote-tracking copy of the base branch, since that form
  doesn't fetch. With no such copy it is blocked:
  `Pull request blocked: <base> has no local remote-tracking branch. Run git fetch first.`
- **L4** Failure exits 1. Quill removes nothing and rewrites no commit:

```text
Land blocked: quill.json refuses these lines. Reword the commits, then retry:
  7157d90 Record the Agent Guide decision
    Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

  `quill pr` prints the same under `Pull request blocked:`. For its own text the
  heading is `Pull request blocked: quill.json refuses these lines in the pull request text:`.
- **L5** Committing isn't checked, by `quill -c` or by Git.
- **L6** `quill pr --no-hooks` still skips the whole setup file, so it skips N3
  and L2 as well. `land` has no bypass.

### F. The setup file

- **F1** Both keys are data that quill compares text with. Nothing in them runs,
  so neither needs `quill approve`
  ([ADR 0020](../../adr/0020-repository-hooks-are-data-and-run-only-once-approved.md)
  covers commands).
- **F2** A value that isn't a list of non-empty strings, an invalid expression,
  or one with control or invisible formatting characters stops the command with exit 1 and names the
  key and the pattern. Commands that don't use the file never read it.
- **F3** There is no `init` flag for these keys. Someone edits the file, and
  `quill init` with nothing to add already validates it, leaves it untouched and
  exits 0.
- **F4** `init --hook` keeps both keys as they are.
- **F5** Quill 1.6.0 refuses a file that has either key. Release and install this
  version before any repository adds one.

## Project structure

| Path | Change |
| --- | --- |
| `scripts/worktree/start` | New: S |
| `scripts/worktree/create`, `main`, `land` | Shared creation and recording, dispatch, N2, L2 |
| `scripts/setup-file.ts` | Validates both keys and answers both checks |
| `quill` | Parses `start` and `--any-name`; N3 and L2 in the PR flow |
| `test_worktree.ts`, `test_quill.sh` | The behaviours below |
| `docs/worktrees.md`, `docs/usage.md`, `docs/configuration.md`, `README.md`, `QUILLMIT.md` | The contract |

`QUILLMIT.md` stands at 1,199 of its 1,200 bytes and its test pins the `create`
line. `start` replaces that line, and the test changes with it; the budget
stays.

Standing commands and layout are in [development.md](../../development.md), and
the definition of done in [CONSTRAINTS.md](../../../CONSTRAINTS.md).

## Testing strategy

Two existing seams, both driving the real `quill` executable:

- **Worktrees**, in `test_worktree.ts`: scratch repositories with a local bare
  remote. It catches wrong state in refs, config and files. It misses how each
  host really makes its worktrees, so one Claude Code and one Codex worktree are
  adopted by hand before release.
- **Pull requests**, in `test_quill.sh`: the fake provider and fake `gh`, whose
  capture files prove nothing was called. It misses real GitHub, which this
  doesn't change.

## Boundaries

- **Always:** update the page that owns each changed contract in the same ticket.
- **Approved with this spec:** adding `Bash(quill worktree start)`
  and `Bash(quill worktree start *)` to the installer's permission rules, under
  the consent that covers `create`. `start` can do what `create` does, plus name
  a branch that was never pushed.
- **Ask first:** any other permission rule.
- **Never:** ship a default pattern or name an AI vendor in quill's code; rewrite
  a commit; delete anything from `start`; weaken a removal check.

## Success criteria

1. With neither key in `quill.json`, every existing worktree, land and PR test
   passes unchanged.
2. From the main checkout, `start` with a name creates the worktree. Run again
   from there, and from inside it with no name, it prints the same path, branch
   and base, and the repository is unchanged.
3. A detached worktree and one on a host's branch are each adopted in place with
   uncommitted changes intact, and `land` then works without `--into`.
4. A worktree with no commits of its own, adopted while the local base is behind
   its remote, is kept by `sweep` as `no commits yet`. The same holds when the
   local base is ahead.
5. Each blocked case in S5 exits 1 and leaves refs, config and worktrees as they
   were.
6. A name outside the list creates no branch, worktree or `.gitignore` change,
   and at `quill pr` causes no fetch, AI call or pull request. `--any-name`
   passes both, and `pre-pr` still runs.
7. A refused line in any commit blocks `land` with the base unmoved, and blocks
   `quill pr` before `pre-pr` and the AI. One that arrived by merging the base in
   doesn't block.
8. A refused line in generated text or in an edited draft creates nothing.
9. A human `Co-Authored-By` passes the example patterns above.
10. An invalid expression is named by `quill init`, `create`, `land` and
    `quill pr`, each with exit 1.

## Out of scope (deferred)

- **Sweeping from `start`.** Liad settled this on approval: sweeping deletes
  branches, remote branches and ignored files, and `start` is safe to repeat only
  because it deletes nothing. `sweep --pull` stays a separate command, best run
  once a pull request merges.
- **Checking messages in `quill -c`**, until a trailer gets in that way.
- **Worktrees for a branch that exists without one.** `start` blocks, as `create`
  does.
- **Telling the AI the accepted names** when it proposes one. A refused proposal
  stops, and `--branch` settles it.
- **Plain `git push` and `gh pr create`**, which never reach quill.

## Decisions

- [ADR 0021](../../adr/0021-an-adopted-branch-starts-where-it-left-either-copy-of-its-base.md):
  how an adopted branch's start is found, and why `start` doesn't sweep.
- [ADR 0022](../../adr/0022-a-repository-lists-the-names-and-lines-quill-refuses.md):
  names and lines are repository data, checked where work spreads.
