# Quillmit

Quillmit writes commit messages and pull requests with a local AI CLI, and runs
the repeating worktree and branch operations around them, so people and AI
agents hand that work to one tool instead of doing it themselves.

## Language

### Agent instructions

**Agent Guide**:
Quillmit's short usage guide for AI agents, linked from each Global Instructions File.
_Avoid_: agent instructions, Quillmit block

**Global Instructions File**:
An AI agent's user-wide instructions file, such as Claude Code's `CLAUDE.md` or Codex's `AGENTS.md`.
_Avoid_: global prompt, agent config

### Worktree branches

**Branch kind**:
The category a branch's name starts with (feature, issue, change-request, release), saying what sort of work it holds.
_Avoid_: type, category

**Topic**:
The short kebab-case slug that names the work within a branch kind or prefix.
_Avoid_: name, slug

**Base**:
The branch a worktree branch was cut from and merges back into.
_Avoid_: parent, target, drive-base

**Land**:
To merge a reviewed branch into its base on this machine, then retire the branch.
_Avoid_: integrate, finish

**Sweep**:
To retire every branch whose work has already reached its base.
_Avoid_: prune, clean up
