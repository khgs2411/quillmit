# Provider calls run isolated from the user's agent setup

quill's generation call carries only quill's prompt and a one-line instruction. Codex runs from an empty scratch directory with `--skip-git-repo-check`, `--ignore-user-config`, a one-line `model_instructions_file`, project docs, environment context, permission instructions and web search off, and its optional features and shell tool disabled. Claude replaces its default system prompt with the same line on top of its existing isolation flags, and Gemini already ran isolated. The live baseline on 2026-12-16 showed Codex's own system prompt, tool schemas and the user's config at about 16.4k of a commit call's 18.7k input tokens. Isolated, the same call took 6.8k tokens and 3.5 s in place of 6.0 s, with a message just as good (Liad, 2026-12-16).

## Considered Options

- **A temporary `CODEX_HOME` holding a copy of `auth.json`.** It removes `~/.codex/AGENTS.md` too, but writes a credential to disk on every call. Rejected.
- **Make isolation opt-in.** Rejected: quill's prompts carry everything inline and forbid touching the repo, so no caller needs tools, repo docs or user config.

## Consequences

- The `-c` keys and `--disable` names are bound to Codex's version. `docs/configuration.md` names the minimum version measured (0.177.4), and quill does not probe versions at runtime.
- The provider has no tools, so every prompt must stay self-contained.
