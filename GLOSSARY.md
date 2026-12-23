# Quillmit

Quillmit writes commit messages and pull requests with a local AI CLI, and runs
the repeating git and GitHub operations around them, so people and AI agents
hand that work to one tool instead of doing it themselves.

## Language

### Agent instructions

**Agent Guide**:
Quillmit's short usage guide for AI agents, which each Global Instructions File imports or tells its agent to read.
_Avoid_: agent instructions, Quillmit block

**Global Instructions File**:
An AI agent's user-wide instructions file, such as Claude Code's `CLAUDE.md` or Codex's `AGENTS.md`.
_Avoid_: global prompt, agent config

**Auto mode cleanup allowance**:
The Quillmit-owned settings in Claude Code that let auto mode run Quillmit's commits, worktree commands and issue tree reads without a block: permission rules for them, and a guidance entry for removals that also delete the branch, its remote branch and ignored files. Installing it needs the user's consent. A permission rule for Land takes its own consent and is not part of it.
_Avoid_: cleanup permission, auto mode rule

### Worktree branches

**Branch kind**:
The category a branch's name starts with (feature, issue, change-request, release), saying what sort of work it holds. The `issue` kind names work on a reported problem; it is unrelated to a GitHub issue in an **Issue tree**.
_Avoid_: type, category

**Topic**:
The short kebab-case slug that names the work within a branch kind or prefix.
_Avoid_: name, slug

**Base**:
The branch a worktree branch was cut from and merges back into.
_Avoid_: parent, target, drive-base

**Adopt**:
To record the **Base** and starting commit of a worktree quill didn't create, so quill can **Land**, **Sweep** or remove its branch like one it did.
_Avoid_: claim, import, register

**Merged**:
Said of a branch quill can prove its work has reached its base. A branch with **no commits**, whose tip is still where it was cut, is never merged.
_Avoid_: done, integrated

**Retire**:
To remove a merged branch's worktree and delete the branch.
_Avoid_: clean up, delete

**Land**:
To merge a reviewed branch into its base on this machine, then retire the branch unless asked to keep it.
_Avoid_: integrate, finish

**Sweep**:
To retire every branch that is already merged, after first fast-forwarding the main worktree when asked to pull.
_Avoid_: prune, clean up

### Issue trees

**Issue tree**:
A GitHub issue, its sub-issues and theirs, with the blocked-by links between them, read from one root issue.
_Avoid_: hierarchy, epic

**Ready issue**:
An open issue in an **Issue tree** with nothing beneath it as read, whose own blockers and every ancestor's blockers are closed, and that is neither a **Claimed issue** nor in a `started` **Status**.
_Avoid_: free, unblocked, available

**Status**:
GitHub's native Status of an issue: one of the options the repository holds, each in a category (`backlog`, `planned`, `started`, `completed`, `not_planned`, `duplicate`). Quill sets it by option name, or by category for `start`.
_Avoid_: column, stage (an issue's open or closed state is not its Status)

**Claimed issue**:
An open issue with an assignee, with a branch linked to it, or with an open pull request that will close it: someone has started it. A parent that `start` moved to a `started` **Status** is in progress through its sub-issues and is not claimed. `tree --ready` names it apart from claimed issues.
_Avoid_: in progress, taken, assigned

**Finished parent**:
An open issue in an **Issue tree** that has sub-issues, all of them closed. It is what a **Cascade** would close.
_Avoid_: stale parent, done epic

**Cascade**:
Closing a parent issue because its last open sub-issue just closed, repeated up the **Issue tree** until a parent still has an open sub-issue.
_Avoid_: auto-close, roll-up

### Repository rules

**Setup file**:
The file a repository carries to say which commands quill runs at each **Hook**, which branch names it accepts and which are its **Refused lines**. It belongs to the repository, apart from anyone's personal settings.
_Avoid_: repo config, project config

**Hook**:
A named moment in one of quill's own commands at which it runs the commands a repository's **Setup file** lists. Plain `git` and `gh` never reach it, and it is not one of Git's own hooks.
_Avoid_: check, trigger, git hook

**Approve**:
To allow a **Hook** command's exact text to run in one clone of a repository. It says nothing about what a script that command calls contains.
_Avoid_: trust, allow, whitelist

**Refused line**:
A line a repository won't have in a commit message or pull request, given as a pattern in its **Setup file**. Quill blocks the work that carries one and never removes it.
_Avoid_: banned trailer, forbidden text

### Token cost

**Token cost**:
The tokens one job puts through the calling agent's context when done one way: the commands it types, the output it reads, a fixed amount per call, and any text it must read or write for the job.
_Avoid_: price, overhead, verbosity

**Baseline route**:
The cheapest plain `git` or `gh` calls an agent would plausibly make for the same job a quill command does, against which that command's **Token cost** is compared.
_Avoid_: naive route, manual way

**Known loss**:
A job whose quill command doesn't cost fewer tokens than its **Baseline route**, recorded with the issue that tracks making it cheaper.
_Avoid_: exception, waiver
