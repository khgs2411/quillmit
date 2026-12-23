# Commits and pull requests

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

Run it from a Git repository. Quillmit reads the Git state locally, asks the
selected provider to write a concise commit message from that context,
previews it, prepares Git's `COMMIT_EDITMSG` file, then asks what to do next.
Git resolves that file separately for each worktree.
Quillmit asks for a title of at most 72 characters and, when it needs more
context, a body of one or two sentences, at most 30 words in total. Models
obey word counts better than widths, so Quillmit also wraps each generated
commit body line at 72 characters on word boundaries, before committing or
writing the `--prepare` file. The title is never wrapped, a single word longer
than 72 characters (such as a URL) stays whole on its own line, and blank lines
are kept. PR text is not wrapped. The staged file list in the prompt includes
change types and renames.

If files are staged, Quillmit generates the message from staged changes only.
If nothing is staged, it generates from the changed working tree.
Commit actions only commit staged changes by default.

When the Git context exceeds the selected provider's configured prompt budget,
Quillmit groups complete file diffs into bounded batches, summarizes those
batches sequentially, and makes one final provider call to synthesize the commit
message. A single file larger than a batch is split at diff-hunk boundaries,
with a byte-bounded fallback for an individual oversized hunk.

A pull request is drafted from the `base...HEAD` diff when it is at most
`PR_DIFF_MAX_BYTES` (default 24000 bytes) and the full prompt fits the
provider budget. Otherwise, one provider call uses every non-merge commit's
full message, oldest first, plus the diff `--stat`. Set `PR_DIFF_MAX_BYTES=0`
to always draft from commit history. If the full messages do not fit,
Quillmit uses commit subjects only; if those do not fit either, it stops before
calling the provider. The draft is only as good as the commit messages
([why](adr/0015-prs-send-their-diff-only-when-it-is-small.md)).
Progress reports `Large pull request: <count> commits, <size> KiB; writing
from commit <messages|subjects>.` when either limit is exceeded, using the
size that exceeded its limit. With a zero diff limit it reports
`Pull request diff disabled: <count> commits; writing from commit <messages|subjects>.`

Before measuring the provider prompt or batching context, Quillmit replaces valid inline Base64 data
URL payloads with placeholders retaining the media type, normalized encoded byte
count, and SHA-256 fingerprint. Filtering recognizes literal JavaScript/JSON
escapes, HTML entities, percent encoding, omitted padding, whitespace-wrapped
payloads, and concatenated string literals. Headers and URL fragments, surrounding
code, string joins, and diff markers are preserved. Bare Base64 and malformed
data URLs remain untouched. Hunks from lockfiles (`*.lock`, `package-lock.json`,
`pnpm-lock.yaml`, `bun.lock`, `Cargo.lock`, `go.sum`) and minified files
(`*.min.js`, `*.min.css`) keep their file headers and become one line per file,
`[Generated diff omitted: <file> +<added> -<removed>]`. No source code is evaluated.
This only changes AI context; staged files remain untouched. Commit and PR
generation use the same filtering. A failed batch stops
generation before synthesis. Cancellation terminates the active provider process
group and waits for its supervisor before removing temporary files.

In a terminal, status messages use local timestamps in `[DD/MM/YYYY h:mm:ss AM/PM]:`
format. When stdout is not a terminal, status lines carry no timestamp prefix.
The loading bar shows the active stage and elapsed time. Status output reports
the time spent preparing context, summarizing each batch, writing the final
message, and the generation total. Commit and push actions also report their duration.
Terminal output adds color and emphasizes the message title. Set `NO_COLOR` to
disable color; redirected output and `TERM=dumb` use plain text
without the loading animation (redirected output also drops timestamps). Display formatting never enters the generated
commit message or PR description.

By default it uses Codex. Other providers:

```sh
quill --claude
quill --gemini
quill --provider codex
```

For a specific repo:

```sh
quill /absolute/path/to/repo
```

To display the generated message and commit without an approval prompt (when
stdout is not a terminal, `-c` and `-f` skip the message block, because git's
commit summary already prints its title; `--prepare` still prints the message):

```sh
quill -c
quill -c -p
```

`--commit`, `--push`, and `--yes` remain accepted for compatibility and scripts.

To stage all changes before committing:

```sh
quill -a -c
quill -a -c -p
quill -f
```

`-a` is the short form of `--add`. It stages everything before generating the
commit message, even in interactive or non-commit modes. `-f` is the short form
of `--full`; both are equivalent to `quill --add --commit --push`.

`-p` is the short form of `--push`. It runs `git push` only after a successful
local commit. In interactive mode, `quill -p` pushes only if you choose
`[c]ommit`. Push failures leave the local commit in place. Quillmit uses Git's
configured push target and does not set an upstream. On a clean working tree, it exits
without pushing. To retry a failed push, use `git push`.

The equivalent long-form commands remain available:

```sh
quill --commit --push
quill --add --commit --push
quill --full
```

