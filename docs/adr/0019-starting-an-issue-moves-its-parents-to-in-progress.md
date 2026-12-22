# Starting an issue moves its parents to In progress, and Status writes go in chunks

Status: amends [ADR 0014](0014-quill-sets-native-issue-status-and-claims-issues.md): `start` now writes to an issue's parents, and `status` no longer sends one request for any count.

`quill issue start` moved only the claimed issue, so a parent stayed in Backlog or Todo while its sub-issues were being built. On 2026-12-22 Liad settled that claiming an issue puts it in progress and its parents too, and that quill does it, so no caller has to remember. `start` walks the parent chain to the top and sets each open parent to the same `started` option. A parent already in the `started` category keeps its Status. Only the claimed issue gets an assignee, because a parent is in progress through its sub-issues, not held by one person. The walk stops at a closed parent, or at one in another repository, whose Status options are its own.

The same day, `quill issue status` with about 40 issues exceeded GitHub's resource limit: GitHub moved most of them, and quill reported the whole call as failed. Writes now go in chunks of at most 20, each printed once it succeeds, so a failure names only the chunk it stopped on.

## Considered Options

- **Callers move the parents themselves.** Rejected: every skill and agent would repeat the rule, and one that forgets leaves the tree wrong.
- **Assigning the parents too.** Rejected: an assignee makes a parent a Claimed issue, and `start` would then refuse it to anyone else.

## Consequences

Nothing moves a parent back when a started issue is dropped or returned.
