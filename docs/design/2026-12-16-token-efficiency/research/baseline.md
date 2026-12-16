# Generation baseline — 2026-12-16

Live measurements of quill's two AI operations before this effort, taken from
a local clone with recording shims around `codex` and `claude` (each run once,
so no variance). Tokens are what the provider reported. Gemini was not
measured: its quota was spent (429, resets in ~110 h).

## Samples

| Sample | Source | Prompt quill sent |
| --- | --- | --- |
| COMMIT | `cdde129` staged onto its parent, 7,178 B diff, 4 files | 8,568 B |
| PR-small | `d22c8d3...ba0dc91` (Antigravity provider work), 47.9 KB diff | 50,295 B |
| PR-large | `master~10...master`, 316 KB diff, digest mode (ADR 0002) | 11,890 B |

## Results

| Run | Input (fresh / cached) | Output | Provider call | Message |
| --- | --- | --- | --- | --- |
| Codex COMMIT | 18,669 (4,845 / 13,824) | 51 | 6.0 s | 232 chars |
| Codex PR-small | 30,537 (24,521 / 6,016) | 157 | 6.0 s | 725 chars |
| Codex PR-large | 18,821 (4,997 / 13,824) | 136 | 5.7 s | 687 chars |
| Codex "Reply OK" probe | 16,389 | 5 | 4.4 s | — |
| Claude COMMIT | 7,165 (4,727 / 2,438) | 133 | 2.4 s | 375 chars |
| Claude PR-small | 27,910 (25,472 / 2,438) | 760 | 5.3 s | 2,095 chars |
| Claude PR-large | 7,588 (5,150 / 2,438) | 778 | 4.9 s | 2,301 chars |
| Claude "Reply OK" probe | 3,545 | 4 | 1.8 s | — |

Codex is `gpt-6-luna`, low effort, fast tier; Claude is `claude-haiku-5-5`.
Diff-heavy prompts measured about 1.75 bytes per token.

**Reading.** Fixed provider overhead is 88% of a Codex commit's input and
about half of a Claude commit's. Quill's own payload is large only for a PR
that sends its diff. Claude's PR bodies run three times Codex's length.

## Codex isolation probe (Codex 0.177.4)

All variants add `--skip-git-repo-check` and run from an empty scratch dir.

| Variant | "Reply OK" input | Wall |
| --- | --- | --- |
| Baseline (in repo) | 16,389 | 4.4 s |
| + scratch dir | 15,971 | 4.6 s |
| + temp `CODEX_HOME` (no user config, `AGENTS.md`, MCP, plugins) | 12,747 | 2.8 s |
| + `model_instructions_file` (one line), `project_doc_max_bytes=0`, `include_environment_context=false`, `include_permissions_instructions=false`, `web_search="disabled"`, `--disable` on apps, plugins, browser_use, computer_use, image_generation, goals, hooks, multi_agent, shell_snapshot, view_image, tool_suggest, sleep_tool, in_app_browser | 5,189 | 3.9 s |
| + `--disable shell_tool unified_exec code_mode_host` | 4,558 | 3.5 s |
| Last variant on the COMMIT prompt | 6,838 (was 18,669) | 3.5 s (was 6.0) |

The isolated commit message was valid. The replaced base instructions and the
tool schemas are the largest share (~7.5k); user config is ~3.2k. Most of the
remaining ~3.5 s is model and network time. Isolated runs print an approval
warning on stderr. `--ignore-user-config` exists but was not measured.
