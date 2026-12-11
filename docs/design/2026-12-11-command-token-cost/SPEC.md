# Spec: Command token cost — V1

Status: implemented

## Objective

Quill exists partly to save the calling agent tokens: one command in place of
several `git` or `gh` calls, a short outline in place of JSON. Nothing proves
that today, and nothing stops a change from making a command chattier. Liad
asked on 2026-12-11 for tests that show quill's commands cost fewer tokens
than the `git` or `gh` route an agent would otherwise take, and for any
command that doesn't to be made cheaper.

This effort adds a **token cost** measure for each quill command an agent
calls, beside the same measure for its **baseline route**. It has two parts:
an offline test in `./scripts/check` that fails when quill costs more than it
did, and a live report that prints the comparison against a real repository.
Commands that lose to their baseline become the next tickets.

**Users.** Liad and the lead agent, who read the report and the test output.
No quill user sees any change to a command.

### Assumptions (correct any before approval)

1. **Tokens are estimated as UTF-8 bytes ÷ 2.2**, a named default in one place
   (`BYTES_PER_TOKEN = 2.2`), the ratio `--exact` observed on Haiku for
   these outputs on 2026-12-11 (Liad chose it over the first guess of 4). Both sides of a comparison use the same estimate,
   so the ratio holds even where the absolute count is off. Anthropic ships no
   local tokenizer for current models, and its counting endpoint needs an API
   key, which this effort doesn't use (Liad, 2026-12-11). For exact counts,
   `./scripts/measure --exact` counts through Claude Code on Liad's
   subscription: it sends each text with `claude -p --output-format json` and
   takes the total input tokens (`input_tokens` + `cache_creation_input_tokens`
   + `cache_read_input_tokens`) minus the same total for an empty text. The
   empty total is the lowest of three calls, and a text whose delta comes out
   negative is counted again, up to two more times, before the run fails:
   live runs on 2026-12-11 showed occasional negative deltas from the same
   inputs. The
   model is `--model`, `haiku` by default. `--exact` also prints the observed
   bytes per token, so `BYTES_PER_TOKEN` can be checked against it.
2. **Each call costs a fixed amount on top of its text**, the agent's turn
   for the tool call. This is a named default, `PER_CALL_TOKENS = 50`, labelled
   as an estimate in the report. The report shows the call count beside the
   total, so a reader can weigh it differently.
3. **The baseline is the cheapest route an agent would plausibly take**, not
   the worst: `gh issue view --json` with only the needed fields, not REST
   objects. A comparison quill wins only against a strawman proves nothing.
4. **Agent tokens only.** `quill -c` and `quill pr` spend tokens on quill's own
   AI provider in place of the agent writing a message. Those provider tokens
   are reported as a separate column, not added to the agent's total.

## Measure

**Token cost** of one scenario, for either route:

```
cost = Σ over calls ( tokens(command text) + tokens(stdout + stderr) + PER_CALL_TOKENS )
     + tokens(text the agent must write that the route needs, e.g. a commit message)
     + tokens(text the agent must read to write it, e.g. the staged diff)
```

The last two rows apply only to the baseline of `quill -c` and `quill pr`,
where the agent would read the diff and write the message itself.

## Scenarios

Each scenario is one job an agent does, with its quill route and its baseline
route. Scenario ids are stable.

| Id | Job | Quill route | Baseline route |
| --- | --- | --- | --- |
| C1 | Read a two-level issue tree with open blockers | `quill issue tree <n>` | `gh issue view <n> --json number,title,state,subIssues,blockedBy` for the root and each open sub-issue |
| C2 | List the ready issues in that tree | `quill issue tree <n> --ready` | C1's calls, plus the linked branches and closing pull requests of each candidate |
| C3 | Close an item and its finished parents | `quill issue close <n> --cascade` | `gh issue close`, then per level `gh issue view <parent> --json subIssues` and `gh issue close <parent>` |
| C4 | Move a sub-issue after a sibling | `quill issue move <n> --after <m>` | `gh issue view --json id` for both and the parent, then one `gh api graphql` reorder |
| C5 | Create a task worktree with its base recorded | `quill worktree create ...` | `git worktree add -b`, two `git config` calls |
| C6 | See every worktree's branch and state | `quill worktree list` | `git worktree list`, then `git -C <path> status -sb` per worktree |
| C7 | Retire merged worktrees after a pull | `quill worktree sweep --pull ...` | `git pull --ff-only`, then per merged branch a merge check, `git worktree remove`, `git branch -d`, `git push --delete` |
| C8 | Land a worker branch with a verify step | `quill worktree land ...` | `git merge --no-ff`, the verify command, `git worktree remove`, `git branch -d` |
| C9 | Commit staged changes with a written message | `quill -c` | `git diff --staged` (read), the message (written), `git commit -m` |
| C10 | Open a pull request with a written body | `quill pr --base <b> --no-preview` | `git log` and `git diff` against the base (read), the body (written), `gh pr create` |

## Interface

### M1 Offline cost test

`test_cost.ts`, run by `./scripts/check` beside the other suites.

- **M1.1 Real git.** C5 to C8 run both routes for real in a temporary
  repository with a local bare remote, as `test_worktree.ts` does. No network.
