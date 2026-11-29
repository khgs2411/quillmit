# Implementation plan: agent install pipeline

Source spec: [SPEC.md](SPEC.md). Decision:
[ADR 0011](../../adr/0011-installer-has-a-pipeline-per-provider.md).
Every task clears [CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked
in GitHub Issues on khgs2411/quillmit; this list is their ordered index.

Test seams:
- **S1**: `./install` against a throwaway `HOME` and `CODEX_HOME`
  (`test_quill.sh`). Catches what is written and removed; misses how Claude Code
  and Codex read it.
- **S2**: the `quill` CLI against scratch repositories (`test_worktree.py`).
  Catches arguments and output; misses permission rules.
- **S3**: live auto mode sessions. The only check of the rules and the classifier.

## Task list

All three touch `quill`'s contract and tests, so they run in order on one worker
branch, one commit each.

1. **#45** Worktree commands with a rule refuse `--config`. Flagged. S2.
2. **#43** `--discard-ignored` prints one line per worktree. S2.
3. **#46** Installer pipelines, land rule consent, agent guide. Flagged. S1.

The README is written by the lead from the worker's hand-back.

## After the tickets

1. Effort review, PR, merge, `./deploy`.
2. Run the installer's allowance and land flags on this machine.
3. tenet: the run-alone rule (tooling and worktrees) and the Codex read line, then `./install files update`
   for both providers.
4. S3: the spec's success criteria 3 and 4.
5. Sweep the effort's worktrees and branches.
