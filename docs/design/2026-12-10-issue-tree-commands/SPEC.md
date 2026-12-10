# Spec: Issue tree commands — V1

Status: implemented

## Objective

An agent that works a GitHub sub-issue tree — a parent issue, its sub-issues,
theirs, and the blocked-by links between them — today reads it one level and
one issue at a time. Liad's agent framework (tenet) keeps roadmaps this way: a
roadmap issue, its steps as sub-issues, each step's items as theirs. Reading
one small roadmap (2 steps, 3 items) takes about 9 `gh api` calls and returns
about 63 KB, because each REST sub-issue entry is a full issue object. The
same tree comes back from one GraphQL query in 1.4 KB, and as an outline in
about 0.4 KB.

This effort adds `quill issue`: commands that read a tree in one call and
print it as a short outline, list the issues that are free to start, close an
issue together with the parents it finishes, and reorder a sub-issue by issue
numbers. No AI runs in them.

**Users.** An agent skill calling quill non-interactively (tenet's `roadmap`
skill first), and a person at a terminal. Both read the same output.

**Generic by design.** The commands know sub-issues, blocked-by links, open
and closed — GitHub's own concepts. They know nothing of roadmaps, steps or
labels. A caller's vocabulary stays in the caller.

**What gh already does well stays with gh.** Listing issues with their
progress (`gh issue list --label L --json number,title,state,subIssuesSummary`),
reading one issue's body, parent or blockers (`gh issue view N --json ...`),
creating a sub-issue (`gh issue create --parent N`) and adding or removing a
blocker (`gh issue edit N --add-blocked-by M`) are single cheap calls, so quill
wraps none of them.

### Assumptions (correct any before approval)

1. **gh is required** for `quill issue`, 2.94 or later, authenticated. Quill
   never calls the GitHub API itself.
2. **The repository is gh's.** Quill runs gh in the current directory, so gh
   picks the repository the way it always does (its default, or `GH_REPO`).
   Quill adds no repository flag: `--repo` already means a local path in
   `quill worktree`, and a second meaning would mislead.
3. **Two levels.** A tree is the root and two levels beneath it, enough for a
   roadmap's steps and items. A deeper level is read by running `tree` on the
   issue above it. One query can't hold three levels at GitHub's page size
   (I1.3).
4. **Additions only.** No existing command, flag or output line changes.

## Interface

`quill issue` is a public CLI contract. Every flag, exit code and output line
below is part of it, because callers parse them.

### Shapes

```
# scripts/issue.ts, run by quill with bun as quill runs its other .ts helpers

tree(root, ready, bodies, all) -> outline
  # crosses: network (one gh api graphql call)
  # fails: GhMissing, GhFailed, NotFound
close(issue, reason, commentFile?, cascade) -> closed[] + stop line
  # crosses: network; repeatable: an already-closed issue is reported, not an error
  # fails: GhMissing, GhFailed, NotFound, CommentFailed (the issue stays open)
move(child, after | before) -> moved line
  # crosses: network (one query, one mutation)
  # fails: GhMissing, GhFailed, NotFound, NotSiblings
```

New glossary terms: *Issue tree*, *Ready issue*, *Cascade*.

### I1 `tree`

```
quill issue tree <number> [--ready] [--bodies] [--all]
```

- **I1.1 Outline.** One line per issue, indented two spaces per level:
  `#<number> <mark> <title>`, then ` (blocked by <ref>, ...)` listing the
  issue's open blockers only; a closed blocker no longer blocks, so it isn't
  printed. Marks: `[ ]` open, `[x]` closed as completed, `[-]` closed as not
  planned. A blocker or sub-issue in another repository is written
  `<owner>/<repo>#<number>`. Sub-issues print in GitHub's sub-issue order.
  A closed issue prints its own line but not its sub-issues, so finished work
  costs one line however much it held.

  ```
  #428 [ ] Make Tenet cheaper to run
    #429 [x] Make the paths cheaper
    #430 [ ] Review the per-call floor
      #432 [ ] Review and trim what the per-call floor is made of
      #433 [ ] Re-measure the per-call floor (blocked by #432)
  ```

- **I1.2 One call.** The whole outline comes from one `gh api graphql` request.
  The repository comes from gh's `{owner}` and `{repo}` placeholders in the
  request's fields, so no extra call resolves it.
