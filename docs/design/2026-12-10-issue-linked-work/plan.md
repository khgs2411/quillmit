# Implementation plan: `--ready` sees linked work and finished parents

Source spec: [SPEC.md](SPEC.md), a delta to
[issue tree commands](../2026-12-10-issue-tree-commands/SPEC.md). Decision:
[ADR 0012](../../adr/0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md).
Every task clears [CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked
in GitHub Issues on khgs2411/quillmit; this list is their ordered index.

Test seams:
- **S2**: the real `quill issue` against a fake `gh` on `PATH` replaying canned
  GraphQL (`test_issue.ts`). Catches the exclusion, the lines and the call
  count; misses GitHub's real link semantics.
- **S3**: the spec's live check in a throwaway tenet tree. The only check of
  the real fields and of assumption A1.

## Task list

Both change `printReady` in `scripts/issue.ts` and `test_issue.ts`, so they
run in order on one worker branch, one commit each. The README is the lead's,
written from the hand-back.

1. **#73** `--ready` leaves out claimed issues. S2.
2. **#74** `--ready` names finished parents. Blocked by #73. S2.

## After the tickets

1. S3 by the lead, with the user's approval for the live writes.
2. Effort review, PR, merge, release as [docs/releasing.md](../../releasing.md) says, installed locally.
3. tenet: the `roadmap` skill uses both lines and lists roadmaps across repositories.
