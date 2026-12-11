# Spec Delta: the Agent Guide names `quill issue`

Status: implemented

Changes the Agent Guide section of
[the agent install pipeline spec](../2026-11-29-agent-install-pipeline/SPEC.md).

## Objective

Agents learn quill from the Agent Guide, which loads into every session. The
guide doesn't mention `quill issue`, so outside tenet's `roadmap` skill agents
read issue trees with several `gh` calls. On 2026-12-11 Liad asked for agents
to use the issue commands everywhere, because they cost less.

## New Behavior

- `QUILLMIT.md` gains one line after the Worktrees line, and is otherwise
  unchanged:

  ```markdown
  - **Issues:** `quill issue tree <n>` reads sub-issues and open blockers in one call, cheaper than `gh`. `--ready` lists free ones, `--bodies` adds text. `close <n> --cascade` closes finished parents. `quill issue --help`.
  ```

- The guide's byte budget goes from 900 to 1,200 (Liad, 2026-12-11). The new
  guide is 1,121 bytes, and the budget leaves room for one more short line.

## Success Criteria

1. `test_quill.sh` checks the 1,200-byte budget and the new guide text, and
   asserts the guide contains `quill issue tree`.
2. `./scripts/check` and gitleaks pass.
3. After release, `~/.claude/QUILLMIT.md` and `~/.codex/QUILLMIT.md` hold the
   new line.