To create a pull request:

```sh
quill pr
```

Quillmit fetches the selected remote and opens a searchable base-branch list.
Type to filter the branches. Use the arrow keys or click to select a branch,
then press Enter or double-click to continue. Press Esc to cancel.

Quillmit generates a title and Markdown description from the committed
`base...HEAD` changes, then shows a scrollable preview with the source and target.
It asks for up to five one-sentence bullets about intent and behavior, with
no headings or file list.
Use the arrow keys, Page Up/Page Down, or the mouse wheel to scroll. Press Enter
to approve and create the PR. Press Esc to choose another branch and generate
new content. Press Ctrl-C to cancel. This workflow requires an interactive
terminal when selection or approval is needed. Piped numeric selections are
not supported.

For scripted use, provide the target and explicitly skip approval:

```sh
quill pr --remote origin --base master --no-preview
```

`--base` skips branch selection. `--remote` skips remote selection; it is optional
when the repository has only one remote. `--no-preview` approves PR creation
without displaying the preview. Omit it to review the generated content in the
TUI. Fully scripted use does not require a terminal or fzf. The branch must exist
on the selected remote and have commits to compare with the current branch.
If you press Esc from a preview, branch selection opens even when `--base` was
provided. Provider flags and the optional repository path work in both modes.

After approval, Quillmit calls `gh pr create`, assigns the pull request to your
authenticated GitHub account by default, and lets GitHub CLI push or fork the head
branch when necessary. Pass `quill pr --no-assignment` to skip assignment and assign
it yourself on GitHub later. Uncommitted changes are
not included. Provider and configuration flags remain available, for example
`quill pr --claude` or `quill pr --config /path/to/quill.config`.

## Branch names

Every form of `quill pr` checks the current branch against the repository's [branch-names](configuration.md#repository-setup-file) before fetching. A mismatch exits 1 with the branch and accepted patterns. Pass `--any-name` to accept a user-chosen name. It applies only to this invocation and pre-pr hooks still run. `--no-hooks` skips the entire setup file, including branch names.

## Refused lines

