# Repository hooks are data and run only once approved

A repository can name commands for quill to run at a **Hook**, in a **Setup file** that arrives with every clone. Quill parses that file as JSON and never sources it, unlike the personal `quill.config`, which is shell its owner wrote. A command runs only after someone approves its exact text in that clone. Approvals are values of `quill.approved-pre-pr` in the clone's local git config, which cloning never copies and every linked worktree shares. Settled on 2026-12-23 with the Tenet session, to which Liad delegated the decision. Spec: [2026-12-23-repository-hooks](../design/2026-12-23-repository-hooks/SPEC.md).

## Considered Options

- **Source the file, as `quill.config` is.** Rejected: opening a pull request from someone else's repository would run whatever its file held.
- **Run the commands without approval, as `npm test` runs a package's script.** Rejected: nobody opening a pull request expects it to run repository code.
- **Ask at a terminal prompt.** Rejected: agents have no terminal, and one path is easier to reason about than two.
- **Keep only the latest approval.** Rejected: worktrees on branches with different commands would keep blocking each other.

## Consequences

- Approval covers the command's text. A change inside `./scripts/check` needs no new approval, and an agent that can run `quill approve` can approve. It is not a sandbox.
- An approved text stays approved in that clone until its git config value is removed.
- An older quill refuses a setup file that names a hook it doesn't know, rather than skipping it.
