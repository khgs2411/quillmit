# Spec: Agent install pipeline

## Objective

An agent running in Claude Code or Codex gets through task start, commit, push,
merge and cleanup with no blocked or denied quill command. The user installs that
with `./install`, which has one clearly separated pipeline per provider and asks
before it widens what an agent may do.

Decisions and their reasons: [ADR 0011](../../adr/0011-installer-has-a-pipeline-per-provider.md).

## Installer

```text
install [--bin-dir dir] [--install-root dir]
        [--agent-guide | --no-agent-guide]
        [--auto-mode-cleanup | --no-auto-mode-cleanup]
        [--land-rule | --no-land-rule]                      # new

install the binary            (unchanged)

claude_pipeline()             # its output sits under "Claude Code:"
    guide: copy ~/.claude/QUILLMIT.md, keep the line "@QUILLMIT.md" in CLAUDE.md
    allowance: take the flag or ask; write the autoMode.allow entry and the 8 rules
    land rule: only while the allowance is on, take the flag or ask;
        write "Bash(quill worktree land)" and "Bash(quill worktree land *)"

codex_pipeline()              # its output sits under "Codex:"
    guide: copy $CODEX_HOME/QUILLMIT.md
    replace "@QUILLMIT.md" or the absolute path to the guide next to AGENTS.md with the read line
    warn when AGENTS.override.md hides it (unchanged)
```

A provider whose instructions file is absent is skipped, as today.
`QUILLMIT_SKIP_AGENT_GUIDE=1` still changes no agent file or preference.

### Codex read line

```text
Quillmit Agent Guide: read <absolute CODEX_HOME>/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.
```

Install owns every line that starts with `Quillmit Agent Guide: read `: it
refreshes it in place, keeps one, and `--no-agent-guide` removes it.

### Prompts

Asked on a terminal only, default no.

```text
Add the auto mode entry and permission rules for quill -c, quill -a -c and quill worktree create, remove and sweep to ~/.claude/settings.json? The existing sweep permission also allows quill worktree sweep --pull, which fast-forwards the main checkout before retiring branches and runs repository hooks. Remove and sweep may be given --discard-ignored, which deletes ignored files, .env included. [y/N]
```

```text
Also add a permission rule for quill worktree land? Land merges into the base branch, and its --verify option runs any command passed to it, without a prompt. [y/N]
```

### Remembered answers and removal

| Input | Effect |
| --- | --- |
| A no to the allowance, or `--no-auto-mode-cleanup` | Removes the entry, the 8 rules and the land rules; remembered in `auto-mode-cleanup-disabled`; forgets a land yes |
| A yes to the land prompt, or `--land-rule` | Writes the two land rules; remembered in `land-rule-enabled` |
| A no to the land prompt, or `--no-land-rule` | Removes the two land rules; remembered in `land-rule-disabled` |
| `--land-rule` with `--no-auto-mode-cleanup` | Error, nothing changed |
| `--land-rule` while the allowance is off and not asked for | Error, nothing changed |
| A plain install | Never adds a grant without a yes. Land rules without `land-rule-enabled` are removed, as today |

The markers sit under the install root. A plain install still refreshes an
installed entry. It adds no rule; rules already present stay.

### Auto mode entry text

The `Quillmit worktree cleanup is allowed:` prefix is unchanged.

```text
Quillmit worktree cleanup is allowed: run quill worktree remove or sweep with --discard-ignored, which deletes the worktree's ignored files, .env included. Quill refuses to remove a worktree with pending changes or to delete an unmerged branch. The existing sweep permission also allows quill worktree sweep --pull, which fast-forwards the main checkout before retiring branches and runs repository hooks.
```

## Quill

- `quill worktree create`, `remove`, `land` and `sweep` refuse `--config` before
  reading the file, as a usage error. Today `quill worktree remove --config
  <file>` runs the file as shell code, under a permission rule that asks nothing.
  `list` keeps `--config`: it has no rule. The personal config file still applies
  to all of them.
- `--discard-ignored` prints one line per worktree in place of one per file
  (#43): `Discarding ignored: <count> files in <top-level entries>`. The tests
  that assert the per-file lines change with it, for that reason.

## Agent Guide

`QUILLMIT.md`, within its 900-byte budget:

```markdown
# Quillmit Agent Guide

- Run `quill` alone per call.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude Code prompts because `Bash(quill -c)` is exact.
- `quill --prepare` writes the message only.
- PR: after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. `list`, `remove`, `land` (local). `sweep --pull` fast-forwards the main checkout first. Failed pull sweeps nothing. `--discard-ignored` (remove/land/sweep) deletes ignored files, even `.env`. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a TTY.
```

## tenet

Merged only after the quill release it depends on is installed.

- `global/TOOLING.md`: the "its own call" rule also says no `cd`, pipe or chain.
- `global/WORKTREES.md`: says the same where it tells agents to run `quill
  worktree`, because an agent runs those commands before it reads the tooling
  rules (seen in a session on 2026-11-29):
  `Run each quill command alone: one per call, no cd, pipe, && or ;.`
- `global/codex/AGENTS.md`: the `@…/QUILLMIT.md` line becomes the Codex read line.

## Commands

```sh
./scripts/check            # every offline suite
./scripts/check --live     # before a release
gitleaks dir . --redact --no-banner
```

## Structure and style

The installer stays one zsh script with its embedded Python for
`settings.json`; the two pipelines are functions in it. Worktree behaviour stays
in `scripts/worktree/`. README, usage text and `QUILLMIT.md` carry the contract.

## Testing

`test_quill.sh` and `test_worktree.py`, against a throwaway `HOME` and
`CODEX_HOME`: every flag, prompt, remembered answer, removal and error in the
tables above; the Codex migration from both old link forms; the `--config`
refusal for all four commands with a file that would leave a marker; the summary
line.

## Boundaries

- Always: run `./scripts/check` before hand-back; keep every removal guard.
- Ask first: any rule or grant not listed here.
- Never: hand-edit `settings.json` or a tool-owned file; ship a `PreToolUse` hook.

## Success criteria

1. The installer tests above pass, and `./scripts/check` passes.
2. `quill worktree remove --config <file> x` exits with a usage error and the file does not run.
3. Five fresh auto-mode runs from task start through cleanup have zero denials and
   zero blocked-then-retried commands. A retried cleanup is a fail.
4. A fresh Codex session reads `QUILLMIT.md` before its first commit.
5. No worktree or branch of this effort remains.

## Out of scope

- A hook that approves chains (rejected, ADR 0011).
- Rules for `git push`, `quill -p`, `quill pr` or `git add`.
- A guarantee that agents never chain: a chain the rules don't cover still goes
  to the auto mode classifier.
