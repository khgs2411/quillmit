# Implementation Plan: Worktree start, branch names and refused lines — V1

Source spec: [SPEC.md](SPEC.md). Tasks are tracked in GitHub Issues under
[#152](https://github.com/khgs2411/quillmit/issues/152).

## Task list

1. [#153](https://github.com/khgs2411/quillmit/issues/153): `quill worktree start`
   finds or creates the caller's worktree.
2. [#154](https://github.com/khgs2411/quillmit/issues/154): `start` adopts a
   worktree quill didn't make. Blocked by #153.
3. [#155](https://github.com/khgs2411/quillmit/issues/155): a repository lists the
   branch names quill accepts. Blocked by #154, whose adoption it checks.
4. [#156](https://github.com/khgs2411/quillmit/issues/156): a repository lists
   lines that `land` and `quill pr` refuse. Blocked by #155, whose setup file
   validation it extends.
5. [#157](https://github.com/khgs2411/quillmit/issues/157): agents are told about
   `start` and may run it unprompted. Blocked by #155, whose `--any-name` the
   guide names.

The first four share `quill`'s parser and the worktree scripts, so one worker
builds all five in this order. All five are flagged for a fresh-context review
before they merge.

## Checkpoints

- **After #154:** the lead adopts one worktree made by Claude Code and one made
  by Codex, by hand, since the tests can't show how a host really makes one.
- **After #157:** the effort review, then one pull request.

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Adoption records a wrong start and `sweep` deletes the worktree | High | #154 tests the base both behind and ahead of its remote |
| Repositories that list nothing change behaviour | High | The existing create, land and PR tests pass unchanged |
| A repository adds a list before its users upgrade, and 1.6.0 refuses the file | Medium | Tenet adds one only after this version is released and installed |
| The offline check slows further past 30 seconds ([#148](https://github.com/khgs2411/quillmit/issues/148)) | Low | The worker reports its time |

The release is not part of this plan.
