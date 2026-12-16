# Discard ignored keeps unpushed work in nested clones

Status: amends [ADR 0009](0009-commits-are-pre-approved-and-land-is-not.md): what the pre-approved `--discard-ignored` may delete. Amends [ADR 0007](0007-installer-asks-before-allowing-auto-mode-cleanup.md): what the guidance entry and consent prompt disclose.

`--discard-ignored` runs `git clean -ff -X` (PR #111, librainian#504), so it deletes ignored nested Git repositories, which `-f` alone skipped. The pre-approval in ADR 0009 rests on quill's own checks guarding what a removal destroys. A nested repository had no check, so a clone holding unpushed commits went silently, under a consent that named only ignored files and `.env`.

Before discarding, quill now looks at every Git repository inside the ignored paths it is about to delete. A repository with a configured remote blocks the removal when it has uncommitted changes or commits that no remote-tracking ref holds. A repository without a remote is deleted like any other ignored content (Liad, 2026-12-16).

## Considered Options

- **Keep #111 as shipped and only fix the disclosures.** Rejected: agents pass `--discard-ignored` by default, and the consent would then cover losing committed work with nothing to stop it.
- **Block on any nested repository with commits or changes.** Rejected: librainian's acceptance twin runs `git init` on a fixture inside ignored `.trials/`, writes a fake `refs/remotes/origin/main` with no remote, and keeps a failed run's folder as evidence. Every failed twin would block `land` again, which is the bug #111 fixed.
- **Return to `-f` and block on every nested repository.** Rejected for the same reason.

## Consequences

- A configured remote is the line: work in a clone was meant to be pushed, and work in a repository with no remote is scratch. A hand-made `git init` with no remote inside an ignored folder is still deleted, as the flag's contract says of all ignored content.
- The registered linked worktree guard from #111 stays.
- The consent prompt and guidance entry name nested repositories. Their meaning narrows rather than widens against what users agreed to before #111, so install does not ask again.