- **I1.3 Page sizes.** Sub-issues are read 100 per level (GitHub's limit of
  sub-issues per parent), blockers 20 per issue. 20 keeps the request under
  GitHub's 500,000-node limit for a query: 100 + 100×20 + 100×100 + 100×100×20
  = 212,100 nodes. When any list has more than its page, the outline prints
  `  … <n> more not shown` under that issue, never a silent cut.
- **I1.4 `--ready`.** Prints only the **ready issues**, grouped under their
  parent: `#<parent> <title>`, then each ready issue indented. An issue is
  ready when it is open, nothing is beneath it as read (it sits at the second
  level, or has no sub-issues at any level), and every blocker on it and on
  each of its ancestors in the tree is closed. A first-level issue with no
  sub-issues yet counts. GitHub doesn't carry a parent's blockers down, which
  is why quill checks every ancestor. With none ready, it prints
  `No ready issues under #<root>.` and exits 0.

  ```
  #430 Review the per-call floor
    #432 Review and trim what the per-call floor is made of
  ```

- **I1.5 `--bodies`.** Prints each printed issue's body under its line, every
  body line prefixed with the issue's indent and `  | `. An empty body prints
  nothing. Works with the outline and with `--ready`. The body is printed
  whole, links included: they are what a caller reads it for.
- **I1.6 `--all`.** Prints the sub-issues of closed issues too. It has no
  effect with `--ready`, since a closed issue is never ready.
- **I1.7 Same call.** `--bodies` and `--all` change what is printed, never how
  many calls are made: the one request of I1.2 fetches state, blockers and
  bodies for the whole tree.

### I2 `close`

```
quill issue close <number> [--reason completed|not-planned] [--comment-file <path>|-] [--cascade]
```

- **I2.1 Close.** Posts the comment first when `--comment-file` is given; a
  failed comment leaves the issue open and exits 1 with
  `Close blocked: comment on #<n> failed.` Then closes it with the reason,
  `completed` by default, and prints `closed #<n> (completed)` or
  `closed #<n> (not planned)`. An issue already closed prints
  `#<n> already closed` and carries on, so a rerun after a failure finishes
  the job.
- **I2.2 `--cascade`.** After the close, reads the parent's sub-issues. When
  none is open, it closes the parent and prints
  `closed #<parent> (<reason>): no open sub-issues`. The reason is
  `not planned` when every sub-issue was closed as not planned, since a parent
  whose children were all dropped was dropped too, and `completed` otherwise.
  Then it repeats with that
  parent's parent. It stops at the first parent with an open sub-issue,
  printing `kept #<parent> open: <k> open sub-issue(s)`, or at an issue with
  no parent, printing nothing more. An issue in another repository is
  written `<owner>/<repo>#<n>` in these lines, as in `tree`.
- **I2.3 Failure midway.** A gh failure prints
  `Close failed: gh exited <code> on #<n>.` and exits 1. Every line printed
  before it stays true.

### I3 `move`

```
quill issue move <number> (--after <sibling> | --before <sibling>)
```

- **I3.1** Moves the sub-issue next to its sibling under their shared parent
  and prints `moved #<n> after #<m> under #<parent>` (or `before`). Callers
  pass issue numbers; quill looks up the IDs GitHub's reorder needs.
- **I3.2** When the two issues have different parents, or none, it changes
  nothing and exits 1 with `Move blocked: #<m> is not a sibling of #<n>.`

### I4a Auto mode allowance

The installer's auto mode cleanup allowance gains `Bash(quill issue tree)` and
`Bash(quill issue tree *)`, under the consent it already asks for; its prompt
and the README name `quill issue tree` beside the worktree commands. `tree`
only reads, and agents call it most. `close` and `move` change GitHub, so they
get no rule and go to Claude Code's classifier each time, as `land` does
([ADR 0009](../../adr/0009-commits-are-pre-approved-and-land-is-not.md)).
Opting out removes the two rules with the others.

### I4 Shared failures and exit codes

| Case | Output (stderr) | Exit |
| --- | --- | --- |
| Success, including "no ready issues" | as above | 0 |
| gh not on `PATH` | `quill issue needs the GitHub CLI (gh).` | 1 |
| The issue doesn't exist in the repository | `Issue #<n> not found.` | 1 |
| Any other gh failure | gh's own stderr, then the command's failure line | 1 |
| gh succeeds with an unreadable response | `<Command> failed: invalid gh response on #<n>.` | 1 |
| A cascade parent has more sub-issues than one page | `Close failed: could not read all sub-issues on #<n>.`, before closing it | 1 |
| Bad flags or arguments | quill's existing usage error | quill's existing usage exit |

