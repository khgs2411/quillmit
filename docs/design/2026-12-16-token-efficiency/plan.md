# Implementation plan: token efficiency

Source spec: [SPEC.md](SPEC.md). Decisions: [ADR 0015](../../adr/0015-prs-send-their-diff-only-when-it-is-small.md)
(PR diff limit), [ADR 0016](../../adr/0016-provider-calls-run-isolated.md)
(isolated provider calls). Every task clears
[CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked in GitHub Issues
on khgs2411/quillmit; this list is their ordered index.

## Task list

All but #102 change `quill`'s provider and prompt code, so they run in order
on one worker branch, one commit each. #102 touches only
`scripts/filter-diff.ts` and can run beside them. The riskiest ticket, #99
(version-bound Codex flags), goes first.

1. [#99](https://github.com/khgs2411/quillmit/issues/99) Run provider calls isolated from the user's agent setup. C1, S1.
2. [#100](https://github.com/khgs2411/quillmit/issues/100) Send a PR's diff only when it is under `PR_DIFF_MAX_BYTES`. C2, S2.
3. [#101](https://github.com/khgs2411/quillmit/issues/101) Ask for concise commit and PR messages. C3, S6.
4. [#102](https://github.com/khgs2411/quillmit/issues/102) Collapse lockfile and minified-file hunks. C4, S3.
5. [#103](https://github.com/khgs2411/quillmit/issues/103) Skip a provider whose usage limit is spent until its reset time. C5, S4.
6. [#104](https://github.com/khgs2411/quillmit/issues/104) Drop timestamps and the commit message echo in non-terminal runs. C6, S5.

### Checkpoint

7. [#105](https://github.com/khgs2411/quillmit/issues/105) Liad approves S7, the live re-run of the
   [baseline](research/baseline.md); the lead runs it and records the numbers
   here and in `PERF.md`. Gaps against the success criteria become fix tickets.

## After the tickets

Effort review, changelog entry and release per [docs/releasing.md](../../releasing.md),
PR, merge.

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| A Codex `-c` key or `--disable` name is unknown in another version | High: generation fails or silently keeps the overhead | Minimum version documented; S7 measures the real effect |
| `--ignore-user-config` still loads `~/.codex/AGENTS.md` | Low: ~1.4k tokens | Accepted in the spec; S7 shows it |
| Shorter messages lose useful detail | Medium | S7 output reviewed by Liad at the checkpoint |