- **M1.2 Recorded gh.** C1 to C4 and C10's `gh` calls run against a fake `gh`
  that replays recorded responses. The recordings are real `gh` output,
  captured once by M2's `--record` and stored under `test_fixtures/cost/`.
- **M1.3 Fake provider.** C9 and C10 run quill with the fake AI provider the
  existing tests use. The baseline's message and body are fixed texts of a
  realistic length, stored with the fixtures.
- **M1.4 The budget.** `test_fixtures/cost/budget.json` holds, per scenario,
  quill's cost when the budget was last set and the baseline's cost. The test
  fails when quill's cost rises above its budget, printing
  `C<n> costs <q> tokens, budget <b>`. It also fails when quill's cost
  is at or above its baseline, unless the scenario is listed in the
  budget as a **known loss** with the issue tracking it, printing
  `C<n> costs <q> tokens, baseline <g>: not cheaper`.
- **M1.5 Ratchet.** When quill's cost falls, the test passes and prints
  `C<n> now <q> tokens, budget <b>: lower the budget`. Only Liad raises
  a budget, as with `CONSTRAINTS.md`.

### M2 Live report

```
./scripts/measure [--repo <path>] [--issue <n>] [--record] [--exact [--model <m>]]
```

- **M2.1** Runs the read-only scenarios (C1, C2, C6) against a real
  repository: the current one by default, `--repo` for another, with
  `--issue` naming the tree's root. It never writes to GitHub. C3 to C5 and
  C7 to C10 run as in M1, in a temporary repository.
- **M2.2** Prints one row per scenario:

  ```
  id   job                         quill calls/tokens   baseline calls/tokens   ratio   provider tokens
  C1   read an issue tree          1 / 120              5 / 4,310               0.03    -
  C9   commit staged changes       1 / 85               2 / 1,940               0.04    2,600
  ```

  Then one line naming the estimates in force: the bytes-per-token rule or
  `--exact` with its model and the observed bytes per token, and
  `PER_CALL_TOKENS`.
- **M2.3 `--record`** saves the live `gh` responses for the read-only
  scenarios C1 and C2 under `test_fixtures/cost/`, as M1.2 reads them, and
  prints each file written. C3, C4 and C10 change GitHub, so their fixtures
  stay synthetic, in the shape of the real responses. Quillmit is public, so
  `--record` refuses a private repository with
  `Record blocked: <owner>/<repo> is private; fixtures would publish its issues.`
  and exits 1. It scrubs nothing; the lead reviews the files before
  committing, and gitleaks runs over them.

## Tech Stack

Bun TypeScript, as the other `.ts` suites and helpers. No new dependency. `--exact` runs the `claude` CLI, only from `./scripts/measure`.

## Commands

As [CONSTRAINTS.md](../../../CONSTRAINTS.md), plus `./scripts/measure`.

## Project Structure

| Path | Change |
| --- | --- |
| `scripts/cost.ts` | New: the measure, the scenarios as data, and both routes of each |
| `scripts/measure` | New: zsh entry for M2 |
| `test_cost.ts` | New: M1 |
| `scripts/check_offline.ts` | Runs `test_cost.ts` |
| `test_fixtures/cost/` | New: recorded responses, baseline texts, `budget.json` |
| `README.md` | Lead's: a "Token cost" section for contributors |
| `GLOSSARY.md` | Done with this spec: *Token cost*, *Baseline route*, *Known loss* |

## Code Style

The repository's own. Scenarios are data: one table of ids, jobs and both
routes, read by both M1 and M2, so a new scenario is a row, not new code.

## Testing Strategy

- **S1 `test_cost.ts`** (M1). Catches a quill command growing its output or
  call count, and a baseline that quill no longer beats. Misses changes in
  real `gh` output since recording; M2 covers that.
- **S2 `./scripts/measure`** (M2), run by hand. Catches drift between the
  recordings and live GitHub, and gives exact counts with `--exact`. Misses
  nothing M1 checks, but runs only when someone runs it.
- The measure itself gets direct cases in `test_cost.ts`: a known string's
  token estimate, and a two-call route's total including `PER_CALL_TOKENS`.

## Boundaries

- **Always:** both routes of a scenario use the same estimate; the report
  labels every estimate as one.
- **Ask first:** raising a budget; adding a known loss; any live write.
- **Never:** change a command's output to pass the test without that output
  change being its own reviewed ticket; measure against a baseline weaker than
  assumption 3.

## Success Criteria

1. `./scripts/check` runs `test_cost.ts` and passes, with every scenario
   either cheaper than its baseline or listed as a known loss with an issue.
2. `./scripts/measure --issue 428` in tenet prints all ten rows.
3. Every known loss has a `needs-triage` issue saying what costs the tokens.
   Those issues are the "make it cheaper" work, each its own ticket or effort.
4. gitleaks passes over the recorded fixtures.

## Out of Scope (Deferred)

- Pricing in dollars per model: the report gives tokens; price follows from
  them.
- Measuring the agent's reasoning tokens: they depend on the model, not the
  command.
- Optimising any command: this effort finds the losses; fixing them follows.
- `gh` commands quill doesn't replace (create, edit, labels): no quill route.

## Open Questions

None.
