# Issue trees

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

`quill issue` reads and edits a GitHub **issue tree**: an issue, its
sub-issues and theirs, with the blocked-by links between them. It runs no AI
and goes through `gh` only, so gh's login and repository choice apply: the
repository of the current directory, or `GH_REPO`. It knows sub-issues,
blockers and open or closed, never a caller's own words for them.

```text
quill issue tree <number> [--ready] [--bodies] [--all]
quill issue close <number> [--reason completed|not-planned] [--comment-file <path>|-] [--cascade]
quill issue move <number> (--after <sibling> | --before <sibling>)
quill issue status <number>[,<number>...] <name>
quill issue start <number>
quill issue --help
```

`quill issue -h` also shows help. Successful commands and help exit `0`.
Invalid arguments print the issue usage to stderr and exit `1`.

## Read a tree

`quill issue tree <number>` prints the issue and two levels beneath it, from
one `gh api graphql` request. Each line is `#<number> <mark> <title>`,
indented two spaces per level, in GitHub's sub-issue order:

```text
#428 [ ] Make Tenet cheaper to run
  #429 [x] Make the paths cheaper
  #430 [ ] Review the per-call floor
    #432 [ ] Review and trim what the per-call floor is made of
    #433 [ ] Re-measure the per-call floor (blocked by #432)
```

- Marks: `[ ]` open, `[x]` closed as completed, `[-]` closed as not planned.
- ` (blocked by <ref>, ...)` lists open blockers only.
- An issue or blocker in another repository is written `<owner>/<repo>#<number>`.
- A closed issue prints its own line but not its sub-issues. `--all` prints them.
- `--bodies` prints each issue's body under its line, each body line prefixed
  with the issue's indent and `  | `. An empty body prints nothing.
- Sub-issues are read 100 per issue and blockers 20 per issue. A longer list
  prints `… <n> more not shown` one indent deeper. A third level is read by
  running `tree` on the issue above it.

`--ready` prints only the **ready issues**: open, unclaimed, with no sub-issues,
with every blocker on them and on each ancestor in the tree closed, and with
no Status in the `started` category.
At the second level, quill reads sub-issue counts without reading the issues
themselves. Parents with open sub-issues below that level are excluded from
the ready list.
GitHub doesn't carry a parent's blockers down, so quill checks each ancestor.
They print grouped under their parent; `--bodies` works with it and `--all`
has no effect:

```text
#430 Review the per-call floor
  #432 Review and trim what the per-call floor is made of
```

With none ready, it prints `No ready issues under #<root>.` and exits `0`.

An issue someone has started is **claimed**: it has an assignee, a linked branch (from
`gh issue develop`, say), or an open pull request that will close it. A claimed
issue with no sub-issues is left out of the ready list and named on a line after
it, with its first pull request, first branch or first assignee, in that order
of preference.

```text
claimed: #433 (pull request #451), #434 (branch feature/floor-measure), #435 (assignee @alex)
```

`--ready` reads Status in the same tree request. Open issues whose blockers
and ancestors' blockers are closed appear on a `started:` line if their
Status category is `started` and they have no sub-issues or are second-level
parents with unfinished sub-issues. A claimed issue with no sub-issues
appears on `claimed:` only. A finished parent appears on
`finished, still open:` only. The root and first-level parents still group
their ready sub-issues regardless of Status. An issue with no Status is
eligible for the ready list under the other readiness rules.

The `started:` line follows `claimed:`, when present, and precedes the
finished parents. References appear in tree order, separated by `, `, with
the repository prefix for issues in other repositories. An empty line is omitted.

```text
started: #436, other/project#437
```

A **finished parent** is an open issue whose sub-issues are all closed, which
happens when a pull request's `Closes #n` closes the last one: GitHub doesn't
close the parent. `--ready` names finished parents at the root and first level
when it read all their sub-issues, and at the second level using the sub-issue
counts, on the last line:

```text
finished, still open: #441
```

`--ready` changes nothing. To close a finished parent and any parents it
finishes, run `quill issue close <parent> --cascade`. A pull request or branch
in another repository is written `<owner>/<repo>#<n>` or
`<owner>/<repo>:<branch>`.

## Set Status

`quill issue status 12,13,14 "Under review"` sets GitHub's native issue Status.
Quote names containing spaces. One GraphQL read fetches the repository options
and current values. Names match regardless of case. An unknown name or missing
issue stops the batch before any write. Mutations set distinct issues in
chunks of at most 20, in input order. Each successful chunk prints its
transitions immediately. A failed chunk stops the command with exit `1`
and names only its issues. GitHub can apply part of a mutation before
reporting an error. Check the failed chunk's issues before retrying.
Each transition is
`#<n> <old Status or none> → <new Status>`.

## Start an issue

`quill issue start <number>` assigns the issue to the signed-in user and sets
its Status to the repository's first option in the `started` category.
It prints the same transition as `status`. If you're the sole assignee, only
Status changes. A closed issue, any other assignee or a missing option stops
the command before writing. The claim uses one read followed by one mutation.
Another user can claim the issue between those requests, and a failed Status
change can leave the assignment in place.

After the claim, quill walks up the parent chain, setting each open parent
in the same repository to the same Status. A parent already in the `started`
category keeps its Status and the walk continues. Parents in another
repository or closed parents stop the walk. Only the issue passed to
`start` gets an assignee. Each parent moved prints the same transition
as `status`. Parents left alone print nothing. If a parent read or write
fails, the command exits `1` naming the parent. The claim and successful
transitions stay in place. Rerunning `start` on your claimed issue resumes
the walk. Dropping or returning an issue leaves its parents' Status as is.

## Close an issue

`quill issue close <number>` closes the issue as `completed`, or as not
planned with `--reason not-planned`. `--comment-file <path>` posts that file
as a comment first, and `-` reads it from stdin; a failed comment leaves the
issue open. With `--cascade`, quill then closes each parent left with no open
sub-issue, as not planned when every sub-issue was closed as not planned and
completed otherwise, and stops at the first parent that still has one open.
A rerun after a failure finishes the job. If the comment posted but the close
failed, a rerun with the same `--comment-file` posts the comment again; rerun
without it.
An issue in another repository is written `<owner>/<repo>#<n>` in these lines.

```text
closed #<n> (completed)
closed #<n> (not planned)
#<n> already closed
closed #<parent> (<reason>): no open sub-issues
kept #<parent> open: <k> open sub-issue(s)
```

## Reorder a sub-issue

`quill issue move <number> --after <sibling>` (or `--before`) moves a
sub-issue next to a sibling under their shared parent, by issue numbers, and
prints `moved #<n> after #<m> under #<parent>` (or `before`).

## Failures

Each prints to stderr and exits `1`. A gh failure prints gh's own stderr
first.

```text
quill issue needs the GitHub CLI (gh).
Issue #<n> not found.
No Status options in this repository.
Unknown Status '<name>'. Options: <name>, <name>, ...
Status failed: gh exited <code> on #<n>[,#<n>...].
Start blocked: #<n> is closed.
Start blocked: #<n> is assigned to someone else.
Start blocked: no Status in the started category.
Start failed: gh exited <code> on #<n>.
Move blocked: #<m> is not a sibling of #<n>.
Close blocked: comment on #<n> failed.
Tree failed: gh exited <code> on #<n>.
Close failed: gh exited <code> on #<n>.
Move failed: gh exited <code> on #<n>.
<Command> failed: invalid gh response on #<n>.
Close failed: could not read all sub-issues on #<n>.
```

For a batch, an invalid response may also name the comma-separated issue list.

Every line printed before a failure stays true.

