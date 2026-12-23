# Spec: Repository hooks — V1

Status: proposed

Implements [#145](https://github.com/khgs2411/quillmit/issues/145).

## Objective

A repository carries its own **setup file**, `quill.json`. `quill init` creates
it, and a person or an agent fills in the commands to run at named moments (**hooks**) of
quill's own commands. V1 has one hook, `pre-pr`: `quill pr` runs its commands
first, and a failure means no AI call and no pull request.

The file belongs to the repository. Nothing about it goes in the personal
`quill.config`. Hooks run on this machine, and only when a quill command
reaches that moment: quill installs nothing in `.git/hooks`, and plain `git`
and `gh` never trigger them.

Quill runs the command it is given and knows nothing about what it checks, as
[ADR 0012](../../adr/0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md)
settled for issue trees.

## Commands

| Command | Does |
| --- | --- |
| `quill init [repo]` | Creates `quill.json` at the repository root |
| `quill init --hook pre-pr "<command>" [repo]` | Also adds a command to a hook |
| `quill approve [repo]` | Allows the setup file's current commands to run in this clone |
| `quill pr --no-hooks` | Opens the pull request without running `pre-pr` |

`init` and `approve` become first words like `pr`. A repository in a folder
with one of those names is still reachable as `quill ./init`.

## Behaviour

### H1. The setup file

```json
{
  "hooks": {
    "pre-pr": ["./scripts/check"]
  }
}
```

- **H1.1** `quill init` writes this file with an empty `pre-pr` list and
  prints its path. `--hook` appends a command to the named hook and can be
  repeated. Neither needs a terminal.
- **H1.1a** `init` is safe to run again. An existing file keeps its commands and
  their order, a command already in the hook isn't added twice, and a run with
  nothing to add leaves the file untouched and exits 0. An invalid file is
  refused, never rewritten.
- **H1.2** Quill reads the file at the root of the worktree it runs in. It is
  parsed as JSON by Bun and never sourced, so reading it can't run anything.
- **H1.3** A hook's value is a list of commands, each one line of zsh. They
  run in order and stop at the first failure. An empty list, or a missing hook,
  means nothing to run.
- **H1.4** Invalid JSON, a key or hook quill doesn't know, a value that isn't a
  list of non-empty strings, or a command with control or invisible formatting characters stops the
  command with exit 1 and names the problem. An ignored typo would silently
  skip the check, and hidden characters could disguise what is being approved.

### H2. Approval

- **H2.1** A hook's commands run only if this clone has approved the exact text
  of each. Otherwise none runs: `quill pr` prints the unapproved ones, says to run `quill approve`, and
  exits 1. This is the same with and without a terminal. There is no prompt.
- **H2.2** `quill approve` prints each command it approves and records them
  in the clone's local git config as `quill.approved-pre-pr`, one value each,
  replacing the earlier ones. Only the local
  scope is read. A clone never brings that config with it, and linked worktrees
  share it, so one approval covers every worktree.
- **H2.3** An added or changed command requires a new approval, including for
  the person who changed it. `init --hook` doesn't approve what it adds, so
  approval has one path.
- **H2.4** Approval covers the text in `quill.json`, not the contents of a
  script it calls. It stops a repository running a command its user hasn't
  seen. It isn't a sandbox, and doesn't stop an agent that can run
  `quill approve`. The agent guide tells agents to ask their user first.

### H3. `pre-pr`

- **H3.1** It runs once per `quill pr`, at the repository root, after the base
  is chosen and before the text is generated. Choosing another base from the
  preview doesn't run it again.
- **H3.2** The setup file, the approval and H3.3 are checked before the fetch
  and base selection, so those failures come at once.
- **H3.3** With a command to run, a working tree with anything uncommitted,
  untracked files included, stops `quill pr` with exit 1 and lists the paths.
  The command would test files the pull request doesn't contain. Ignored files
  don't count. The same check follows the last command, which catches one that
  rewrites files.
- **H3.4** `--prepare` runs it before generating, and `--create-from` runs it
  again before creating, since commits may have been added between the two.
- **H3.5** Quill doesn't look for an existing pull request. The hook runs on
  every `quill pr`, and `gh` then refuses a duplicate as it does today. A
  `git push` to an open pull request doesn't run it.

### H4. Output and failure

- **H4.1** The command's stdout and stderr are shown in full as they arrive. It
  runs through the supervised runner `land --verify` uses, so Ctrl-C stops
  everything it started.
- **H4.2** Every failure below exits 1, with its message on stderr:

| Case | Message |
| --- | --- |
| Not approved | `Pull request blocked: pre-pr is not approved in this clone. Review these commands, then run quill approve:` then the commands |
| Uncommitted work | `Pull request blocked: pre-pr needs a clean working tree. Commit or remove:` then the paths |
| Exit 127 | `Pull request blocked: pre-pr command not found (exit 127): <command>` |
| Other non-zero | `Pull request blocked: pre-pr failed (exit <n>): <command>` |
| Tree changed by the command | `Pull request blocked: pre-pr changed the working tree. Commit or discard:` then the paths |

- **H4.3** `--prepare` still prints the draft's path as the last stdout line.

### H5. Skipping

`--no-hooks` skips the setup file entirely: no parsing, approval or
clean-tree check. When `quill.json` exists it prints
`Skipping hooks: quill.json was not read.` It works with every form of
`quill pr`, `--create-from` included.

## Project structure

| Path | Change |
| --- | --- |
| `quill` | Parses the two commands and the flag, and calls the hook in the PR flow |
| `scripts/setup-file.ts` | New: creates and validates `quill.json` |
| `test_quill.sh` | The behaviours below |
| `docs/configuration.md`, `docs/usage.md`, `README.md`, `QUILLMIT.md` | The contract |

Standing commands, conventions and layout are in
[development.md](../../development.md) and [CONSTRAINTS.md](../../../CONSTRAINTS.md).

## Testing strategy

One seam: the `quill` executable against a scratch repository, with the fake
provider and fake `gh` that `test_quill.sh` already has. Their capture files
prove that no AI call and no pull request happened. It misses a real GitHub
call, which this change doesn't alter. The Ctrl-C path is tested by signalling
quill while a hook waits.

## Boundaries

- **Always:** update the page that owns each changed contract in the same ticket.
- **Ask first:** adding a permission rule for `init` or `approve` to the auto
  mode cleanup allowance. V1 adds none.
- **Never:** source or evaluate the setup file; run an unapproved command; write
  to `.git/hooks`.

## Success criteria

1. With no `quill.json`, `quill pr` makes the same calls and prints the same
   output as 1.5.1. The existing PR tests pass unchanged.
2. A failing `pre-pr` leaves both the provider and `gh pr create` uncalled, and
   exits 1 with the command's whole output shown.
3. A passing `pre-pr` leads to the pull request.
4. A `quill.json` holding shell syntax runs nothing when read, and its command
   runs nothing until approved. A changed command needs approval again.
5. An approval given in one worktree holds in another of the same clone.
6. An untracked file blocks before the command runs.
7. `--create-from` with a failing `pre-pr` creates nothing.
8. A missing command and a failing one print different messages.
9. With two commands, a failing first one means the second never runs.
10. Without a terminal, `quill init --hook` run twice leaves one copy of its
    command and every command the repository added itself.

## Out of scope (deferred)

- **`pre-commit` and `pre-push` hooks.** Each is a new row in the same file.
  They need their own answer on uncommitted work, since a commit always has
  some, and git's own hooks already run when quill commits and pushes.
- **Remembering a pass for a commit**, so `--create-from` needn't repeat it.
- **Passing the base branch to the command**, until a command needs it.

## Open questions

1. Is `pre-pr` alone right for V1, or should `pre-commit` and `pre-push` ship
   with it? Recommended: `pre-pr` alone. It has the clear need, and git already
   runs a repository's own commit and push hooks under quill.
2. Should untracked files block (H3.3)? Recommended: yes. A file someone forgot
   to add is the likeliest way for a check to pass here and fail elsewhere.
