# Implementation Plan: Repository hooks — V1

Source spec: [SPEC.md](SPEC.md). Tasks are tracked in GitHub Issues under
[#145](https://github.com/khgs2411/quillmit/issues/145).

## Task list

1. [#146](https://github.com/khgs2411/quillmit/issues/146): `quill init` creates
   the setup file and binds commands to hooks.
2. [#147](https://github.com/khgs2411/quillmit/issues/147): `quill pr` runs the
   approved `pre-pr` commands first. Blocked by #146.

They share the setup file's parser, so one worker builds them in this order.
Both are flagged for a fresh-context review before they merge.

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| An unapproved command runs | High | Approval is checked before anything runs, with a test for each way around it |
| Repositories without `quill.json` change behaviour | High | The existing PR tests pass unchanged |
| The offline check slows past 30 seconds | Low | The worker reports its time |

The release is not part of this plan. It waits for Liad.
