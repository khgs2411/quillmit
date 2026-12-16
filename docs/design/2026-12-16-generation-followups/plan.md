# Implementation plan: Claude reasoning effort and commit body bounds

Source spec: [SPEC.md](SPEC.md). Every task clears
[CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked in GitHub Issues
on khgs2411/quillmit; this list is their ordered index. Both touch `quill`, so
one worker builds them in order, one commit each.

1. [#107](https://github.com/khgs2411/quillmit/issues/107) Claude reasoning effort, `CLAUDE_REASONING_EFFORT` (D1). S1, S2.
2. [#106](https://github.com/khgs2411/quillmit/issues/106) Commit bounds in words and the 72-character body wrap (D2, D3). S3, S4.

After the tickets: one live Claude PR call to confirm 0 thinking tokens, effort
review, PR, merge, release.
