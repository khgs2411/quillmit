# Spec Delta: `--ready` sees linked work and finished parents

Status: implemented

Changes [Issue tree commands — V1](../2026-12-10-issue-tree-commands/SPEC.md),
section I1.4. Everything else in that spec stands.

## Objective

Two blind spots in `quill issue tree --ready`, both met when several agents
work one tree:

1. **Taken work looks free.** An issue someone has started still prints as
   ready, so a second agent can pick it up. GitHub already records that work
   started: a branch linked to the issue, or an open pull request that will
   close it.
2. **A finished parent stays open, unseen.** When a pull request's
   `Closes #n` closes the last open sub-issue, GitHub closes that sub-issue
   but not its parent (assumption A1). The parent is not a leaf, so `--ready`
   never prints it, and nobody notices it is done.

The repair for (2) already exists: `quill issue close <n> --cascade` on an
already-closed issue prints `#<n> already closed` and cascades from its
parent (I2.1, I2.2). So this delta adds only detection, and no new command.

### Assumptions (correct any before approval)

- **A1.** GitHub doesn't close a parent issue when its last sub-issue closes.
  The live check confirms this before release.
- **A2.** Only `--ready` changes. The plain outline, `--all`, `--bodies`,
  `close` and `move` print exactly what they print today.

## New Behavior

### I1.4a Claimed issues are not ready

A **claimed issue** is an open issue with a linked branch, or with an open
pull request that will close it. `--ready` leaves claimed issues out of the
ready list. After the groups, it prints one line naming them, so a stale
claim (an abandoned branch) stays visible:

```
#430 Review the per-call floor
  #432 Review and trim what the per-call floor is made of
claimed: #433 (pull request #451), #434 (branch feature/floor-measure)
```

- A claimed issue is named in that line only if it would otherwise be ready.
- Each issue is shown with its first linked pull request, or with its first
  linked branch when it has no pull request.
- When nothing is ready, `No ready issues under #<root>.` prints first, then
  the `claimed:` line if there is one.
- A pull request or branch in another repository is written
  `<owner>/<repo>#<n>` or `<owner>/<repo>:<branch>`.

### I1.4b Finished parents are named

A **finished parent** is an open issue in the tree that has sub-issues, all of
them closed. `--ready` ends with one line naming each finished parent whose
sub-issues it read in full (the root and the first level; I1.3 bounds the
depth), after the `claimed:` line:

```
finished, still open: #441
```

It only reports. Closing stays with the caller, through
`quill issue close <n> --cascade` on the parent's last closed child or on the
parent itself.

### Still one call

Both checks come from the one request of I1.2. Each issue in the fragment
gains `linkedBranches(first: 1)` with the branch name and
`closedByPullRequestsReferences(first: 1, includeClosedPrs: false)` with the
pull request number, each with `totalCount`. That adds 3 nodes per issue,
about 30,300 more, which puts the request at about 242,000 nodes, under
GitHub's 500,000. Both fields were checked against the live API on #428.

## Glossary

Done with this spec: *Claimed issue* and *Finished parent* added, and
*Ready issue* now excludes a claimed issue.

## Testing Strategy

New cases in `test_issue.ts`, with the same fake `gh`:

- **T9 Claimed.** In the canned #428 tree, #432 given an open closing pull
  request: `--ready` prints `No ready issues under #428.` and then
  `claimed: #432 (pull request #451)`, still from one gh call. A linked branch
  instead prints `(branch <name>)`. This catches the exclusion and the line,
  but misses GitHub's real link semantics, which the live check covers.
- **T10 Finished parent.** An open first-level issue whose sub-issues are all
  closed prints `finished, still open: #<n>`. An open parent with one open
  child prints no such line.
- **T11 Unchanged.** The T1 outline, `--all` and `--bodies` output stays
  byte-identical when the response carries the new fields.

Live check by hand before release, in a throwaway tree in tenet that is
closed afterwards (a live write, so it needs approval):

- `gh issue develop` on a ready item takes it out of `--ready` and puts it on
  the `claimed:` line.
- Closing the step's last item through a merged `Closes #n` pull request
  leaves the step open (A1) and prints it on the `finished, still open:` line.
- `quill issue close <step> --cascade` then closes it.

## Success Criteria

1. `./scripts/check` and gitleaks pass, with T9 to T11 included.
2. The live check above shows both lines.
3. The README's "Issue trees" section and `quill issue --help` list both
   lines. `QUILLMIT.md` stays as it is, at its byte budget.

## Boundaries

As the V1 spec. Additionally, **never:** have `--ready` close, reopen or
unlink anything.

## Out of Scope (Deferred)

- Marking claimed issues in the plain outline: that changes existing output
  (A2). `--ready` is where callers choose work.
- An automatic cascade on merge, such as a GitHub Action: it means
  per-repository setup, and the finished-parent line covers the gap at the
  next read.
- Tenet's `roadmap` skill: once this ships, it uses both lines, and lists
  every open roadmap across repositories with
  `gh search issues --owner <owner> --label roadmap --state open`. That is
  tenet's change.

## Open Questions

None.