The repository can list [refused-lines](configuration.md#repository-setup-file)
in its setup file. With `quill pr`, all commits the selected base lacks are
checked before pre-pr commands or AI generation, and again if the base changes.
The generated title and body are checked before preview, preparation or creation.
When a commit contains a matched line, Quill exits 1 and prints
`Pull request blocked: quill.json refuses these lines. Reword the commits, then retry:`
followed by commit hashes, subjects and matched lines. A match in the title or body
prints `Pull request blocked: quill.json refuses these lines in the pull request text:`
followed by the lines, with exit 1.

`--create-from` checks the draft and commits absent from all local remote-tracking
copies of its base before running pre-pr. If refused-lines is configured and no copy
exists it exits 1 with `Pull request blocked: <base> has no local remote-tracking branch. Run git fetch first.`
Quill never edits commits or removes matched lines. `--no-hooks` skips these
checks along with the rest of the setup file. Commit commands never check them.

## Pull request hooks

When `quill.json` declares a non-empty `pre-pr` hook, every `quill pr` invocation
validates the setup file, checks clone-local approval of all commands, and
requires a clean working tree before fetching or selecting a base. Untracked
files count and ignored files do not. The commands run once at the worktree
root, in order, after base selection and before AI generation. Their stdout
and stderr stream to the terminal or caller. Ctrl-C stops the supervised
processes. The first failure stops the sequence, and after the last successful
command the working tree must still be clean. Choosing another base in the
preview regenerates the PR without rerunning the hook.

These failures write to stderr and exit 1 before creating a pull request:

| Case | Message |
| --- | --- |
| Unapproved command | `Pull request blocked: pre-pr is not approved in this clone. Review these commands, then run quill approve:` followed by the unapproved commands |
| Uncommitted changes | `Pull request blocked: pre-pr needs a clean working tree. Commit or remove:` followed by the paths |
| Command not found (exit 127) | `Pull request blocked: pre-pr command not found (exit 127): <command>` |
| Other non-zero exit | `Pull request blocked: pre-pr failed (exit <n>): <command>` |
| Tree changed by hook | `Pull request blocked: pre-pr changed the working tree. Commit or discard:` followed by the paths |

Invalid setup files also fail with an error describing the problem before
fetching. Approval is non-interactive. See [Repository setup file](configuration.md#repository-setup-file)
for creating and approving hooks. `quill pr --no-hooks` skips reading the setup
file, approval and clean-tree checks in every PR mode. If the file exists it
prints `Skipping hooks: quill.json was not read.`

The hook runs on each PR attempt, including attempts where GitHub CLI later
refuses an existing PR. Plain Git and GitHub CLI commands, including pushes to
an open PR, never trigger these hooks. Repositories without a setup file retain
the existing PR workflow.

## Agent PR review

Prepare a draft, read and optionally edit it with ordinary file tools, then approve
it with `--create-from`:

```sh
quill pr --prepare --base main --closes 3,4 --prompt "Explain the rollout"
# Read/edit the absolute path printed by prepare, for example:
quill pr --create-from /path/to/.git/QUILL_PR_EDITMSG
```

`--prepare` writes the same content as the preview to `QUILL_PR_EDITMSG` in Git's
metadata directory, prints its absolute path, and exits without creating a PR.
Each run overwrites the previous draft; linked worktrees get their own draft.
The pre-PR hook runs before generation, and the draft path remains the last
stdout line.
Provide `--base` and, with multiple remotes, `--remote` to run without a terminal
or fzf. `--prepare --no-preview` is also accepted. To decline, simply stop.
Commit-side `quill --prepare` continues to prepare `COMMIT_EDITMSG`.

The draft contains its entire target and reviewed content:

```text
From: feature
Into: owner/repo:main

Title

Markdown body
```

`--create-from <file>` uses the title and body exactly as written, without a
provider call, preview, remote selection, or fetch. It refuses a different current
branch (including detached HEAD), malformed target, missing title, or empty body.
It runs the pre-PR hook again before creation, since commits may have changed
since preparation. It accepts `--no-assignment`, `--no-hooks`, `--any-name` and a repository path; target, generation, provider,
and preview flags cannot be combined with it. It does not push the branch itself;
GitHub CLI handles an unpushed head as in the existing creation flow.

`--closes 3,4` appends a separate `Closes #3` and `Closes #4` line at the end of
the generated body. GitHub needs one closing keyword per issue: `Closes #3, #4`
does not close both, and ranges are unsupported. Only positive decimal numbers
are accepted; `0`, leading zeros such as `03`, empty items, `#3`, signs, ranges,
and words are rejected before
generation. Order and duplicates are preserved. Issue numbers are not looked up
on GitHub. Closing keywords take effect only when a PR targets the default branch.

`--prompt "text"` supplies guidance after Quillmit's output requirements.
Use it to request more than five bullets. The provider is instructed not to
write closing keywords;
deterministic closing lines come from `--closes`. Both flags also work with the
interactive preview and `--no-preview`, and closing lines survive regeneration
when another base branch is selected. They are rejected with `--create-from`,
which publishes the reviewed file without further generation or additions.

## Non-interactive use

The interactive commit prompt requires both stdin and stdout to be terminals.
Plain `quill` and `quill -a` refuse without them before staging or calling a
provider. A clean repository still prints "No changes to commit" and exits
successfully. Piping answers into the prompt is unsupported: replace `c` with
`-c`, `q` with `--quit`, and `p` with `--copy`. Editing and regeneration require
a person at a terminal.

To review a commit message before committing:

```sh
quill --prepare
# Read or edit the COMMIT_EDITMSG path printed on the last stdout line, then:
git commit -F /absolute/path/to/COMMIT_EDITMSG
```

`--prepare` keeps its human-readable "Prepared commit message at …" line and
prints the bare absolute path after it. Both `quill --prepare` and
`quill pr --prepare` report their prepared file as the last stdout line. Linked
worktrees use their own Git metadata file. When the commit repository is clean,
there is no prepared message or path; the successful no-op is reported instead.
Preparation leaves the index as it was unless you also pass `-a`.

For PRs, target selection and preview need a terminal. Provide `--base` and either
`--prepare` or `--no-preview`, plus `--remote` when there are several remotes:

```sh
quill pr --prepare --base main --remote origin
# Read or edit the QUILL_PR_EDITMSG path printed on the last stdout line, then:
quill pr --create-from /absolute/path/to/QUILL_PR_EDITMSG
```

Use `--no-preview` to create the generated PR immediately. Use the prepare and
`--create-from` loop above when review is needed.

Worktree creation from a task description needs a terminal for its preview. Agents should first
list existing worktrees and reuse a suitable one. When a new worktree is needed,
supply the topic or full branch name:

```sh
quill worktree list
quill worktree create --kind issue --topic retries
# For a local starting point without fetching:
quill worktree create --kind issue --topic local-retries --from HEAD
```

Review the listed worktrees, branch name, and starting point before creation.
The default starting point is the remote's default branch.

Commit flags `-c` (also `--commit` and `--yes`), `-f`, `--prepare`, `--copy`, and
`--quit` work without a terminal. `-c` with nothing staged refuses before calling
the provider and prints a `git add` hint; use `-a -c` to stage all changes first.
`-f` stages, commits, and pushes immediately. Clipboard modes still require a
working clipboard command.

## Other commit modes

To generate, preview, copy the message, and exit without committing:

```sh
quill --copy
```

`--copy` also prepares `.git/COMMIT_EDITMSG`.

To prepare and exit immediately:

```sh
quill --prepare
```

To print only and skip preparing:

```sh
quill --quit
```

To show the provider transcript while debugging:

```sh
quill --verbose
```

