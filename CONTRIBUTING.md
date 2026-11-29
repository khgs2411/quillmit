# Contributing

## Run from source

Use zsh, Git, Bun 1.4.4, Python 3.9 or later, curl, tar, and a SHA-256 tool
(`sha256sum` or `shasum`). Bun runs the TypeScript test suites. Python is still
needed by inline scripts in `test_quill.sh` and the installer's Claude Code
settings update, and is required by `deploy`. AI commands also need an
authenticated provider CLI. PR creation needs an authenticated GitHub CLI.
Deterministic tests supply fake provider and GitHub commands.

Clone the repository and prepare its private TUI dependency:

```sh
git clone https://github.com/khgs2411/quillmit.git
cd quillmit
```

Use `./quill` to run this checkout. Before using interactive PR or worktree
creation, run:

```sh
./scripts/setup-deps
./quill pr
```

`setup-deps` downloads the version pinned in `third-party/fzf.lock`, verifies its
SHA-256 checksum, and writes the binary and license to the ignored `.deps/`
directory. Quillmit does not use a global fzf binary. The normal installer
performs dependency setup inside its release staging directory.

## Verify changes

```sh
./scripts/check
```

This runs syntax checks, the CLI and release suites, PR and worktree contracts,
and real fzf terminal tests. It downloads the pinned private fzf binary. It needs
Bun 1.4.4, Python 3.9 or later, and pseudo-terminal access. AI and GitHub commands
are fake in these suites. Git repositories, worktrees, and local bare remotes are real.

For fast feedback while working, run `./scripts/check --quick`. It keeps all
shell syntax checks and the CLI, release, large-context, and simulated TUI
suites. The scripted worktree suite accounts for most cases and creates many
Git fixtures. The real TUI suite needs the pinned fzf download and
pseudo-terminals. Both suites run in the full offline gate required before
handing back a change. `--quick` and `--live` are mutually exclusive.

For the complete release gate, including real AI usage:

```sh
./scripts/check --live
```

The live smoke test uses the checked-out `quill.config` and installed provider CLI.
It incurs model usage and requires authentication. The current configuration uses
`gpt-6-luna` with low reasoning and Fast mode. The fallback remains `gpt-6-luna`
with low reasoning, so no alternate model retry occurs. It tests a
real AI-generated branch and worktree, remote-default selection, links, listing,
local removal, pending and ignored files, locks, active Git operations, upstream
checks, unpushed commits, and remote failure. Its repositories and remotes are
temporary. It never pushes to GitHub. It does not force a real provider failure;
deterministic tests cover fallback and invalid responses.

To also create a live smoke worktree in this checkout:

```sh
bun --no-env-file --config=/dev/null test_worktree_live.ts --checkout
```

This command first runs the isolated live smoke test. It then creates one new
AI-named worktree here. It checks the links and removal guards, then removes only
that test's clean worktree and unchanged branch. It leaves the main `.gitignore`
rule visible. Existing branches and worktrees are not removed. If unexpected work
appears in the smoke worktree, cleanup stops for inspection.

`deploy` always runs `./scripts/check --live`, including on `--resume`, before
its isolated install, commit, push, tag, publication, or normal installation.
A failure stops deployment. Public CI runs `./scripts/check` without live AI;
contributors do not need provider credentials to run the deterministic suites.

Individual suites remain available. Run `./scripts/setup-deps` before the real
terminal suite (`test_tui_real.ts`):

```sh
zsh test_quill.sh
bun --no-env-file --config=/dev/null test_large_context.ts
zsh test_release.sh
bun --no-env-file --config=/dev/null test_tui.ts
bun --no-env-file --config=/dev/null test_worktree.ts  # Scripted naming, base recording, land, sweep and removal
bun --no-env-file --config=/dev/null test_tui_real.ts
bun --no-env-file --config=/dev/null test_worktree_live.ts
```

`test_large_context.ts` uses fake providers and disposable repositories without
installing anything or creating commits outside them. It checks payload filtering,
sequential batches, failure handling, cancellation, timestamped terminal output,
commit/push timing through fake Git actions, and large PRs drafted from commit
messages with their subjects fallback. To also verify an existing
repository's staged diff through the read-only `--quit` flow:

```sh
bun --no-env-file --config=/dev/null test_large_context.ts --staged-repo /path/to/repository
```

The staged-repository check compares the index, HEAD, and working-tree status
before and after generation. Provider calls and logs remain in its temporary
test directory.

The worktree suite covers the scripted commands with temporary repositories and
local bare remotes. It checks branch kinds and topics, base and start recording,
merge verification and retry, sweep previews and merge proof, and removal guards.
Also check layout in your own terminal when changing the TUI. Terminal smoke tests
do not prove visual quality in every terminal.

To check a package without replacing your normal installation:

```sh
QUILLMIT_SKIP_AGENT_GUIDE=1 ./install --bin-dir ./tmp/install/bin --install-root ./tmp/install/packages
./tmp/install/bin/quill --version
```

This downloads the pinned dependency. `QUILLMIT_SKIP_AGENT_GUIDE=1` skips agent
files for this run without changing the remembered opt-out. The deploy check
install uses the same mechanism; its final local install refreshes the guide
unless you opted out. Installer tests isolate both `HOME` and `CODEX_HOME`.
`tmp/` is ignored. Reusing a version with
different bytes is refused; remove only this disposable installation before
repeating the check with changed code. The end-user installer does not run tests
or require AI authentication; maintainers must pass the release gate first.

## Dependencies

To update fzf, change its version and platform checksums in
`third-party/fzf.lock`, review its license, and run dependency setup again.
Verify the supported macOS and Linux platforms before claiming compatibility.
Keep the downloaded binary out of Git. Commit the lock file and license.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `quill` | CLI parsing, provider calls, commit and PR workflows |
| `scripts/worktree/` | Worktree commands: `main` (entry, flags, inventory, list, dispatch), `policy` (plain, strict and sweep failure policies), `create`, `proof`, `remove`, `land`, `sweep` |
| `test_worktree.ts` | Scripted worktree command contracts with disposable Git repositories |
| `quill.config` | Packaged provider defaults |
| `QUILLMIT.md` | Packaged Agent Guide, refreshed beside existing Global Instructions Files |
| `scripts/setup-deps`, `third-party/` | Pinned TUI binary and license |
| `scripts/check`, `test_*` | Verification entry point and suites |
| `install`, `deploy`, `scripts/version` | Installation, publication, and version selection |
| `.github/workflows/test.yml` | Deterministic and terminal checks on macOS and Ubuntu |

## Pull requests

- Keep changes focused and preserve the `quill` command name.
- Add or update tests for behavior changes.
- Keep provider output quiet unless `--verbose` is enabled.
- Update command help and documentation with public behavior changes.

## Commit messages

Use clear titles such as `Add provider selection for Claude and Gemini`.
Quillmit intentionally avoids conventional prefixes such as `feat:` and `chore:`.

## Maintainer releases

For command use and recovery, see the [README](README.md) and
[troubleshooting guide](docs/troubleshooting.md). Report security concerns as
described in [SECURITY.md](SECURITY.md).

Follow [docs/releasing.md](docs/releasing.md). Installation, source development,
and GitHub publication are separate actions. Running the tests does not publish.