## Tech Stack

zsh dispatch in `quill`, one bun TypeScript helper (`scripts/issue.ts`),
invoked as quill already invokes `scripts/run-provider.ts`. No new
dependency. gh 2.94 or later (2.106 on the maintainer machine).

## Commands

As [CONSTRAINTS.md](../../../CONSTRAINTS.md): `./scripts/check` and
`gitleaks dir . --redact --no-banner`. Nothing new.

## Project Structure

| Path | Change |
| --- | --- |
| `quill` | Dispatch `issue`, its usage text and `quill issue --help` |
| `scripts/issue.ts` | New: the three commands |
| `install` | I4a: the two `tree` rules, the prompt text |
| `test_issue.ts` | New: contract tests, run by `./scripts/check` |
| `README.md`, `QUILLMIT.md` | Every flag, output line and exit code above |
| `GLOSSARY.md` | Done with this spec: the wider opening line, *Issue tree*, *Ready issue*, *Cascade*, and the `issue` branch kind told apart from a GitHub issue |

## Code Style

The repository's own: TypeScript as in `scripts/run-provider.ts`; output lines
as in the worktree commands — lowercase verb lines for what happened
(`closed #433 (completed)`), capitalised `<Command> blocked:` and
`<Command> failed:` lines for what stopped.

## Testing Strategy

`test_issue.ts`, in the style of `test_worktree.ts`: the real `quill` against a
fake `gh` on `PATH` that records its arguments and replays canned GraphQL
responses. No network.

- **T1 Outline.** The canned #428 tree prints exactly the I1.1 outline, from
  exactly one recorded gh call: #429's closed sub-issue hidden, #433's open
  blocker shown, no closed blocker shown. `--all` adds #431 under #429;
  `--bodies` adds each body's `  | ` lines, still from one gh call.
- **T2 Ready.** The same tree with `--ready` prints only #432; with #429
  reopened, it prints `No ready issues under #428.`, proving the parent's
  blocker holds back its children.
- **T3 Truncation.** A response whose blocker list reports a next page prints
  the `… more not shown` line.
- **T4 Cascade.** Closing the last open child closes its parent and stops at
  the grandparent with an open child, with the I2.2 lines in order; a rerun
  prints `already closed` and the same stop line. A parent whose children
  were all closed as not planned closes as not planned; one with any
  completed child closes as completed.
- **T5 Comment first.** A failing comment leaves no close call recorded.
- **T6 Move.** Sibling numbers produce one reorder mutation carrying both IDs;
  non-siblings produce no mutation and the I3.2 line.
- **T7 Failures.** gh missing, issue not found and gh exiting non-zero each
  print their I4 line and exit 1.
- **T8 Allowance.** The installer's existing allowance tests see the two
  `tree` rules added with consent and removed on opt-out, and no rule for
  `close` or `move`.

One live check by hand before release: `quill issue tree 428` and
`quill issue tree 428 --ready` in the tenet repository match T1 and T2.

## Boundaries

- **Always:** README, `QUILLMIT.md` and usage text change with every flag;
  `./scripts/check` passes.
- **Ask first:** any live write against a real repository.
- **Never:** roadmap, step or label vocabulary in quill; a call to the GitHub
  API other than through gh; a change to an existing command's output.

## Success Criteria

1. `./scripts/check` and gitleaks pass.
2. `quill issue tree 428` in tenet prints the I1.1 outline from one gh call,
   in under 1 KB.
3. `quill issue tree 428 --ready` prints only #432.
4. T4 proves a cascade closes a finished parent and stops at the first open
   one; T6 proves a move by issue numbers.
5. Every flag, output line and exit code appears in the README and
   `QUILLMIT.md`.
6. With consent, install writes the two `tree` rules and none for `close` or
   `move` (T8).

## Out of Scope (Deferred)

- `--json` output: no caller needs it yet; the outline is what agents read.
- A depth flag or a third level: one query can't hold it at GitHub's page
  size (I1.3); `tree` on the lower issue covers it.
- A label filter on `tree`: tenet's trees hold one kind of child per level.
- Wrapping `gh issue list`, `view`, `create` or `edit`: already one cheap call.
- Tenet's `roadmap` skill change: tenet's own spec, once this ships.

## Open Questions

None.
