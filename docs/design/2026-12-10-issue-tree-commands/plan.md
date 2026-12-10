# Implementation plan: issue tree commands

Source spec: [SPEC.md](SPEC.md). Decision:
[ADR 0012](../../adr/0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md).
Every task clears [CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked
in GitHub Issues on khgs2411/quillmit; this list is their ordered index.

Test seams:
- **S1**: `./install` against a throwaway `HOME` (`test_quill.sh`). Catches the
  rules written and removed; misses how Claude Code reads them.
- **S2**: the real `quill issue` against a fake `gh` on `PATH` replaying canned
  GraphQL (`test_issue.ts`). Catches arguments, call counts and output; misses
  GitHub's real schema and limits.
- **S3**: `quill issue tree 428` and `--ready` against tenet's live roadmap.
  The only check of the real GraphQL query.

## Task list

All five share `scripts/issue.ts`, `test_issue.ts`, the README and
`QUILLMIT.md`, so they run in order on one worker branch, one commit each.
#67 lays the dispatch and gh handling the rest reuse; the others are blocked
by it.

The README and `QUILLMIT.md` are written by the lead from the worker's
hand-back; the usage text in `quill` is the worker's.

1. **#67** `quill issue tree`: one-call outline, `--bodies`, `--all`, failures. Flagged. S2.
2. **#68** `tree --ready`. S2.
3. **#69** `quill issue close` with `--cascade`. Flagged. S2.
4. **#70** `quill issue move`. S2.
5. **#71** Installer allowance pre-approves `tree`. Flagged. S1.

## After the tickets

1. S3 by the lead: the spec's success criteria 2 and 3 in the tenet repository.
2. Effort review, PR, merge, release as [docs/releasing.md](../../releasing.md) says, installed locally.
3. tenet: the `roadmap` skill change that wraps these commands, its own spec on
   tenet's `feature/extend-roadmap-skill`.
