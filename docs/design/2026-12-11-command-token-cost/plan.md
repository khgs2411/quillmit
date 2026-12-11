# Implementation plan: command token cost

Source spec: [SPEC.md](SPEC.md). Every task clears
[CONSTRAINTS.md](../../../CONSTRAINTS.md). Tasks are tracked in GitHub Issues
on khgs2411/quillmit; this list is their ordered index.

Test seams:
- **S1** `test_cost.ts`: both routes of each scenario, offline. Catches a
  command growing and a baseline quill no longer beats; misses live drift.
- **S2** `./scripts/measure` by hand: live reads and `--exact` counts.

## Task list

All three share `scripts/cost.ts`, `test_cost.ts` and `test_fixtures/cost/`,
so they run in order on one worker branch, one commit each. #78 lays the
measure and the scenario table; the others are blocked by it.

1. **#78** The measure, the offline test, worktree scenarios C5–C8. S1.
2. **#79** Issue scenarios C1–C4, `./scripts/measure` with `--record` and `--exact`. S1, S2.
3. **#80** Commit and PR scenarios C9, C10. S1.

## After the tickets

1. S2 by the lead: `--record` against tenet #428, review the fixtures, rerun
   the budgets; `--exact` to check `BYTES_PER_TOKEN`.
2. A `needs-triage` issue per known loss, and the loss listed in `budget.json`.
3. README "Token cost" section, effort review, PR, merge.
