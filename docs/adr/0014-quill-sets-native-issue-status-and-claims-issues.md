# Quill sets an issue's native Status and claims issues

Status: amends [ADR 0012](0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md): its list of issue verbs gains `status` and `start`.

GitHub's native issue **Status** has no gh command: gh 2.107 sets an issue's type, milestone and assignees, but not its Status. Tenet's working agreement moves every issue through Status (Liad, 2026-12-15), so the one gap goes to quill under ADR 0012's rule that quill wraps only what gh can't do in one call. `quill issue status <n>[,<n>...] <name>` reads the repository's Status options once and sets every issue in one aliased `setIssueStatus` request; `quill issue start <n>` assigns the caller and sets the first option in the `started` category in one request, refusing a closed issue or one assigned to someone else. Quill matches options by name or by GitHub's category key, never by a caller's lifecycle words. An assignee now makes an issue a **Claimed issue**, so `tree --ready` means open, unassigned and unblocked. Quill's `close` sets no Status: the live check on 2026-12-15 showed that GitHub moves it on an API close (Done, or Not planned with that reason) and on reopen (Backlog).

## Consequences

Status options can't be written through the API (`planningStatuses` is read-only), so a repository without native Status makes both verbs refuse. Whether a merged PR's `Closes #n` sets Done is unverified.
