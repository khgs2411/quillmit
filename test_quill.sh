#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/quill-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT
export HOME="$TMP_ROOT/home" CODEX_HOME="$TMP_ROOT/codex"
export XDG_DATA_HOME="$TMP_ROOT/data" XDG_CONFIG_HOME="$TMP_ROOT/config" XDG_CACHE_HOME="$TMP_ROOT/cache"
mkdir -p "$HOME" "$CODEX_HOME"

fail() {
  print -u2 -- "FAIL: $1"
  exit 1
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  [[ "$haystack" == *"$needle"* ]] || fail "expected output to contain: $needle"
}

assert_not_contains() {
  local haystack="$1"
  local needle="$2"
  [[ "$haystack" != *"$needle"* ]] || fail "expected output not to contain: $needle"
}

assert_equals() {
  local actual="$1"
  local expected="$2"
  [[ "$actual" == "$expected" ]] || fail "expected '$expected' but got '$actual'"
}

write_fake_cli() {
  local cli_path="$1"
  local name="$2"
  local message="$3"
  cat > "$cli_path" <<SCRIPT
#!/bin/zsh
set -euo pipefail
out=""
stdin_capture="\${${name:u}_STDIN_CAPTURE:-\${QUILL_STDIN_CAPTURE:-}}"
prompt_capture_dir="\${QUILL_PROMPT_CAPTURE_DIR:-}"
args_capture="\${${name:u}_ARGS_CAPTURE:-}"
if [[ -n "\$args_capture" ]]; then
  print -r -- "\$*" > "\$args_capture"
fi
if [[ -n "\${${name:u}_CALLS:-}" ]]; then
  print -r -- call >> "\${${name:u}_CALLS}"
fi
if [[ "\${${name:u}_BEHAVIOR:-}" == limit ]]; then
  print -u2 -- "ERROR: You've hit your usage limit for fake model"
  exit 1
fi
if [[ -n "\${${name:u}_LIMIT_MESSAGE:-}" ]]; then
  if [[ "$name" == claude ]]; then
    print -r -- "\${${name:u}_LIMIT_MESSAGE}"
  else
    print -u2 -r -- "\${${name:u}_LIMIT_MESSAGE}"
  fi
  exit 1
fi
if [[ -n "\${QUILL_ARGS_JSON_CAPTURE:-}" ]]; then
  python3 -c 'import json, sys; print(json.dumps(sys.argv[1:]))' "\$@" > "\$QUILL_ARGS_JSON_CAPTURE"
fi
while [[ \$# -gt 0 ]]; do
  case "\$1" in
    -o|--output-last-message)
      out="\$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
if [[ -n "\$prompt_capture_dir" ]]; then
  mkdir -p "\$prompt_capture_dir"
  cat > "\$(mktemp "\$prompt_capture_dir/prompt.XXXXXX")"
elif [[ -n "\$stdin_capture" ]]; then
  cat > "\$stdin_capture"
else
  cat >/dev/null
fi
print -- "${name} fake noisy transcript"
print -u2 -- "${name} fake stderr warning"
if [[ -n "\$out" ]]; then
  cat > "\$out" <<'MSG'
$message
MSG
else
  cat <<'MSG'
$message
MSG
fi
SCRIPT
  chmod +x "$cli_path"
}

make_fake_bin() {
  local bin="$TMP_ROOT/bin"
  mkdir -p "$bin"
  write_fake_cli "$bin/codex" "codex" "Add terminal commit message helper

Reads the current Git state and drafts a focused commit message.
Keeps the actual commit behind an explicit terminal action."
  write_fake_cli "$bin/claude" "claude" "Feature: Add Claude-backed commit message generation

Routes the same Git context through Claude Code in headless mode.
Keeps provider output quiet while preserving the preview and commit flow."
  cat > "$bin/agy" <<'SCRIPT'
#!/bin/zsh
set -euo pipefail
python3 -c '
import json, os, sys
args = sys.argv[1:]
if args == ["usage", "--json"]:
    if os.getenv("AGY_EVENTS"):
        with open(os.environ["AGY_EVENTS"], "a") as f: f.write("usage\n")
    if os.getenv("AGY_USAGE_SLEEP"):
        import time
        time.sleep(int(os.environ["AGY_USAGE_SLEEP"]))
        with open(os.environ["AGY_EVENTS"], "a") as f: f.write("woke\n")
    print(json.dumps({"command": {"data": {"groups": [
        {"name": "Other", "buckets": [{"remaining_fraction": 0}]},
        {"name": "Gemini Models", "buckets": [{"remaining_fraction": float(os.getenv("AGY_REMAINING", "1")), "reset_time": os.getenv("AGY_RESET")}]}
    ]}}}))
    sys.exit(0)
if os.getenv("AGY_EVENTS"):
    with open(os.environ["AGY_EVENTS"], "a") as f: f.write("generate\n")
assert "--agent=commit-writer" in args
if os.getenv("AGY_REPO"): assert os.getcwd() != os.path.realpath(os.environ["AGY_REPO"])
assert os.path.isfile(".agents/agents/commit-writer.md")
if os.getenv("AGY_CWD_CAPTURE"):
    with open(os.environ["AGY_CWD_CAPTURE"], "w") as f: f.write(os.getcwd())
if os.getenv("QUILL_ARGS_JSON_CAPTURE"):
    with open(os.environ["QUILL_ARGS_JSON_CAPTURE"], "w") as f: json.dump(args, f)
if os.getenv("AGY_CALLS"):
    with open(os.environ["AGY_CALLS"], "a") as f: f.write(args[args.index("--model") + 1] + "\n")
data = sys.stdin.read()
if os.getenv("AGY_STDIN_CAPTURE"):
    with open(os.environ["AGY_STDIN_CAPTURE"], "w") as f: f.write(data)
mode = os.getenv("AGY_BEHAVIOR", "success")
if mode == "missing":
    print(json.dumps({"event": "message", "response": "not the result"}))
elif mode == "empty":
    print(json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": ""}}))
elif mode in ("error", "limit") or (mode == "quota" and args[args.index("--model") + 1] == "primary"):
    error = "quota exhausted" if mode in ("quota", "limit") else "ordinary failure"
    print(json.dumps({"event": "result", "result": {"status": "ERROR", "response": "must not be used", "error": error}}))
else:
    print(json.dumps({"event": "message", "response": "ignored transcript"}))
    print(json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "Add Gemini-backed commit message generation\n\nKeeps model selection configurable per provider."}}))
' "$@"
SCRIPT
  chmod +x "$bin/agy"
  cat > "$bin/pbcopy" <<'SCRIPT'
#!/bin/zsh
set -euo pipefail
cat > "${PBCOPY_CAPTURE:?PBCOPY_CAPTURE is required}"
SCRIPT
  chmod +x "$bin/pbcopy"
  cat > "$bin/wl-copy" <<'SCRIPT'
#!/bin/zsh
set -euo pipefail
cat > "${WLCOPY_CAPTURE:?WLCOPY_CAPTURE is required}"
SCRIPT
  chmod +x "$bin/wl-copy"
  cat > "$bin/gh" <<'SCRIPT'
#!/bin/zsh
set -euo pipefail

if [[ -n "${GH_CALLS_CAPTURE:-}" ]]; then
  print -r -- "$*" >> "$GH_CALLS_CAPTURE"
fi
if [[ "${1:-}" == "repo" && "${2:-}" == "view" ]]; then
  print -- "${GH_REPO_NAME:-test/repo}"
  exit 0
fi

if [[ "${1:-}" != "pr" || "${2:-}" != "create" ]]; then
  print -u2 -- "Unsupported fake gh command: $*"
  exit 1
fi

if [[ -n "${GH_ARGS_CAPTURE:-}" ]]; then
  print -r -- "$*" > "$GH_ARGS_CAPTURE"
fi

body_file=""
shift 2
while [[ $# -gt 0 ]]; do
  case "$1" in
    --body-file)
      body_file="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

if [[ -n "${GH_BODY_CAPTURE:-}" ]]; then
  cp "$body_file" "$GH_BODY_CAPTURE"
fi
if [[ "${GH_SIMULATE_PUSH:-0}" -eq 1 ]]; then
  git -C "${GH_REPO_PATH:?GH_REPO_PATH is required}" push --set-upstream origin HEAD >/dev/null
fi
print -- "https://github.com/test/repo/pull/1"
SCRIPT
  chmod +x "$bin/gh"
  print -r -- "$bin:$PATH"
}

make_dirty_repo() {
  local repo="$1"
  git init -q "$repo"
  print -r -- "hello" > "$repo/file.txt"
}

write_large_file() {
  local path="$1"
  local prefix="$2"
  local lines="$3"
  local index
  {
    for ((index = 1; index <= lines; index++)); do
      print -r -- "$prefix line $index with enough repeated content to exercise prompt batching"
    done
  } > "$path"
}

make_dirty_repo_with_remote() {
  local repo="$1"
  local remote="$2"
  git init --bare -q -b main "$remote"
  git init -q -b main "$repo"
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"
  git -C "$repo" remote add origin "$remote"
  git -C "$repo" config branch.main.remote origin
  git -C "$repo" config branch.main.merge refs/heads/main
  print -r -- "hello" > "$repo/file.txt"
}

make_pr_repo() {
  local repo="$1"
  local remote="$2"
  git init --bare -q -b main "$remote"
  git init -q -b main "$repo"
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"
  git -C "$repo" remote add origin "$remote"
  print -r -- "base" > "$repo/file.txt"
  git -C "$repo" add file.txt
  git -C "$repo" commit -m "Initial" >/dev/null
  git -C "$repo" push -u origin main >/dev/null
  git -C "$repo" switch -q -c develop
  print -r -- "develop" > "$repo/develop.txt"
  git -C "$repo" add develop.txt
  git -C "$repo" commit -m "Add develop work" >/dev/null
  git -C "$repo" push -u origin develop >/dev/null
  git -C "$repo" switch -q -c feature main
  print -r -- "feature" > "$repo/feature.txt"
  git -C "$repo" add feature.txt
  git -C "$repo" commit -m "Add feature work" >/dev/null
}

commit_editmsg_path() {
  local repo="$1"
  git -C "$repo" rev-parse --path-format=absolute --git-path COMMIT_EDITMSG
}

test_init_creates_setup_at_worktree_root() {
  local repo="$TMP_ROOT/init" output
  git init -q "$repo"
  mkdir "$repo/subdir"
  output=$("$ROOT/quill" init "$repo/subdir" </dev/null)
  assert_equals "$output" "$(git -C "$repo" rev-parse --show-toplevel)/quill.json"
  assert_equals "$(<"$repo/quill.json")" $'{\n  "hooks": {\n    "pre-pr": []\n  }\n}'
}

test_init_preserves_commands_and_is_idempotent() {
  local repo="$TMP_ROOT/init"
  git init -q "$repo"
  print -r -- '{"hooks":{"pre-pr":["first","second"]}}' > "$repo/quill.json"
  cp "$repo/quill.json" "$TMP_ROOT/original"
  "$ROOT/quill" init --hook pre-pr first "$repo" </dev/null
  cmp "$repo/quill.json" "$TMP_ROOT/original" || fail "idempotent init rewrote the setup file"
  "$ROOT/quill" init --hook pre-pr third "$repo" </dev/null
  assert_equals "$(bun -e 'console.log(JSON.parse(await Bun.file(process.argv[1]).text()).hooks["pre-pr"].join(","))' "$repo/quill.json")" "first,second,third"
  cp "$repo/quill.json" "$TMP_ROOT/original"
  "$ROOT/quill" init --hook pre-pr third "$repo" </dev/null
  cmp "$repo/quill.json" "$TMP_ROOT/original"
}

test_init_adds_repeated_hooks_in_order() {
  local repo="$TMP_ROOT/init"
  git init -q "$repo"
  "$ROOT/quill" init --hook pre-pr "echo one" --hook pre-pr "echo two" "$repo" </dev/null
  assert_equals "$(bun -e 'console.log(JSON.parse(await Bun.file(process.argv[1]).text()).hooks["pre-pr"].join(","))' "$repo/quill.json")" "echo one,echo two"
}

test_init_refuses_unknown_hook_without_creating_setup() {
  local repo="$TMP_ROOT/init" output code=0
  git init -q "$repo"
  output=$("$ROOT/quill" init --hook pre-push x "$repo" </dev/null 2>&1) || code=$?
  assert_equals "$code" 1
  assert_contains "$output" "Unknown hook"
  [[ ! -e "$repo/quill.json" ]] || fail "unknown hook created setup"
}

test_init_refuses_invalid_setup_without_writing() {
  local repo="$TMP_ROOT/init" data problem output code
  git init -q "$repo"
  local -a invalid=(
    '{' "Invalid JSON"
    '[]' "object"
    '{"typo":{}}' "Unknown key"
    '{"typo\u009b":{}}' "control or invisible"
    '{"hooks":[]}' "object"
    '{"hooks":{},"hooks":{"pre-pr":["b"]}}' 'Repeated key in quill.json: "hooks"'
    '{"hooks":{},"h\u006foks":{"pre-pr":["b"]}}' 'Repeated key in quill.json: "hooks"'
    '{"hooks":{"pre-pr":["a"],"pre-pr":["b"]}}' 'Repeated key in quill.json: "pre-pr"'
    '{"hooks":{"pre-pr":["a"],"pre-\u0070r":["b"]}}' 'Repeated key in quill.json: "pre-pr"'
    '{"hooks":{"pre-push":[]}}' "Unknown hook"
    '{"hooks":{"pre-pr":"echo"}}' "list"
    '{"hooks":{"pre-pr":[2]}}' "non-empty string"
    '{"hooks":{"pre-pr":[""]}}' "non-empty string"
    '{"hooks":{"pre-pr":["   "]}}' "non-empty string"
    '{"hooks":{"pre-pr":["line\nnext"]}}' "control or invisible"
    '{"hooks":{"pre-pr":["echo\u001b"]}}' "control or invisible"
    '{"hooks":{"pre-pr":["echo\u202e"]}}' "control or invisible"
    '{"hooks":{"pre-pr":["echo\u200b"]}}' "control or invisible"
    '{"branch-names":["["]}' 'Invalid expression in branch-names'
    '{"refused-lines":["["]}' 'Invalid expression in refused-lines'
    '{"branch-names":true}' 'branch-names must be a list'
    '{"refused-lines":[""]}' 'refused-lines requires a non-empty string'
    '{"refused-lines":["\u202e"]}' 'refused-lines pattern contains control or invisible'
  )
  for data problem in "${invalid[@]}"; do
    print -r -- "$data" > "$repo/quill.json"
    cp "$repo/quill.json" "$TMP_ROOT/original"
    code=0
    output=$("$ROOT/quill" init --hook pre-pr valid "$repo" </dev/null 2>&1) || code=$?
    assert_equals "$code" 1
    assert_contains "$output" "$problem"
    cmp "$repo/quill.json" "$TMP_ROOT/original" || fail "invalid setup was rewritten"
  done
}

test_init_reads_shell_syntax_as_data() {
  local repo="$TMP_ROOT/init"
  git init -q "$repo"
  local command="touch $TMP_ROOT/executed; echo '{\"pre-pr\":[\"a\"],\"pre-pr\":[\"b\"]}'"
  "$ROOT/quill" init --hook pre-pr "$command" "$repo" </dev/null
  "$ROOT/quill" init "$repo" </dev/null
  [[ ! -e "$TMP_ROOT/executed" ]] || fail "setup command ran during init"
}

test_clean_repo_reports_no_changes() {
  local repo="$TMP_ROOT/clean"
  git init -q "$repo"

  local output
  output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" "$repo" </dev/null)"

  assert_contains "$output" "No changes to commit"
}

test_codex_is_default_and_receives_git_context() {
  local repo="$TMP_ROOT/codex"
  make_dirty_repo "$repo"
  local prompt_capture="$TMP_ROOT/codex-prompt.txt"
  local args_capture="$TMP_ROOT/codex-args.txt"

  local output
  output="$(QUILL_STDIN_CAPTURE="$prompt_capture" CODEX_ARGS_CAPTURE="$args_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --quit "$repo" 2>&1)"

  assert_contains "$output" "Generating commit message with Codex"
  assert_contains "$output" "Add terminal commit message helper"
  assert_not_contains "$output" "codex fake noisy transcript"
  assert_not_contains "$output" "codex fake stderr warning"
  assert_contains "$(<"$prompt_capture")" "Git status --short:"
  assert_contains "$(<"$prompt_capture")" "?? file.txt"
  assert_contains "$(<"$prompt_capture")" "Do not use conventional commit prefixes"
  assert_contains "$(<"$prompt_capture")" "Bad: feat(pipeline): add telemetry"
  local configured_model="$(source "$ROOT/quill.config"; print -r -- "$CODEX_MODEL")"
  assert_contains "$(<"$args_capture")" "-m $configured_model"
  assert_contains "$(<"$args_capture")" "model_reasoning_effort=low"
  [[ -n "$(git -C "$repo" status --short)" ]] || fail "expected repo to remain dirty"
}

test_interactive_commit_refuses_without_terminal_before_side_effects() {
  local mode repo output_file error_file prompt_capture before_index
  for mode in plain add; do
    repo="$TMP_ROOT/headless-$mode"
    make_dirty_repo "$repo"
    git -C "$repo" add file.txt
    print -r -- "leave unstaged" > "$repo/other.txt"
    before_index="$(git -C "$repo" diff --cached)"
    output_file="$repo-stdout"
    error_file="$repo-stderr"
    prompt_capture="$repo-prompt"
    local -a flags=()
    [[ "$mode" != add ]] || flags=(-a)

    if QUILL_STDIN_CAPTURE="$prompt_capture" PATH="$(make_fake_bin):$PATH" \
      "$ROOT/quill" "${flags[@]}" "$repo" </dev/null >"$output_file" 2>"$error_file"; then
      fail "expected interactive $mode mode to refuse without a terminal"
    fi

    assert_contains "$(<"$error_file")" "terminal"
    assert_contains "$(<"$error_file")" "--prepare"
    assert_contains "$(<"$error_file")" "-c"
    assert_contains "$(<"$error_file")" "--quit"
    assert_equals "$(<"$output_file")" ""
    [[ ! -e "$prompt_capture" ]] || fail "refused $mode mode called provider"
    [[ ! -e "$(commit_editmsg_path "$repo")" ]] || fail "refused $mode mode prepared message"
    assert_equals "$(git -C "$repo" diff --cached)" "$before_index"
  done
}

test_prepare_mode_prepares_and_exits() {
  local repo="$TMP_ROOT/prepare-only"
  make_dirty_repo "$repo"

  local output
  output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --prepare "$repo" </dev/null)"

  assert_contains "$output" "Prepared commit message"
  assert_equals "${output##*$'\n'}" "$(commit_editmsg_path "$repo")"
  assert_not_contains "$output" "[c]ommit, [e]dit, co[p]y, [r]egenerate, [q]uit"
  assert_contains "$(<"$(commit_editmsg_path "$repo")")" "Add terminal commit message helper"
  [[ -n "$(git -C "$repo" status --short)" ]] || fail "expected repo to remain dirty after prepare"
}

test_prepare_uses_linked_worktree_commit_message_path() {
  local repo="$TMP_ROOT/prepare-main" linked="$TMP_ROOT/prepare-linked" output
  make_dirty_repo "$repo"
  git -C "$repo" config user.email test@example.com
  git -C "$repo" config user.name 'Test User'
  git -C "$repo" add file.txt
  git -C "$repo" commit -qm Initial
  git -C "$repo" worktree add -qb linked "$linked"
  print -r -- 'linked change' > "$linked/file.txt"
  local original_message="$(<"$(commit_editmsg_path "$repo")")"

  output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --prepare "$linked" </dev/null)"

  assert_equals "${output##*$'\n'}" "$(commit_editmsg_path "$linked")"
  assert_contains "$(<"$(commit_editmsg_path "$linked")")" 'Add terminal commit message helper'
  assert_equals "$(<"$(commit_editmsg_path "$repo")")" "$original_message"
}

test_help_documents_gemini_and_fallback_provider() {
  local output="$("$ROOT/quill" --help)"
  assert_contains "$output" 'Antigravity CLI (agy)'
  assert_contains "$output" 'FALLBACK_PROVIDER'
  assert_contains "$output" 'gemini-4-hydrogen-low'
}

test_help_documents_non_interactive_workflows() {
  local output="$("$ROOT/quill" --help)"
  assert_contains "$output" 'Non-interactive and agent use:'
  assert_contains "$output" 'terminal'
  assert_contains "$output" 'git commit -F'
  assert_contains "$output" 'quill pr --create-from'
  assert_contains "$output" 'quill worktree --help'
  assert_not_contains "$output" 'quill worktree list'
  assert_contains "$output" 'last stdout line'

  output="$("$ROOT/quill" worktree --help)"
  assert_contains "$output" 'quill worktree list'
  assert_contains "$output" 'quill worktree sweep --dry-run'
  assert_contains "$output" 'sweep [--pull | --dry-run]'
  assert_contains "$output" "  --pull first fast-forwards the main worktree's branch from its upstream;"
  assert_contains "$output" 'configured remote and unpushed or uncommitted work blocks removal.'
  assert_not_contains "$output" 'Commit message examples:'
  assert_not_contains "$output" 'Commit messages:'
  assert_not_contains "$output" 'Sweep blocked:'
}

test_agent_guide_keeps_commit_and_pr_basics_within_budget() {
  local guide="$(<"$ROOT/QUILLMIT.md")" bytes
  bytes=$(wc -c < "$ROOT/QUILLMIT.md")
  (( bytes <= 1200 )) || fail "Agent Guide exceeds the 1,200-byte budget: $bytes bytes"
  assert_contains "$guide" '`quill -c`'
  assert_contains "$guide" '`quill -a -c`'
  assert_contains "$guide" '`cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.'
  assert_contains "$guide" '`quill -c <path>` works. Claude prompts because `Bash(quill -c)` is exact.'
  assert_contains "$guide" '`quill worktree start [--kind K --topic T --from B]`'
  assert_contains "$guide" '`-p`'
  assert_contains "$guide" '`quill -f`'
  assert_contains "$guide" '`git push`'
  assert_contains "$guide" '`quill pr --base <branch> --no-preview`'
  assert_contains "$guide" '`--remote '
  assert_contains "$guide" '`--closes '
  assert_contains "$guide" '`--prompt '
  assert_contains "$guide" '`sweep --pull` fast-forwards main checkout first.'
  assert_contains "$guide" 'Failed pull sweeps nothing.'
  assert_contains "$guide" '`quill issue tree <n>`'

  local worktree_pointer
  worktree_pointer=$(grep -F -- '- **Worktrees:**' "$ROOT/QUILLMIT.md") || fail 'Agent Guide is missing the Worktree pointer'
  assert_not_contains "$worktree_pointer" $'\n'
  assert_contains "$worktree_pointer" '`quill worktree --help`'
  assert_contains "$worktree_pointer" 'https://github.com/khgs2411/quillmit#worktrees'
}

test_quit_prints_without_preparing() {
  local repo="$TMP_ROOT/quit"
  make_dirty_repo "$repo"

  local output
  output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --quit "$repo")"

  assert_contains "$output" "Quit without preparing or committing"
  if [[ -f "$(commit_editmsg_path "$repo")" ]]; then
    assert_not_contains "$(<"$(commit_editmsg_path "$repo")")" "Add terminal commit message helper"
  fi
}

test_staged_changes_use_staged_context_only() {
  local repo="$TMP_ROOT/staged"
  git init -q "$repo"
  print -r -- "base" > "$repo/file.txt"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"
  git -C "$repo" commit -m "Initial" >/dev/null
  print -r -- "staged" > "$repo/file.txt"
  git -C "$repo" add file.txt
  print -r -- "unstaged" > "$repo/other.txt"
  local prompt_capture="$TMP_ROOT/staged-prompt.txt"

  QUILL_STDIN_CAPTURE="$prompt_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --quit "$repo" >/dev/null

  assert_contains "$(<"$prompt_capture")" "Context mode: staged changes only"
  assert_contains "$(<"$prompt_capture")" "Staged diff:"
  assert_not_contains "$(<"$prompt_capture")" "Unstaged diff:"
  assert_not_contains "$(<"$prompt_capture")" "Untracked files:"
  assert_not_contains "$(<"$prompt_capture")" "other.txt"
}

test_claude_provider_uses_configured_model() {
  local repo="$TMP_ROOT/claude"
  make_dirty_repo "$repo"
  local args_capture="$TMP_ROOT/claude-args.txt"
  local json_capture="$TMP_ROOT/claude-args.json"

  local output
  output="$(QUILL_ARGS_JSON_CAPTURE="$json_capture" CLAUDE_ARGS_CAPTURE="$args_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --claude --quit "$repo")"

  assert_contains "$output" "Generating commit message with Claude"
  assert_contains "$output" "Feature: Add Claude-backed commit message generation"
  assert_contains "$(<"$args_capture")" "--model claude-haiku-5-5"
  assert_not_contains "$(<"$args_capture")" "--bare"
  python3 - "$json_capture" <<'PY'
import json, sys
args = json.load(open(sys.argv[1]))
for flag in ("--safe-mode", "--no-session-persistence", "--strict-mcp-config"):
    assert flag in args, args
assert args[args.index("--tools") + 1] == "", args
assert args[args.index("--setting-sources") + 1] == "", args
assert json.loads(args[args.index("--settings") + 1]) == {"effortLevel": "low"}, args
PY
  assert_contains "$(<"$args_capture")" "-p"

  # An incomplete custom config still uses the built-in Claude defaults.
  local config="$TMP_ROOT/claude-defaults.config"
  print -- DEFAULT_PROVIDER=claude > "$config"
  output="$("$ROOT/quill" --which --config "$config")"
  assert_contains "$output" "Model: claude-haiku-5-5"
  assert_contains "$output" "Reasoning: low"
  assert_contains "$output" "Fast: false"
  assert_contains "$(<"$ROOT/quill.config")" "CLAUDE_REASONING_EFFORT=low"
  assert_contains "$(<"$ROOT/quill.config")" "CLAUDE_FALLBACK_MODEL=claude-haiku-5-5"
}

test_gemini_provider_uses_configured_model() {
  local repo="$TMP_ROOT/gemini"
  make_dirty_repo "$repo"
  git -C "$repo" add file.txt
  local args_capture="$TMP_ROOT/gemini-args.json" prompt_capture="$TMP_ROOT/gemini-prompt.json" codex_prompt="$TMP_ROOT/gemini-codex-prompt.txt"

  local output
  output="$(AGY_REPO="$repo" AGY_CWD_CAPTURE="$TMP_ROOT/cwd" QUILL_ARGS_JSON_CAPTURE="$args_capture" AGY_STDIN_CAPTURE="$prompt_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --quit "$repo")"
  local scratch="$(<"$TMP_ROOT/cwd")"
  [[ -n "$scratch" && "$scratch" != "${repo:A}" && ! -e "$scratch" ]] || fail "Gemini scratch directory was not isolated and removed"

  assert_contains "$output" "Generating commit message with Gemini"
  assert_contains "$output" "Add Gemini-backed commit message generation"
  assert_not_contains "$output" "ignored transcript"
  QUILL_STDIN_CAPTURE="$codex_prompt" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --codex --quit "$repo" >/dev/null
  python3 - "$args_capture" "$prompt_capture" "$codex_prompt" <<'PY'
import json, sys
args = json.load(open(sys.argv[1]))
args.remove('--agent=commit-writer')
assert len(args) == 9 and args[-1] == '-p=', args
assert dict(zip(args[:-1:2], args[1:-1:2])) == {
    '--input-format': 'stream-json', '--output-format': 'stream-json',
    '--settings': '{"permissions":{"deny":["*"]},"toolPermission":"strict"}',
    '--model': 'gemini-4-hydrogen-low',
}, args
data = open(sys.argv[2]).read()
assert data.count('\n') == 1 and data.endswith('\n'), repr(data)
message = json.loads(data)
assert message['event'] == 'user', message
assert 'file.txt' in message['message']['content'], message
assert 'hello' in message['message']['content'], message
assert message['message']['content'] == open(sys.argv[3]).read(), message
PY
  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --prepare "$repo" >/dev/null
  assert_equals "$(<"$(commit_editmsg_path "$repo")")" $'Add Gemini-backed commit message generation\n\nKeeps model selection configurable per provider.'
}

test_gemini_result_failures() {
  local repo="$TMP_ROOT/gemini-results" config="$TMP_ROOT/gemini-results.config"
  local calls="$TMP_ROOT/gemini-calls" output scenario
  make_dirty_repo "$repo"
  print -rl -- 'GEMINI_MODEL=primary' 'GEMINI_FALLBACK_MODEL=secondary' > "$config"
  for scenario in error empty missing; do
    rm -f "$calls"
    if output="$(AGY_CWD_CAPTURE="$TMP_ROOT/cwd" AGY_BEHAVIOR="$scenario" AGY_CALLS="$calls" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --config "$config" --quit "$repo" 2>&1)"; then
      fail "unexpected Gemini success: $scenario"
    fi
    [[ ! -e "$(<"$TMP_ROOT/cwd")" ]] || fail "Gemini scratch directory survived failure"
    assert_equals "$(<"$calls")" 'primary'
  done
}

test_gemini_quota_fallback() {
  local repo="$TMP_ROOT/gemini-quota" config="$TMP_ROOT/gemini-quota.config"
  local calls="$TMP_ROOT/gemini-quota-calls" output
  make_dirty_repo "$repo"
  print -rl -- 'GEMINI_MODEL=primary' 'GEMINI_FALLBACK_MODEL=secondary' > "$config"
  output="$(AGY_BEHAVIOR=quota AGY_CALLS="$calls" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --config "$config" --quit "$repo" 2>&1)" || fail "Gemini quota fallback failed: $output"
  assert_contains "$output" 'Add Gemini-backed commit message generation'
  assert_equals "$(<"$calls")" $'primary\nsecondary'
}

setup_provider_switch() {
  repo="$TMP_ROOT/provider-switch" config="$TMP_ROOT/provider-switch.config"
  events="$TMP_ROOT/provider-switch-events" calls="$TMP_ROOT/provider-switch-calls"
  gemini_prompt="$TMP_ROOT/provider-switch-gemini" codex_prompt="$TMP_ROOT/provider-switch-codex"
  codex_args="$TMP_ROOT/provider-switch-args"
  make_dirty_repo "$repo"
  print -rl -- DEFAULT_PROVIDER=gemini GEMINI_MODEL=primary GEMINI_FALLBACK_MODEL=secondary \
    CODEX_MODEL=custom-codex CODEX_FALLBACK_MODEL=custom-codex CODEX_REASONING_EFFORT=high CODEX_SERVICE_TIER=fast > "$config"
}

assert_single_switch() {
  local line='Gemini usage limit reached; switching to Codex'
  assert_contains "$1" "$line"
  local remainder="${1#*${line}}"
  assert_not_contains "$remainder" "$line"
}

assert_same_provider_prompt() {
  python3 - "$1" "$2" <<'PY'
import json, sys
assert json.load(open(sys.argv[1]))['message']['content'] == open(sys.argv[2]).read()
PY
}

check_provider_switch() {
  local behavior="$1" remaining="$2" output
  output="$(AGY_BEHAVIOR="$behavior" AGY_REMAINING="$remaining" AGY_EVENTS="$events" AGY_CALLS="$calls" \
    AGY_STDIN_CAPTURE="$gemini_prompt" CODEX_STDIN_CAPTURE="$codex_prompt" CODEX_ARGS_CAPTURE="$codex_args" \
    PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --quit "$repo" 2>&1)" || fail "provider switch failed: $output"
  assert_single_switch "$output"
  assert_contains "$output" 'Drafting commit message with Codex'
  assert_contains "$output" 'Generated commit message with Codex'
  assert_contains "$output" 'Add terminal commit message helper'
  assert_equals "$(<"$calls")" $'primary\nsecondary'
  assert_contains "$(<"$codex_args")" 'custom-codex'
  assert_contains "$(<"$codex_args")" 'model_reasoning_effort=high'
  assert_contains "$(<"$codex_args")" 'service_tier=fast'
  assert_same_provider_prompt "$gemini_prompt" "$codex_prompt"
  [[ "$(<"$events")" == generate* ]] || fail 'quota queried before generation'
}

test_provider_switch_on_limit() {
  local repo config events calls gemini_prompt codex_prompt codex_args
  setup_provider_switch
  check_provider_switch limit 1
}

test_provider_switch_on_empty_quota() {
  local repo config events calls gemini_prompt codex_prompt codex_args
  setup_provider_switch
  check_provider_switch error 0
  assert_contains "$(<"$events")" 'usage'
}

test_gemini_remembers_exhausted_bucket() {
  local repo config events calls gemini_prompt codex_prompt codex_args output
  setup_provider_switch
  local reset="$XDG_CACHE_HOME/quill/gemini.reset"
  local bin="$(make_fake_bin)"
  output="$(AGY_BEHAVIOR=error AGY_REMAINING=0 AGY_RESET=2099-01-02T03:04:05Z AGY_EVENTS="$events" \
    PATH="$bin:$PATH" "$ROOT/quill" --config "$config" --quit "$repo" 2>&1)" || fail "$output"
  assert_equals "$(<"$reset")" 4071006245
  assert_equals "$(<"$events")" $'generate\nusage\ngenerate\nusage'
  output="$(AGY_EVENTS="$events" PATH="$bin:$PATH" "$ROOT/quill" --config "$config" --quit "$repo" 2>&1)" || fail "$output"
  assert_contains "$output" 'Gemini usage limit reached; switching to Codex until 2099-01-02 03:04:05 UTC.'
  assert_equals "$(<"$events")" $'generate\nusage\ngenerate\nusage'
}

test_codex_remembers_usage_limit() {
  local repo="$TMP_ROOT/codex-reset" config="$TMP_ROOT/config" calls="$TMP_ROOT/calls" output
  make_dirty_repo "$repo"
  print -rl -- FALLBACK_PROVIDER=claude CODEX_MODEL=primary CODEX_FALLBACK_MODEL=primary > "$config"
  local bin="$(make_fake_bin)" reset="$XDG_CACHE_HOME/quill/codex.reset" wording
  for wording in "You've hit your usage limit." "You’ve hit your usage limit for fake model."; do
    output="$(TZ=Asia/Tokyo CODEX_LIMIT_MESSAGE="ERROR: $wording Try again at Jan 2nd, 2099 12:04 PM." \
      CODEX_CALLS="$calls" PATH="$bin:$PATH" "$ROOT/quill" --codex --config "$config" --quit "$repo" 2>&1)" || fail "$output"
    assert_contains "$output" 'Codex usage limit reached; switching to Claude'
    assert_equals "$(<"$reset")" 4071006240
    output="$(CODEX_CALLS="$calls" PATH="$bin:$PATH" "$ROOT/quill" --codex --config "$config" --quit "$repo" 2>&1)" || fail "$output"
    assert_contains "$output" 'Codex usage limit reached; switching to Claude until 2099-01-02 03:04:00 UTC.'
    assert_equals "$(<"$calls")" 'call'
    print -r -- 1 > "$reset"
    rm "$calls"
  done
}

test_claude_remembers_usage_limits() {
  local repo="$TMP_ROOT/claude-reset" output
  make_dirty_repo "$repo"
  zmodload zsh/datetime
  local bin="$(make_fake_bin)" reset="$XDG_CACHE_HOME/quill/claude.reset"
  local hour="$(TZ=UTC strftime %H "$EPOCHSECONDS")" zone=UTC
  (( 10#$hour < 22 )) || zone=America/New_York
  local deadline=$(( (EPOCHSECONDS / 3600 + 1) * 3600 ))
  local session="$(TZ="$zone" LC_ALL=C strftime '%I%p' "$deadline")"
  local weekly_deadline=$((deadline + 86400))
  local weekly="$(TZ="$zone" LC_ALL=C strftime '%b %e, %I%p' "$weekly_deadline")"
  weekly="${weekly//  / }"
  output="$(CLAUDE_LIMIT_MESSAGE="You've hit your weekly limit · resets ${weekly:l} ($zone)" \
    PATH="$bin:$PATH" "$ROOT/quill" --claude --quit "$repo" 2>&1)" || fail "$output"
  assert_contains "$output" 'Claude usage limit reached; switching to Codex'
  assert_equals "$(<"$reset")" "$weekly_deadline"
  local wording
  for wording in session 5-hour; do
    rm "$reset"
    output="$(CLAUDE_LIMIT_MESSAGE="You've hit your $wording limit · resets ${session:l} ($zone)" \
      PATH="$bin:$PATH" "$ROOT/quill" --claude --quit "$repo" 2>&1)" || fail "$output"
    assert_contains "$output" 'Claude usage limit reached; switching to Codex'
    assert_equals "$(<"$reset")" "$deadline"
  done
}

test_provider_limit_without_reset_still_switches() {
  local repo="$TMP_ROOT/unknown-reset" output
  make_dirty_repo "$repo"
  output="$(CLAUDE_LIMIT_MESSAGE="You've hit your session limit" \
    PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --claude --quit "$repo" 2>&1)" || fail "$output"
  assert_contains "$output" 'Claude usage limit reached; switching to Codex'
  [[ ! -e "$XDG_CACHE_HOME/quill/claude.reset" ]] || fail 'unexpected reset record'
}

test_provider_success_does_not_query_quota() {
  local repo config events calls gemini_prompt codex_prompt codex_args
  setup_provider_switch
  AGY_EVENTS="$events" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --config "$config" --quit "$repo" >/dev/null
  assert_equals "$(<"$events")" 'generate'
}

test_provider_failure_with_quota_left_does_not_switch() {
  local repo config events calls gemini_prompt codex_prompt codex_args output
  setup_provider_switch
  if output="$(AGY_BEHAVIOR=error AGY_REMAINING=1 AGY_EVENTS="$events" CODEX_ARGS_CAPTURE="$codex_args" \
    PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --provider gemini --config "$config" --quit "$repo" 2>&1)"; then
    fail 'ordinary Gemini failure switched providers'
  fi
  assert_contains "$(<"$events")" 'usage'
  [[ ! -e "$codex_args" ]] || fail 'ordinary failure invoked Codex'
  assert_not_contains "$output" 'switching to Codex'
}

test_gemini_usage_timeout_does_not_switch() {
  local repo="$TMP_ROOT/timeout" events="$TMP_ROOT/events" output
  make_dirty_repo "$repo"
  local started=$SECONDS
  if output="$(AGY_BEHAVIOR=error AGY_EVENTS="$events" AGY_USAGE_SLEEP=20 AGY_REMAINING=0 \
    PATH="$(make_fake_bin)" "$ROOT/quill" --gemini --quit "$repo" 2>&1)"; then
    fail 'late quota result switched providers'
  fi
  assert_equals "$(<"$events")" $'generate\nusage'
  (( SECONDS - started >= 15 )) || fail 'quota check stopped before its deadline'
  assert_not_contains "$output" 'switching to'
  assert_contains "$output" 'Gemini failed while generating'
}

test_missing_fallback_cli_preserves_provider_failure() {
  local repo="$TMP_ROOT/missing-cli" bin="$TMP_ROOT/gemini-only" errors="$TMP_ROOT/errors" output
  make_dirty_repo "$repo"
  make_fake_bin >/dev/null
  mkdir "$bin"
  ln -s "$TMP_ROOT/bin/agy" "$bin/agy"
  ln -s "$(command -v bun)" "$bin/bun"
  if output="$(AGY_BEHAVIOR=limit PATH="$bin:/usr/bin:/bin" "$ROOT/quill" --gemini --quit "$repo" 2>"$errors")"; then
    fail 'missing fallback CLI unexpectedly succeeded'
  fi
  assert_equals "$(grep -Fxc 'Skipping fallback to codex because its CLI is not installed.' "$errors")" 1
  assert_contains "$output" 'Gemini failed while generating'
  assert_not_contains "$output" 'switching to'
  assert_contains "$(<"$XDG_CACHE_HOME/quill/last.log")" 'quota exhausted'
}

test_empty_fallback_provider_does_not_switch() {
  local repo config events calls gemini_prompt codex_prompt codex_args output
  setup_provider_switch
  print -r -- 'FALLBACK_PROVIDER=' >> "$config"
  if output="$(AGY_BEHAVIOR=limit CODEX_ARGS_CAPTURE="$codex_args" PATH="$(make_fake_bin):$PATH" \
    "$ROOT/quill" --gemini --config "$config" --quit "$repo" 2>&1)"; then
    fail 'disabled provider fallback succeeded'
  fi
  [[ ! -e "$codex_args" ]] || fail 'disabled fallback invoked Codex'
  assert_not_contains "$output" 'switching to Codex'
}

test_fallback_provider_matching_primary_does_not_switch() {
  local repo config events calls gemini_prompt codex_prompt codex_args output
  setup_provider_switch
  print -r -- 'FALLBACK_PROVIDER=codex' >> "$config"
  if output="$(CODEX_BEHAVIOR=limit CODEX_CALLS="$TMP_ROOT/codex-calls" PATH="$(make_fake_bin):$PATH" \
    "$ROOT/quill" --codex --config "$config" --quit "$repo" 2>&1)"; then
    fail 'Codex switched to itself'
  fi
  assert_equals "$(<"$TMP_ROOT/codex-calls")" 'call'
  assert_not_contains "$output" 'switching to Codex'
}

test_fallback_provider_does_not_chain() {
  local repo config events calls gemini_prompt codex_prompt codex_args output
  setup_provider_switch
  print -r -- 'CODEX_FALLBACK_MODEL=third' >> "$config"
  if output="$(AGY_BEHAVIOR=limit AGY_CALLS="$calls" CODEX_BEHAVIOR=limit CODEX_CALLS="$TMP_ROOT/codex-calls" \
    PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --gemini --config "$config" --quit "$repo" 2>&1)"; then
    fail 'failed fallback provider unexpectedly succeeded'
  fi
  assert_equals "$(<"$calls")" $'primary\nsecondary'
  assert_equals "$(<"$TMP_ROOT/codex-calls")" 'call'
  assert_single_switch "$output"
}

test_both_providers_spent() {
  local repo config events calls gemini_prompt codex_prompt codex_args
  setup_provider_switch
  local bin="$(make_fake_bin)" output errors="$TMP_ROOT/errors" codex_calls="$TMP_ROOT/codex-calls"
  local expected='Gemini (resets at 2099-01-02 03:04:05 UTC) and Codex (resets at 2099-01-03 03:04:00 UTC) usage limits reached.'
  local -a args=(--config "$config" --quit "$repo")
  if output="$(TZ=UTC AGY_BEHAVIOR=error AGY_REMAINING=0 AGY_RESET=2099-01-02T03:04:05Z AGY_CALLS="$calls" \
    CODEX_LIMIT_MESSAGE="ERROR: You've hit your usage limit. Try again at Jan 3rd, 2099 3:04 AM." \
    CODEX_CALLS="$codex_calls" PATH="$bin:$PATH" "$ROOT/quill" "${args[@]}" 2>"$errors")"; then
    fail 'two limits during generation unexpectedly succeeded'
  fi
  assert_equals "$(<"$errors")" "$expected"
  assert_not_contains "$output" 'failed while generating'
  assert_equals "$(<"$calls")" $'primary\nsecondary'
  assert_equals "$(<"$codex_calls")" call

  if AGY_CALLS="$calls" CODEX_CALLS="$codex_calls" PATH="$bin:$PATH" "$ROOT/quill" "${args[@]}" >/dev/null 2>"$errors"; then
    fail 'two cached limits unexpectedly succeeded'
  fi
  assert_equals "$(<"$errors")" "$expected"
  assert_equals "$(<"$calls")" $'primary\nsecondary'
  assert_equals "$(<"$codex_calls")" call

  rm "$XDG_CACHE_HOME/quill/codex.reset"
  if AGY_CALLS="$calls" CODEX_CALLS="$codex_calls" CODEX_BEHAVIOR=limit PATH="$bin:$PATH" \
    "$ROOT/quill" "${args[@]}" >/dev/null 2>"$errors"; then
    fail 'cached primary and fallback limit without a reset unexpectedly succeeded'
  fi
  assert_equals "$(<"$errors")" 'Gemini (resets at 2099-01-02 03:04:05 UTC) and Codex usage limits reached.'
  assert_equals "$(<"$calls")" $'primary\nsecondary'
  assert_equals "$(<"$codex_calls")" $'call\ncall'
}

test_pr_switches_provider() {
  local repo="$TMP_ROOT/pr-provider-switch" config="$TMP_ROOT/pr-provider-switch.config" output
  local gemini_prompt="$TMP_ROOT/pr-switch-gemini" codex_prompt="$TMP_ROOT/pr-switch-codex"
  make_pr_repo "$repo" "$TMP_ROOT/pr-provider-switch.git"
  print -rl -- GEMINI_MODEL=primary GEMINI_FALLBACK_MODEL=secondary > "$config"
  output="$(AGY_BEHAVIOR=limit AGY_STDIN_CAPTURE="$gemini_prompt" CODEX_STDIN_CAPTURE="$codex_prompt" \
    PATH="$(make_fake_bin):$PATH" "$ROOT/quill" pr --gemini --config "$config" --base develop --no-preview "$repo" 2>&1)" || fail "PR provider switch failed: $output"
  assert_single_switch "$output"
  assert_contains "$output" 'Pull request content ready with Codex'
  assert_contains "$output" 'https://github.com/test/repo/pull/1'
  assert_same_provider_prompt "$gemini_prompt" "$codex_prompt"
}

test_config_overrides_default_provider_and_models() {
  local repo="$TMP_ROOT/config"
  make_dirty_repo "$repo"
  local config="$TMP_ROOT/quill.config"
  local args_capture="$TMP_ROOT/claude-config-args.txt"
  cat > "$config" <<'CONFIG'
DEFAULT_PROVIDER=claude
CLAUDE_MODEL=claude-haiku-4-5-20251001
CONFIG

  local output
  output="$(CLAUDE_ARGS_CAPTURE="$args_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --quit "$repo")"

  assert_contains "$output" "Generating commit message with Claude"
  assert_contains "$(<"$args_capture")" "--model claude-haiku-4-5-20251001"
}

test_settings_target_selected_provider() {
  local config="$TMP_ROOT/settings.config" output
  cat > "$config" <<'CONFIG'
# Keep this comment and unrelated settings.
DEFAULT_PROVIDER=claude
CODEX_MODEL=codex-before
CODEX_REASONING_EFFORT=high
CODEX_SERVICE_TIER=fast
CLAUDE_MODEL=claude-opus-5-5
CLAUDE_FALLBACK_MODEL=claude-opus-5-5
CLAUDE_FAST=false
GEMINI_MODEL=gemini-before
CONFIG
  output="$("$ROOT/quill" --config "$config" --model claude-sonnet-5)"
  assert_contains "$output" "Updated Claude settings"
  assert_contains "$(<"$config")" "CLAUDE_MODEL=claude-sonnet-5"
  assert_contains "$(<"$config")" "CODEX_MODEL=codex-before"
  assert_contains "$(<"$config")" "# Keep this comment"
  "$ROOT/quill" --model gpt-6-sol --reasoning ultra --codex --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CODEX_MODEL=gpt-6-sol"
  assert_contains "$(<"$config")" "CODEX_REASONING_EFFORT=ultra"
  "$ROOT/quill" --provider codex --fast false --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CODEX_SERVICE_TIER=default"
  "$ROOT/quill" --claude --fast true --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CLAUDE_FAST=true"
  output="$("$ROOT/quill" --which --config "$config")"
  assert_contains "$output" "Provider: claude"
  assert_contains "$output" "Reasoning: low"
  assert_contains "$output" "Fast: true"
  "$ROOT/quill" --claude --reasoning high --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CLAUDE_REASONING_EFFORT=high"
  assert_contains "$(<"$config")" "CODEX_REASONING_EFFORT=ultra"
  assert_contains "$("$ROOT/quill" --which --config "$config")" "Reasoning: high"
  "$ROOT/quill" --provider claude --model default --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CLAUDE_MODEL=claude-haiku-5-5"
  assert_contains "$(<"$config")" "CLAUDE_REASONING_EFFORT=low"
  assert_contains "$("$ROOT/quill" --which --config "$config")" "Reasoning: low"
  assert_contains "$(<"$config")" "CLAUDE_FAST=true"
  assert_contains "$(<"$config")" "CLAUDE_FALLBACK_MODEL=claude-opus-5-5"
  "$ROOT/quill" --claude --fast false --config "$config" >/dev/null
  assert_contains "$("$ROOT/quill" --which --config "$config")" "Fast: false"
  "$ROOT/quill" --codex --model default --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CODEX_MODEL=gpt-6-luna"
  assert_contains "$(<"$config")" "CODEX_REASONING_EFFORT=low"
  assert_contains "$(<"$config")" "CODEX_SERVICE_TIER=default"
  "$ROOT/quill" --provider gemini --model gemini-custom --config "$config" >/dev/null
  assert_contains "$(<"$config")" "GEMINI_MODEL=gemini-custom"
  "$ROOT/quill" --gemini --model default --config "$config" >/dev/null
  assert_contains "$(<"$config")" "GEMINI_MODEL=gemini-4-hydrogen-low"
  assert_contains "$(<"$ROOT/quill.config")" "GEMINI_FALLBACK_MODEL=gemini-4-hydrogen-low"
  assert_contains "$("$ROOT/quill" --codex --which --config "$config")" "Provider: codex"

  # Settings still default to Codex and create the personal config without Git/AI.
  local -x XDG_CONFIG_HOME="$TMP_ROOT/personal-settings"
  output="$("$ROOT/quill" --model gpt-6-sol --reasoning high)"
  assert_contains "$output" "Updated Codex settings"
  assert_contains "$(<"$XDG_CONFIG_HOME/quillmit/quill.config")" "CODEX_MODEL=gpt-6-sol"
  "$ROOT/quill" --claude --model claude-custom >/dev/null
  assert_contains "$(<"$XDG_CONFIG_HOME/quillmit/quill.config")" "CLAUDE_MODEL=claude-custom"
  assert_contains "$(<"$XDG_CONFIG_HOME/quillmit/quill.config")" "CODEX_MODEL=gpt-6-sol"
}

test_claude_settings_refuse_reasoning_and_haiku_fast_without_writes() {
  local config="$TMP_ROOT/refused-settings.config" failure="$TMP_ROOT/settings-failure"
  local primary fallback
  for primary fallback in claude-HaIkU-5-5 claude-opus-5-5 claude-opus-5-5 custom-HAIKU-fallback; do
    print -rl -- DEFAULT_PROVIDER=claude "CLAUDE_MODEL=$primary" "CLAUDE_FALLBACK_MODEL=$fallback" CLAUDE_FAST=false > "$config"
    cp "$config" "$config.before"
    if "$ROOT/quill" --fast true --config "$config" > "$failure" 2>&1; then
      fail 'expected Haiku fast settings rejection'
    fi
    assert_contains "$(<"$failure")" "Haiku has no fast mode"
    cmp -s "$config" "$config.before" || fail 'rejected fast setting changed config'
  done
  local value
  for value in ultra none minimal bogus; do
    if "$ROOT/quill" --claude --reasoning "$value" --config "$config" > "$failure" 2>&1; then
      fail "expected Claude reasoning rejection for $value"
    fi
    assert_contains "$(<"$failure")" "reasoning effort"
    cmp -s "$config" "$config.before" || fail 'rejected reasoning changed config'
  done
  if "$ROOT/quill" --claude --model default --reasoning high --config "$config" > "$failure" 2>&1; then
    fail 'expected --model default with --reasoning rejection'
  fi
  assert_contains "$(<"$failure")" "--model default already sets reasoning to low"
  cmp -s "$config" "$config.before" || fail 'rejected combination changed config'
  if "$ROOT/quill" --gemini --reasoning high --config "$config" > "$failure" 2>&1; then
    fail 'expected Gemini reasoning rejection'
  fi
  assert_contains "$(<"$failure")" "--reasoning is not supported for Gemini"
  cmp -s "$config" "$config.before" || fail 'rejected Gemini reasoning changed config'
  # Both values are checked against the proposed model in a combined edit.
  if "$ROOT/quill" --claude --model haiku --fast true --config "$config" > "$failure" 2>&1; then
    fail 'expected proposed Haiku model rejection'
  fi
  assert_contains "$(<"$failure")" "Haiku has no fast mode"
  print -rl -- DEFAULT_PROVIDER=claude CLAUDE_MODEL=haiku CLAUDE_FALLBACK_MODEL=claude-opus-5-5 > "$config"
  "$ROOT/quill" --model claude-opus-5-5 --fast true --config "$config" >/dev/null
  assert_contains "$(<"$config")" "CLAUDE_FAST=true"
}

test_claude_fast_is_invocation_only_and_blocks_haiku_before_cli() {
  local repo="$TMP_ROOT/claude-fast" config="$TMP_ROOT/claude-fast.config"
  local capture="$TMP_ROOT/claude-fast.json" failure="$TMP_ROOT/claude-fast-failure"
  make_dirty_repo "$repo"
  local primary fallback
  for primary fallback in claude-haiku-5-5 claude-opus-5-5 claude-opus-5-5 custom-HAIKU-fallback; do
    print -rl -- "CLAUDE_MODEL=$primary" "CLAUDE_FALLBACK_MODEL=$fallback" CLAUDE_FAST=true > "$config"
    if QUILL_ARGS_JSON_CAPTURE="$capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --claude --config "$config" --quit "$repo" > "$failure" 2>&1; then
      fail 'expected execution to reject Haiku fast mode'
    fi
    assert_contains "$(<"$failure")" "Haiku has no fast mode"
    [[ ! -e "$capture" ]] || fail 'Claude was called with Haiku fast mode'
  done
  print -rl -- CLAUDE_MODEL=claude-opus-5-5 CLAUDE_FALLBACK_MODEL=claude-opus-5-5 CLAUDE_FAST=true > "$config"
  cp "$config" "$config.before"
  QUILL_ARGS_JSON_CAPTURE="$capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --claude --config "$config" --quit "$repo" >/dev/null
  python3 - "$capture" <<'PY'
import json, sys
args = json.load(open(sys.argv[1]))
assert json.loads(args[args.index("--settings") + 1]) == {"effortLevel": "low", "fastMode": True}, args
assert "--safe-mode" in args and "--no-session-persistence" in args, args
assert args[args.index("--tools") + 1] == "", args
PY
  cmp -s "$config" "$config.before" || fail 'execution changed config'
  print -rl -- CLAUDE_MODEL=claude-opus-5-5 CLAUDE_FAST=false > "$config"
  QUILL_ARGS_JSON_CAPTURE="$capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --claude --config "$config" --quit "$repo" >/dev/null
  python3 - "$capture" <<'PY'
import json, sys
args = json.load(open(sys.argv[1]))
assert json.loads(args[args.index("--settings") + 1]) == {"effortLevel": "low"}, args
PY
}

test_claude_fast_guard_allows_worktree_commands_without_ai() {
  local repo="$TMP_ROOT/claude-fast-worktree" config="$TMP_ROOT/claude-fast-worktree.config"
  local capture="$TMP_ROOT/claude-fast-worktree.json" output
  make_dirty_repo "$repo"
  print -rl -- DEFAULT_PROVIDER=claude CLAUDE_MODEL=haiku CLAUDE_FAST=true > "$config"
  output="$(QUILL_ARGS_JSON_CAPTURE="$capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" worktree list --config "$config" --repo "$repo")"
  assert_contains "$output" "${repo:A}"
  [[ ! -e "$capture" ]] || fail 'worktree listing called an AI CLI'
}

test_large_context_uses_sequential_batches_and_synthesis() {
  local repo="$TMP_ROOT/batched"
  git init -q "$repo"
  write_large_file "$repo/one.txt" "one" 220
  write_large_file "$repo/two.txt" "two" 220
  write_large_file "$repo/three.txt" "three" 220
  git -C "$repo" add one.txt two.txt three.txt

  local config="$TMP_ROOT/batched.config"
  print -r -- "CODEX_MAX_PROMPT_BYTES=30000" > "$config"
  local captures="$TMP_ROOT/batched-prompts"
  local output
  output="$(QUILL_PROMPT_CAPTURE_DIR="$captures" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --quit "$repo")"

  assert_contains "$output" "Large change detected: 3 files"
  assert_contains "$output" "sequential batches"
  assert_contains "$output" "Add terminal commit message helper"
  assert_not_contains "$output" "diff_bytes="
  local summary_count
  summary_count="$(grep -l "Summarize this portion" "$captures"/* | wc -l | tr -d ' ')"
  [[ "$summary_count" -gt 1 ]] || fail "expected multiple summary invocations"
  assert_equals "$(grep -l "Generate one git commit message from summaries" "$captures"/* | wc -l | tr -d ' ')" "1"
}

test_single_oversized_file_splits_across_batches() {
  local repo="$TMP_ROOT/oversized-file"
  git init -q "$repo"
  write_large_file "$repo/large.txt" "oversized" 700
  git -C "$repo" add large.txt

  local config="$TMP_ROOT/oversized-file.config"
  print -r -- "CODEX_MAX_PROMPT_BYTES=20000" > "$config"
  local captures="$TMP_ROOT/oversized-file-prompts"
  local output
  output="$(QUILL_PROMPT_CAPTURE_DIR="$captures" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --quit "$repo")"

  assert_contains "$output" "Large change detected: 1 file"
  assert_not_contains "$output" "diff_bytes="
  local summary_count
  summary_count="$(grep -l "Summarize this portion" "$captures"/* | wc -l | tr -d ' ')"
  [[ "$summary_count" -gt 1 ]] || fail "expected one oversized file to span multiple summary invocations"
  grep -q "File: large.txt (part" "$captures"/* || fail "expected oversized file parts in summary prompts"
  python3 - "$captures" "$repo" <<'CHECK'
import pathlib, re, subprocess, sys
parts = {}
for prompt in pathlib.Path(sys.argv[1]).glob('*'):
    text = prompt.read_text()
    if not text.startswith('Summarize this portion'):
        continue
    for match in re.finditer(r'--- File: large.txt \(part (\d+)\) ---\n(.*?)(?=\n--- File:|\Z)', text, re.S):
        payload = match[2]
        # Each part repeats the Git file header. Keep the hunk bytes only.
        payload = payload.split('+++ b/large.txt\n', 1)[1]
        parts[int(match[1])] = payload
original = subprocess.check_output(['git', '-C', sys.argv[2], 'diff', '--cached', '--', 'large.txt']).decode()
expected = original.split('+++ b/large.txt\n', 1)[1]
assert ''.join(parts[key] for key in sorted(parts)) == expected, 'batch content differs from the source diff'
CHECK
}

test_batch_budget_is_selected_per_provider() {
  local repo="$TMP_ROOT/provider-budget"
  git init -q "$repo"
  write_large_file "$repo/large.txt" "provider" 500
  git -C "$repo" add large.txt

  local config="$TMP_ROOT/provider-budget.config"
  cat > "$config" <<'CONFIG'
CODEX_MAX_PROMPT_BYTES=100000
CLAUDE_MAX_PROMPT_BYTES=20000
GEMINI_MAX_PROMPT_BYTES=20000
CONFIG

  local claude_output
  claude_output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --claude --quit "$repo")"
  assert_contains "$claude_output" "Large change detected"
  assert_not_contains "$claude_output" "diff_bytes="

  local gemini_output
  gemini_output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --gemini --quit "$repo")"
  assert_contains "$gemini_output" "Large change detected"
  assert_not_contains "$gemini_output" "diff_bytes="

  local codex_output
  codex_output="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --config "$config" --codex --quit "$repo")"
  assert_not_contains "$codex_output" "Large change detected"
}

test_commits_with_generated_message() {
  local repo="$TMP_ROOT/commit"
  make_dirty_repo "$repo"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --yes "$repo" >/dev/null

  local subject
  subject="$(git -C "$repo" log -1 --pretty=%s)"
  [[ "$subject" == "Add terminal commit message helper" ]] || fail "unexpected commit subject: $subject"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected repo to be clean after commit"
}

test_non_terminal_output_drops_timestamps_and_commit_echo() {
  local repo="$TMP_ROOT/non-terminal" prepared commit
  make_dirty_repo "$repo"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"

  prepared="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --prepare "$repo" </dev/null 2>&1)"
  assert_contains "$prepared" "Generated commit message with Codex"
  assert_contains "$prepared" "── Generated commit message: ──"
  assert_contains "$prepared" "Add terminal commit message helper"
  if [[ "$prepared" =~ '\[[0-9]{2}/[0-9]{2}/[0-9]{4}' ]]; then fail "timestamp in non-terminal output"; fi

  commit="$(PATH="$(make_fake_bin):$PATH" "$ROOT/quill" -c "$repo" </dev/null 2>&1)"
  assert_contains "$commit" "Generated commit message with Codex"
  assert_not_contains "$commit" "── Generated commit message: ──"
  assert_not_contains "$commit" "Keeps the actual commit behind an explicit terminal action."
  assert_contains "$commit" "Add terminal commit message helper"
  if [[ "$commit" =~ '\[[0-9]{2}/[0-9]{2}/[0-9]{4}' ]]; then fail "timestamp in non-terminal output"; fi
  assert_equals "$(git -C "$repo" log -1 --pretty=%s)" "Add terminal commit message helper"
}

test_commits_only_staged_changes_when_staged_changes_exist() {
  local repo="$TMP_ROOT/staged-commit"
  git init -q "$repo"
  print -r -- "base" > "$repo/file.txt"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"
  git -C "$repo" commit -m "Initial" >/dev/null
  print -r -- "staged" > "$repo/file.txt"
  git -C "$repo" add file.txt
  print -r -- "unstaged" > "$repo/other.txt"

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --commit "$repo" >/dev/null

  local subject
  subject="$(git -C "$repo" log -1 --pretty=%s)"
  [[ "$subject" == "Add terminal commit message helper" ]] || fail "unexpected commit subject: $subject"
  [[ "$(git -C "$repo" show --pretty= --name-only HEAD)" == "file.txt" ]] || fail "expected only staged file to be committed"
  [[ "$(git -C "$repo" status --short)" == "?? other.txt" ]] || fail "expected unstaged file to remain uncommitted"
}

test_commit_mode_fails_cleanly_without_staged_changes() {
  local repo="$TMP_ROOT/commit-no-staged"
  make_dirty_repo "$repo"
  local output_file="$TMP_ROOT/commit-no-staged-output.txt"
  local prompt_capture="$TMP_ROOT/commit-no-staged-prompt.txt"

  if QUILL_STDIN_CAPTURE="$prompt_capture" PATH="$(make_fake_bin):$PATH" \
    "$ROOT/quill" -c "$repo" </dev/null > "$output_file" 2>&1; then
    fail "expected commit mode to fail when no changes are staged"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "No staged changes to commit."
  assert_contains "$output" "Stage files with git add <file> and run quill again."
  assert_not_contains "$output" "Changes not staged for commit:"
  assert_not_contains "$output" "no changes added to commit"
  [[ ! -e "$prompt_capture" ]] || fail "unstaged commit mode called provider"
  [[ -n "$(git -C "$repo" status --short)" ]] || fail "expected repo to remain dirty"
}

test_add_flag_stages_all_changes_before_commit() {
  local repo="$TMP_ROOT/add-commit"
  make_dirty_repo "$repo"
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --add --commit "$repo" >/dev/null

  local subject
  subject="$(git -C "$repo" log -1 --pretty=%s)"
  [[ "$subject" == "Add terminal commit message helper" ]] || fail "unexpected commit subject: $subject"
  [[ "$(git -C "$repo" show --pretty= --name-only HEAD)" == "file.txt" ]] || fail "expected add flag to commit unstaged file"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected repo to be clean after add commit"
}

test_add_flag_stages_before_generation() {
  local repo="$TMP_ROOT/add-context"
  git init -q "$repo"
  print -r -- "base" > "$repo/file.txt"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"
  git -C "$repo" commit -m "Initial" >/dev/null
  print -r -- "staged" > "$repo/file.txt"
  git -C "$repo" add file.txt
  print -r -- "unstaged" > "$repo/other.txt"
  local prompt_capture="$TMP_ROOT/add-context-prompt.txt"

  QUILL_STDIN_CAPTURE="$prompt_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --add --quit "$repo" >/dev/null

  assert_contains "$(<"$prompt_capture")" "Context mode: staged changes only"
  assert_contains "$(<"$prompt_capture")" "Staged files:"
  assert_contains "$(<"$prompt_capture")" "other.txt"
  assert_equals "$(git -C "$repo" diff --cached --name-only | sort | tr '\n' ' ')" "file.txt other.txt "
  assert_equals "$(git -C "$repo" diff --name-only)" ""
}

test_add_flag_stages_before_provider_check() {
  local repo="$TMP_ROOT/add-before-provider"
  make_dirty_repo "$repo"
  local output_file="$TMP_ROOT/add-before-provider-output.txt"

  if PATH="/usr/bin:/bin" "$ROOT/quill" --add --quit "$repo" > "$output_file" 2>&1; then
    fail "expected missing provider to fail"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "Codex CLI not found in PATH: codex"
  assert_equals "$(git -C "$repo" diff --cached --name-only)" "file.txt"
  assert_equals "$(git -C "$repo" diff --name-only)" ""
}

test_commit_alias_commits_with_generated_message() {
  local repo="$TMP_ROOT/commit-alias"
  make_dirty_repo "$repo"
  git -C "$repo" add file.txt
  git -C "$repo" config user.email "test@example.com"
  git -C "$repo" config user.name "Test User"

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --commit "$repo" >/dev/null

  local subject
  subject="$(git -C "$repo" log -1 --pretty=%s)"
  [[ "$subject" == "Add terminal commit message helper" ]] || fail "unexpected commit subject: $subject"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected repo to be clean after commit"
}

test_copy_mode_copies_without_committing() {
  local repo="$TMP_ROOT/copy"
  make_dirty_repo "$repo"
  local copy_capture="$TMP_ROOT/copied-message.txt"

  local output
  output="$(PBCOPY_CAPTURE="$copy_capture" PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --copy "$repo")"

  assert_contains "$output" "Copied commit message to clipboard"
  assert_contains "$(<"$copy_capture")" "Add terminal commit message helper"
  assert_contains "$(<"$(commit_editmsg_path "$repo")")" "Add terminal commit message helper"
  [[ -n "$(git -C "$repo" status --short)" ]] || fail "expected repo to remain dirty after copy"
}

test_copy_mode_supports_linux_clipboard_fallback() {
  local repo="$TMP_ROOT/copy-linux"
  make_dirty_repo "$repo"
  local copy_capture="$TMP_ROOT/wl-copied-message.txt"
  local fake_path="$(make_fake_bin)"
  cat > "${fake_path%%:*}/pbcopy" <<'SCRIPT'
#!/bin/zsh
exit 1
SCRIPT
  chmod +x "${fake_path%%:*}/pbcopy"

  local output
  output="$(WLCOPY_CAPTURE="$copy_capture" PATH="$fake_path" "$ROOT/quill" --copy "$repo")"

  assert_contains "$output" "Copied commit message to clipboard"
  assert_contains "$(<"$copy_capture")" "Add terminal commit message helper"
}

test_commit_push_pushes_staged_commit() {
  local repo="$TMP_ROOT/push-commit"
  local remote="$TMP_ROOT/push-commit.git"
  make_dirty_repo_with_remote "$repo" "$remote"
  git -C "$repo" add file.txt

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --commit --push "$repo" >/dev/null

  assert_equals "$(git --git-dir "$remote" log -1 --pretty=%s)" "Add terminal commit message helper"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected repo to be clean after pushed commit"
}

test_yes_push_pushes_staged_commit() {
  local repo="$TMP_ROOT/yes-push"
  local remote="$TMP_ROOT/yes-push.git"
  make_dirty_repo_with_remote "$repo" "$remote"
  git -C "$repo" add file.txt

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --yes --push "$repo" >/dev/null

  assert_equals "$(git --git-dir "$remote" log -1 --pretty=%s)" "Add terminal commit message helper"
}

test_full_stages_commits_and_pushes_all_changes() {
  local repo="$TMP_ROOT/full"
  local remote="$TMP_ROOT/full.git"
  make_dirty_repo_with_remote "$repo" "$remote"

  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --full "$repo" >/dev/null

  assert_equals "$(git --git-dir "$remote" log -1 --pretty=%s)" "Add terminal commit message helper"
  assert_equals "$(git -C "$repo" show --pretty= --name-only HEAD)" "file.txt"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected repo to be clean after full push"
}

test_short_flags_match_long_workflows() {
  local commit_repo="$TMP_ROOT/short-commit"
  make_dirty_repo "$commit_repo"
  git -C "$commit_repo" config user.email "test@example.com"
  git -C "$commit_repo" config user.name "Test User"
  git -C "$commit_repo" add file.txt
  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" -c "$commit_repo" >/dev/null
  assert_equals "$(git -C "$commit_repo" log -1 --pretty=%s)" "Add terminal commit message helper"

  local add_repo="$TMP_ROOT/short-add"
  make_dirty_repo "$add_repo"
  git -C "$add_repo" config user.email "test@example.com"
  git -C "$add_repo" config user.name "Test User"
  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" -a -c "$add_repo" >/dev/null
  assert_equals "$(git -C "$add_repo" show --pretty= --name-only HEAD)" "file.txt"

  local push_repo="$TMP_ROOT/short-push"
  local push_remote="$TMP_ROOT/short-push.git"
  make_dirty_repo_with_remote "$push_repo" "$push_remote"
  git -C "$push_repo" add file.txt
  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" -c -p "$push_repo" >/dev/null
  assert_equals "$(git --git-dir "$push_remote" log -1 --pretty=%s)" "Add terminal commit message helper"

  local full_repo="$TMP_ROOT/short-full"
  local full_remote="$TMP_ROOT/short-full.git"
  make_dirty_repo_with_remote "$full_repo" "$full_remote"
  PATH="$(make_fake_bin):$PATH" "$ROOT/quill" -f "$full_repo" >/dev/null
  assert_equals "$(git --git-dir "$full_remote" log -1 --pretty=%s)" "Add terminal commit message helper"
}

make_hook_repo() {
  local repo="$1"
  shift
  make_pr_repo "$repo" "$repo.git"
  "$ROOT/quill" init "$@" "$repo" >/dev/null
  git -C "$repo" add quill.json
  git -C "$repo" commit -qm "Add setup file"
}

hook_pr() {
  local repo="$1"
  shift
  QUILL_STDIN_CAPTURE="$TMP_ROOT/provider" GH_ARGS_CAPTURE="$TMP_ROOT/pr-created" \
    PATH="$(make_fake_bin)" "$ROOT/quill" pr "$@" "$repo"
}

assert_hook_blocked() {
  local repo="$1" message="$2" code=0
  shift 2
  hook_pr "$repo" "$@" > "$TMP_ROOT/stdout" 2> "$TMP_ROOT/stderr" || code=$?
  assert_equals "$code" 1
  assert_contains "$(<"$TMP_ROOT/stderr")" "$message"
  [[ ! -e "$TMP_ROOT/provider" ]] || fail "blocked hook called provider"
  [[ ! -e "$TMP_ROOT/pr-created" ]] || fail "blocked hook created PR"
}

test_pr_refused_lines_block_commits_and_draft_before_hook() {
  local repo="$TMP_ROOT/repo" draft
  make_hook_repo "$repo" --hook pre-pr "touch $TMP_ROOT/ran"
  bun -e 'const p=process.argv[1];const s=await Bun.file(p).json();s["refused-lines"]=["^forbidden:"];await Bun.write(p,JSON.stringify(s))' "$repo/quill.json"
  git -C "$repo" commit -qam "Add refused lines"
  "$ROOT/quill" approve "$repo"
  git -C "$repo" commit --allow-empty -qm "Bad commit" -m "FORBIDDEN: one"
  assert_hook_blocked "$repo" "FORBIDDEN: one" --base main --no-preview
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "refused commit ran hook"
  draft="$TMP_ROOT/draft"
  print -r -- $'From: feature\nInto: test/repo:main\n\nTitle\n\nBody' > "$draft"
  assert_hook_blocked "$repo" "FORBIDDEN: one" --create-from "$draft"
  git -C "$repo" reset --hard HEAD^
  print -r -- $'From: feature\nInto: test/repo:main\n\nTitle\n\nForbidden: draft' > "$draft"
  assert_hook_blocked "$repo" "Forbidden: draft" --create-from "$draft"
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "refused draft ran hook"
  hook_pr "$repo" --create-from "$draft" --no-hooks
  [[ -e "$TMP_ROOT/pr-created" ]] || fail "no-hooks did not bypass refused lines"
}

test_pr_refused_generated_text_and_missing_draft_base() {
  local repo="$TMP_ROOT/repo" draft="$TMP_ROOT/draft"
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"refused-lines":["^add terminal"]}' > "$repo/quill.json"
  local code=0
  hook_pr "$repo" --base main --prepare > "$TMP_ROOT/stdout" 2> "$TMP_ROOT/stderr" || code=$?
  assert_equals "$code" 1
  assert_contains "$(<"$TMP_ROOT/stderr")" "refuses these lines in the pull request text"
  [[ -e "$TMP_ROOT/provider" && ! -e "$TMP_ROOT/pr-created" && ! -e "$repo/.git/QUILL_PR_EDITMSG" ]] || fail "refused generated title reached draft or PR"
  rm "$TMP_ROOT/provider"
  print -r -- $'From: feature\nInto: test/repo:missing\n\nTitle\n\nBody' > "$draft"
  assert_hook_blocked "$repo" "Pull request blocked: missing has no local remote-tracking branch. Run git fetch first." --create-from "$draft"
}

test_pr_branch_names_block_before_fetch_and_allow_bypass() {
  local repo="$TMP_ROOT/repo" draft
  local -x GH_CALLS_CAPTURE="$TMP_ROOT/gh-calls" CODEX_CALLS="$TMP_ROOT/provider-calls"
  make_hook_repo "$repo" --hook pre-pr "touch $TMP_ROOT/ran"
  bun -e 'const p=process.argv[1];const s=await Bun.file(p).json();s["branch-names"]=["feature/.+"];await Bun.write(p,JSON.stringify(s))' "$repo/quill.json"
  git -C "$repo" commit -qam "Add branch names"
  "$ROOT/quill" approve "$repo"
  assert_hook_blocked "$repo" "Branch name blocked: feature" --base main --no-preview
  assert_not_contains "$(<"$TMP_ROOT/stdout")" "Fetching"
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "blocked name ran hook"
  draft="$TMP_ROOT/draft"
  print -r -- $'From: feature\nInto: test/repo:main\n\nTitle\n\nBody' > "$draft"
  assert_hook_blocked "$repo" "Branch name blocked: feature" --create-from "$draft"
  [[ ! -s "$GH_CALLS_CAPTURE" && ! -s "$CODEX_CALLS" ]] || fail "refused branch called provider or gh"
  hook_pr "$repo" --create-from "$draft" --any-name
  [[ -e "$TMP_ROOT/ran" && -e "$TMP_ROOT/pr-created" ]] || fail "bypass did not run hook and create PR"
}

test_pr_branch_names_block_prepare_before_provider_and_gh() {
  local repo="$TMP_ROOT/repo"
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"branch-names":["issue/.+"]}' > "$repo/quill.json"
  local -x GH_CALLS_CAPTURE="$TMP_ROOT/gh-calls" CODEX_CALLS="$TMP_ROOT/provider-calls"
  assert_hook_blocked "$repo" "Branch name blocked: feature" --base main --prepare
  [[ ! -s "$GH_CALLS_CAPTURE" && ! -s "$CODEX_CALLS" ]] || fail "refused name called provider or gh"
  [[ ! -e "$repo/.git/QUILL_PR_EDITMSG" ]] || fail "refused name wrote a draft"
}

test_pr_no_hooks_skips_branch_names() {
  local repo="$TMP_ROOT/repo"
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"branch-names":["issue/.+"]}' > "$repo/quill.json"
  hook_pr "$repo" --base main --no-preview --no-hooks
  [[ -s "$TMP_ROOT/pr-created" && -s "$TMP_ROOT/provider" ]] || fail "no-hooks did not bypass branch names"
}

test_pr_example_refused_patterns_reject_ai_trailers_case_insensitively() {
  local repo="$TMP_ROOT/repo" trailer
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"refused-lines":["^co-authored-by:.*(claude|codex|gemini)","^\\W*generated with"]}' > "$repo/quill.json"
  for trailer in 'Co-Authored-By: Claude <noreply@example.com>' 'cO-aUtHoReD-bY: cLaUdE <noreply@example.com>'; do
    git -C "$repo" commit --allow-empty -qm "Bad trailer" -m "$trailer"
    assert_hook_blocked "$repo" "$trailer" --base main --no-preview
    git -C "$repo" reset --hard HEAD^ >/dev/null
  done
}

test_pr_example_refused_patterns_accept_human_trailer() {
  local repo="$TMP_ROOT/repo"
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"refused-lines":["^co-authored-by:.*(claude|codex|gemini)","^\\W*generated with"]}' > "$repo/quill.json"
  git -C "$repo" commit --allow-empty -qm "Human collaboration" -m 'Co-Authored-By: Jane Smith <jane@example.com>'
  hook_pr "$repo" --base main --no-preview
  [[ -s "$TMP_ROOT/pr-created" ]] || fail "human trailer prevented PR creation"
}

test_init_preserves_branch_names() {
  local repo="$TMP_ROOT/init"
  git init -q "$repo"
  print -r -- '{"branch-names":["issue/[a-z]+"],"refused-lines":["^forbidden:"]}' > "$repo/quill.json"
  cp "$repo/quill.json" "$TMP_ROOT/original"
  "$ROOT/quill" init "$repo"
  cmp "$repo/quill.json" "$TMP_ROOT/original"
  "$ROOT/quill" init --hook pre-pr first "$repo"
  assert_equals "$(bun -e 'console.log((await Bun.file(process.argv[1]).json())["branch-names"][0])' "$repo/quill.json")" 'issue/[a-z]+'
  assert_equals "$(bun -e 'console.log((await Bun.file(process.argv[1]).json())["refused-lines"][0])' "$repo/quill.json")" '^forbidden:'
}

test_pr_unapproved_hook_blocks_before_fetch() {
  local repo="$TMP_ROOT/repo" command="touch $TMP_ROOT/ran"
  make_hook_repo "$repo" --hook pre-pr "$command"
  assert_hook_blocked "$repo" "Pull request blocked: pre-pr is not approved in this clone. Review these commands, then run quill approve:" --base main --no-preview
  assert_contains "$(<"$TMP_ROOT/stderr")" "$command"
  assert_not_contains "$(<"$TMP_ROOT/stdout")" "Fetching"
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "unapproved command ran"
}

test_pr_changed_hook_needs_new_approval() {
  local repo="$TMP_ROOT/repo" command="touch $TMP_ROOT/ran"
  make_hook_repo "$repo" --hook pre-pr "$command"
  "$ROOT/quill" approve "$repo" </dev/null
  print -r -- "{\"hooks\":{\"pre-pr\":[\"$command \"]}}" > "$repo/quill.json"
  git -C "$repo" commit -qam "Change hook text"
  assert_hook_blocked "$repo" "pre-pr is not approved" --base main --no-preview
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "changed command ran"
}

test_pr_added_hook_blocks_all_commands() {
  local repo="$TMP_ROOT/repo" first="touch $TMP_ROOT/first" second="touch $TMP_ROOT/second"
  make_hook_repo "$repo" --hook pre-pr "$first"
  "$ROOT/quill" approve "$repo" </dev/null
  "$ROOT/quill" init --hook pre-pr "$second" "$repo" >/dev/null
  git -C "$repo" commit -qam "Add second command"
  assert_hook_blocked "$repo" "pre-pr is not approved" --base main --no-preview
  assert_contains "$(<"$TMP_ROOT/stderr")" "$second"
  assert_not_contains "$(<"$TMP_ROOT/stderr")" "$first"
  [[ ! -e "$TMP_ROOT/first" && ! -e "$TMP_ROOT/second" ]] || fail "a command ran before all approvals"
}

test_pr_ignores_nonlocal_approval() {
  local repo="$TMP_ROOT/repo" command="touch $TMP_ROOT/ran"
  make_hook_repo "$repo" --hook pre-pr "$command"
  git config --global --add quill.approved-pre-pr "$command"
  assert_hook_blocked "$repo" "pre-pr is not approved" --base main --no-preview
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "global config authorized hook"
}

test_approve_refuses_invalid_setup_before_recording_any_commands() {
  local repo="$TMP_ROOT/repo" code=0 output
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"hooks":{"pre-pr":["echo safe","echo\u202e"]}}' > "$repo/quill.json"
  output=$("$ROOT/quill" approve "$repo" </dev/null 2>&1) || code=$?
  assert_equals "$code" 1
  assert_contains "$output" "control or invisible"
  if git -C "$repo" config --local --get-all quill.approved-pre-pr; then
    fail "approval was written for an invalid setup file"
  fi
}

test_pr_approved_hook_runs_in_order_at_root() {
  local repo="$TMP_ROOT/repo" first="  pwd > $TMP_ROOT/ran  " second="! false && echo second >> $TMP_ROOT/ran"
  make_hook_repo "$repo" --hook pre-pr "$first" --hook pre-pr "$second"
  local output
  output=$("$ROOT/quill" approve "$repo" </dev/null)
  assert_contains "$output" "$first"
  assert_contains "$output" "$second"
  "$ROOT/quill" approve "$repo" </dev/null
  assert_equals "$(git -C "$repo" config --local --get-all quill.approved-pre-pr)" "$first"$'\n'"$second"
  hook_pr "$repo" --base main --no-preview
  assert_equals "$(<"$TMP_ROOT/ran")" "$(git -C "$repo" rev-parse --show-toplevel)"$'\nsecond'
  [[ -e "$TMP_ROOT/provider" && -e "$TMP_ROOT/pr-created" ]] || fail "passing hook did not create PR"
}

test_pr_hook_failure_shows_output_without_ai_or_pr() {
  local repo="$TMP_ROOT/repo" command="print hook-stdout; print -u2 hook-stderr; exit 42"
  make_hook_repo "$repo" --hook pre-pr "$command"
  "$ROOT/quill" approve "$repo" </dev/null
  assert_hook_blocked "$repo" "Pull request blocked: pre-pr failed (exit 42): $command" --base main --no-preview
  assert_contains "$(<"$TMP_ROOT/stdout")" "hook-stdout"
  assert_contains "$(<"$TMP_ROOT/stderr")" "hook-stderr"
}

test_pr_hook_missing_command_has_distinct_failure() {
  local repo="$TMP_ROOT/repo" command="quill-test-missing-command"
  make_hook_repo "$repo" --hook pre-pr "$command"
  "$ROOT/quill" approve "$repo" </dev/null
  assert_hook_blocked "$repo" "Pull request blocked: pre-pr command not found (exit 127): $command" --base main --no-preview
}

test_pr_hook_stops_at_first_failure() {
  local repo="$TMP_ROOT/repo"
  make_hook_repo "$repo" --hook pre-pr "exit 2" --hook pre-pr "touch $TMP_ROOT/second"
  "$ROOT/quill" approve "$repo" </dev/null
  assert_hook_blocked "$repo" "pre-pr failed (exit 2): exit 2" --base main --no-preview
  [[ ! -e "$TMP_ROOT/second" ]] || fail "second hook ran after first failed"
}

test_pr_hook_untracked_file_blocks_before_fetch() {
  local repo="$TMP_ROOT/repo"
  make_hook_repo "$repo" --hook pre-pr "touch $TMP_ROOT/ran"
  "$ROOT/quill" approve "$repo" </dev/null
  git -C "$repo" config status.showUntrackedFiles no
  touch "$repo/untracked file"
  assert_hook_blocked "$repo" "Pull request blocked: pre-pr needs a clean working tree. Commit or remove:" --base main --no-preview
  assert_contains "$(<"$TMP_ROOT/stderr")" "untracked file"
  assert_not_contains "$(<"$TMP_ROOT/stdout")" "Fetching"
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "hook ran on dirty tree"
}

test_pr_hook_ignores_ignored_files() {
  local repo="$TMP_ROOT/repo"
  make_hook_repo "$repo" --hook pre-pr "touch ignored"
  print -r -- ignored >> "$repo/.git/info/exclude"
  touch "$repo/ignored"
  "$ROOT/quill" approve "$repo" </dev/null
  hook_pr "$repo" --base main --no-preview
  [[ -e "$TMP_ROOT/pr-created" ]] || fail "ignored file blocked PR"
}

test_pr_hook_reads_stdin() {
  local repo="$TMP_ROOT/repo"
  make_hook_repo "$repo" --hook pre-pr "cat > $TMP_ROOT/input"
  "$ROOT/quill" approve "$repo" </dev/null
  print -r -- "input to hook" | hook_pr "$repo" --base main --no-preview
  assert_equals "$(<"$TMP_ROOT/input")" "input to hook"
  [[ -e "$TMP_ROOT/pr-created" ]] || fail "hook stdin blocked PR"
}

test_pr_empty_or_missing_hook_allows_dirty_tree() {
  local repo="$TMP_ROOT/repo" data
  make_pr_repo "$repo" "$repo.git"
  for data in '{"hooks":{"pre-pr":[]}}' '{"hooks":{}}' '{}'; do
    print -r -- "$data" > "$repo/quill.json"
    hook_pr "$repo" --base main --no-preview
    [[ -e "$TMP_ROOT/pr-created" ]] || fail "empty or missing hook blocked PR"
    rm "$TMP_ROOT/pr-created"
  done
}

test_pr_hook_tree_change_blocks_pr() {
  local repo="$TMP_ROOT/repo"
  make_hook_repo "$repo" --hook pre-pr "echo changed > feature.txt"
  "$ROOT/quill" approve "$repo" </dev/null
  assert_hook_blocked "$repo" "Pull request blocked: pre-pr changed the working tree. Commit or discard:" --base main --no-preview
  assert_contains "$(<"$TMP_ROOT/stderr")" "feature.txt"
}

test_pr_hook_approval_is_shared_across_worktrees() {
  local repo="$TMP_ROOT/repo" linked="$TMP_ROOT/linked"
  make_hook_repo "$repo" --hook pre-pr "touch $TMP_ROOT/ran"
  git -C "$repo" worktree add -qb linked "$linked"
  "$ROOT/quill" approve "$repo" </dev/null
  hook_pr "$linked" --base main --no-preview
  [[ -e "$TMP_ROOT/ran" && -e "$TMP_ROOT/pr-created" ]] || fail "linked worktree could not use approval"
}

test_pr_hook_approval_does_not_travel_to_clone() {
  local repo="$TMP_ROOT/repo" clone="$TMP_ROOT/clone"
  make_hook_repo "$repo" --hook pre-pr "touch $TMP_ROOT/ran"
  "$ROOT/quill" approve "$repo" </dev/null
  git clone -q "$repo" "$clone"
  assert_hook_blocked "$clone" "pre-pr is not approved" --base main --no-preview
  [[ ! -e "$TMP_ROOT/ran" ]] || fail "source clone's approval authorized hook"
}

test_pr_hook_approvals_accumulate_across_worktrees() {
  local repo="$TMP_ROOT/repo" linked="$TMP_ROOT/linked" first="touch $TMP_ROOT/first" second="touch $TMP_ROOT/second"
  make_hook_repo "$repo" --hook pre-pr "$first"
  git -C "$repo" worktree add -qb linked "$linked"
  print -r -- "{\"hooks\":{\"pre-pr\":[\"$second\"]}}" > "$linked/quill.json"
  git -C "$linked" commit -qam "Change hook"
  "$ROOT/quill" approve "$repo" </dev/null
  "$ROOT/quill" approve "$linked" </dev/null
  hook_pr "$repo" --base main --no-preview
  [[ -e "$TMP_ROOT/first" && -e "$TMP_ROOT/pr-created" ]] || fail "first approval lost"
  rm "$TMP_ROOT/pr-created"
  hook_pr "$linked" --base main --no-preview
  [[ -e "$TMP_ROOT/second" && -e "$TMP_ROOT/pr-created" ]] || fail "second approval lost"
}

test_pr_prepare_runs_hook_and_keeps_path_last() {
  local repo="$TMP_ROOT/repo" output
  make_hook_repo "$repo" --hook pre-pr "echo hook-output; touch $TMP_ROOT/ran"
  "$ROOT/quill" approve "$repo" </dev/null
  output=$(hook_pr "$repo" --base main --prepare)
  assert_contains "$output" "hook-output"
  assert_equals "${output##*$'\n'}" "$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  [[ -e "$TMP_ROOT/ran" && -e "$TMP_ROOT/provider" && ! -e "$TMP_ROOT/pr-created" ]] || fail "prepare hook contract failed"
}

test_pr_create_from_runs_hook_again_and_blocks_failure() {
  local repo="$TMP_ROOT/repo" draft
  make_hook_repo "$repo" --hook pre-pr "echo hook >> $TMP_ROOT/runs; test ! -f fail"
  "$ROOT/quill" approve "$repo" </dev/null
  hook_pr "$repo" --base main --prepare
  draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  rm "$TMP_ROOT/provider"
  touch "$repo/fail"
  git -C "$repo" add fail
  git -C "$repo" commit -qm "Break check"
  assert_hook_blocked "$repo" "pre-pr failed (exit 1)" --create-from "$draft"
  assert_equals "$(<"$TMP_ROOT/runs")" $'hook\nhook'
}

test_pr_no_hooks_skips_invalid_setup_for_every_form() {
  local repo="$TMP_ROOT/repo" output draft
  make_pr_repo "$repo" "$repo.git"
  print -r -- 'invalid' > "$repo/quill.json"
  output=$(hook_pr "$repo" --base main --no-preview --no-hooks)
  assert_contains "$output" "Skipping hooks: quill.json was not read."
  [[ -e "$TMP_ROOT/pr-created" ]] || fail "no-hooks blocked PR"
  rm "$TMP_ROOT/pr-created"
  output=$(hook_pr "$repo" --base main --prepare --no-hooks)
  assert_contains "$output" "Skipping hooks: quill.json was not read."
  draft="${output##*$'\n'}"
  output=$(hook_pr "$repo" --create-from "$draft" --no-hooks)
  assert_contains "$output" "Skipping hooks: quill.json was not read."
  [[ -e "$TMP_ROOT/pr-created" ]] || fail "no-hooks blocked reviewed PR"
}

test_pr_invalid_setup_fails_before_fetch() {
  local repo="$TMP_ROOT/repo"
  make_pr_repo "$repo" "$repo.git"
  print -r -- '{"hooks":{"pre-pr":["echo \u202e"]}}' > "$repo/quill.json"
  assert_hook_blocked "$repo" "control or invisible" --base main --no-preview
  assert_not_contains "$(<"$TMP_ROOT/stdout")" "Fetching"
}

test_pr_flow_uses_selected_base_and_generated_content() {
  local repo="$TMP_ROOT/pr-flow"
  local remote="$TMP_ROOT/pr-flow.git"
  make_pr_repo "$repo" "$remote"
  print -r -- "not committed" > "$repo/uncommitted.txt"

  local prompt_capture="$TMP_ROOT/pr-prompt.txt"
  local gh_args_capture="$TMP_ROOT/pr-gh-args.txt"
  local gh_body_capture="$TMP_ROOT/pr-gh-body.md"
  local output
  output="$(
    QUILL_STDIN_CAPTURE="$prompt_capture" \
      GH_ARGS_CAPTURE="$gh_args_capture" \
      GH_BODY_CAPTURE="$gh_body_capture" \
      GH_SIMULATE_PUSH=1 \
      GH_REPO_PATH="$repo" \
      PATH="$(make_fake_bin):$PATH" \
      "$ROOT/quill" pr --remote origin --base develop --no-preview "$repo"
  )"

  assert_not_contains "$output" "Select the pull request base branch"
  assert_contains "$output" "Creating pull request from feature into test/repo:develop"
  assert_contains "$output" "https://github.com/test/repo/pull/1"
  assert_not_contains "$output" "Generated pull request"

  local prompt
  prompt="$(<"$prompt_capture")"
  assert_contains "$prompt" "Generate a pull request title and description"
  assert_contains "$prompt" "Base branch: origin/develop"
  assert_contains "$prompt" "Head branch: feature"
  assert_contains "$prompt" "feature.txt"
  assert_not_contains "$prompt" "uncommitted.txt"

  local gh_args
  gh_args="$(<"$gh_args_capture")"
  assert_contains "$gh_args" "pr create"
  assert_contains "$gh_args" "--base develop"
  assert_contains "$gh_args" "--assignee @me"
  assert_contains "$gh_args" "--title Add terminal commit message helper"
  assert_contains "$(<"$gh_body_capture")" "Reads the current Git state"
  assert_equals "$(git --git-dir "$remote" rev-parse refs/heads/feature)" "$(git -C "$repo" rev-parse HEAD)"
}

test_pr_prompt_without_guidance() {
  local repo="$TMP_ROOT/pr-plain-prompt" capture="$TMP_ROOT/pr-plain-prompt.txt"
  make_pr_repo "$repo" "$TMP_ROOT/pr-plain-prompt.git"
  QUILL_STDIN_CAPTURE="$capture" PATH="$(make_fake_bin)" \
    "$ROOT/quill" pr --base develop --no-preview "$repo" >/dev/null
  assert_not_contains "$(<"$capture")" 'Exceed 5 bullets if it asks for more.'
  assert_not_contains "$(<"$capture")" 'Additional guidance from the user'
  assert_contains "$(<"$capture")" 'Do not write issue-closing keywords'
}

test_pr_closes_rejects_invalid_values() {
  local repo="$TMP_ROOT/closes_rejects_invalid_values" output invalid
  make_pr_repo "$repo" "$repo.git"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  for invalid in '4-11' '#3' three 0 03 '' ',3' '3,' '3,,4' -3 +3 '3,0'; do
    if output="$("$ROOT/quill" pr --closes "$invalid" /missing/repo 2>&1)"; then
      fail "expected --closes '$invalid' rejection"
    fi
    assert_contains "$output" '--closes'
    if [[ "$invalid" != *,* ]]; then assert_contains "$output" "$invalid"; fi
    [[ ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'invalid closes called provider'
  done
}

test_pr_agent_flags_require_values() {
  local repo="$TMP_ROOT/agent_flags_require_values" flag
  make_pr_repo "$repo" "$repo.git"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  for flag in --closes --prompt --create-from; do
    if "$ROOT/quill" pr "$flag" >/dev/null 2>&1; then fail "expected missing $flag rejection"; fi
  done
}

test_pr_agent_flags_require_pr_workflow() {
  local repo="$TMP_ROOT/agent_flags_require_pr_workflow" flag
  make_pr_repo "$repo" "$repo.git"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  for flag in --closes --prompt --create-from; do
    if "$ROOT/quill" "$flag" 3 "$repo" >/dev/null 2>&1; then fail "expected PR-only $flag rejection"; fi
  done
}

test_pr_prepare_writes_draft_with_closing_lines() {
  local repo="$TMP_ROOT/prepare_writes_draft_with_closing_lines" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local expected="$repo-expected"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  output="$("$ROOT/quill" pr --prepare --base develop --closes 3,4,3 "$repo")"
  draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  assert_equals "${output##*$'\n'}" "$draft"
  [[ ! -e "$GH_ARGS_CAPTURE" ]] || fail 'prepare created PR'
  cat > "$expected" <<'DRAFT'
From: feature
Into: test/repo:develop

Add terminal commit message helper

Reads the current Git state and drafts a focused commit message.
Keeps the actual commit behind an explicit terminal action.

Closes #3
Closes #4
Closes #3
DRAFT
  cmp "$draft" "$expected" || fail 'unexpected draft bytes'
}

test_pr_prompt_follows_output_requirements() {
  local repo="$TMP_ROOT/prompt_follows_output_requirements"
  make_pr_repo "$repo" "$repo.git"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  "$ROOT/quill" pr --prepare --base develop --prompt 'Explain the rollout; keep \n literal.' "$repo" >/dev/null
  python3 - "$QUILL_STDIN_CAPTURE" <<'PROMPT'
import sys
from pathlib import Path
prompt = Path(sys.argv[1]).read_text()
assert prompt.index('Requirements:') < prompt.index('Additional guidance from the user')
assert 'Explain the rollout; keep \\n literal.' in prompt
assert 'Do not write issue-closing keywords' in prompt
assert prompt.index('Exceed 5 bullets if it asks for more.') < prompt.index('Additional guidance from the user')
PROMPT
}

test_pr_prepare_overwrites_previous_draft() {
  local repo="$TMP_ROOT/prepare_overwrites_previous_draft"
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local expected="$repo-expected"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  "$ROOT/quill" pr --prepare --base develop --closes 3,4,3 "$repo" >/dev/null
  cp "$draft" "$expected"
  print -- stale > "$draft"
  "$ROOT/quill" pr --prepare --no-preview --base develop --closes 3,4,3 "$repo" >/dev/null
  cmp "$draft" "$expected" || fail 'prepare did not overwrite draft'
}

test_pr_no_preview_appends_closing_lines() {
  local repo="$TMP_ROOT/no_preview_appends_closing_lines"
  make_pr_repo "$repo" "$repo.git"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  "$ROOT/quill" pr --base develop --no-preview --closes 3,4 --prompt 'Mention context' "$repo" >/dev/null
  assert_equals "$(tail -3 "$GH_BODY_CAPTURE")" $'\nCloses #3\nCloses #4'
  assert_contains "$(<"$QUILL_STDIN_CAPTURE")" 'Mention context'
}

test_pr_create_from_preserves_reviewed_content_without_provider() {
  local repo="$TMP_ROOT/create_from_preserves_reviewed_content_without_provider"
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local expected="$repo-expected"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  # The draft alone determines the target, even with no remotes or usable config.
  git -C "$repo" remote remove origin
  python3 - "$draft" "$expected" <<'EDIT'
import sys
from pathlib import Path
body = b'  Reviewed body with `code` and \\slashes.\n\nTrailing blanks stay.\n\n\n'
Path(sys.argv[1]).write_bytes(b'From: feature\nInto: another/project:release/v1\n\nReviewed title\n\n' + body)
Path(sys.argv[2]).write_bytes(body)
EDIT
  local -x XDG_CONFIG_HOME="$TMP_ROOT/agent-config"
  mkdir -p "$XDG_CONFIG_HOME/quillmit"
  print -- 'exit 98' > "$XDG_CONFIG_HOME/quillmit/quill.config"
  "$ROOT/quill" pr --create-from "$draft" --no-assignment "$repo" >/dev/null
  cmp "$GH_BODY_CAPTURE" "$expected" || fail 'reviewed body bytes changed'
  assert_contains "$(<"$GH_ARGS_CAPTURE")" '--repo another/project --base release/v1'
  assert_contains "$(<"$GH_ARGS_CAPTURE")" '--title Reviewed title'
  assert_not_contains "$(<"$GH_ARGS_CAPTURE")" '--assignee'
  [[ ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'create-from called provider'
}

test_pr_create_from_respects_assignment() {
  local repo="$TMP_ROOT/create_from_respects_assignment"
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:develop\n\nReviewed title\n\nReviewed body\n' > "$draft"
  "$ROOT/quill" pr --create-from "$draft" --no-assignment "$repo" >/dev/null
  assert_not_contains "$(<"$GH_ARGS_CAPTURE")" '--assignee'
  "$ROOT/quill" pr --create-from "$draft" "$repo" >/dev/null
  assert_contains "$(<"$GH_ARGS_CAPTURE")" '--assignee @me'
}

test_pr_create_from_rejects_conflicting_flags() {
  local repo="$TMP_ROOT/create_from_rejects_conflicting_flags" output flag
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:develop\n\nReviewed title\n\nReviewed body\n' > "$draft"
  for flag in --base --remote --closes --prompt --provider --config --model --reasoning --fast; do
    if output="$("$ROOT/quill" pr --create-from "$draft" "$flag" 3 "$repo" 2>&1)"; then fail "accepted create-from $flag"; fi
    assert_contains "$output" '--create-from'
  done
  for flag in --prepare --no-preview --codex --claude --gemini --verbose --which --unknown; do
    if output="$("$ROOT/quill" pr "$flag" --create-from "$draft" "$repo" 2>&1)"; then fail "accepted create-from $flag"; fi
    assert_contains "$output" '--create-from'
  done
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_branch_mismatch() {
  local repo="$TMP_ROOT/create_from_rejects_branch_mismatch" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:develop\n\nReviewed title\n\nReviewed body\n' > "$draft"
  git -C "$repo" switch -q main
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted branch mismatch'; fi
  assert_contains "$output" "From branch check failed: draft is for 'feature', current branch is 'main'."
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_detached_head() {
  local repo="$TMP_ROOT/create_from_rejects_detached_head" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:develop\n\nReviewed title\n\nReviewed body\n' > "$draft"
  git -C "$repo" checkout -q --detach
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted detached HEAD'; fi
  assert_contains "$output" 'From branch'
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_invalid_target() {
  local repo="$TMP_ROOT/create_from_rejects_invalid_target" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: broken\n\nTitle\n\nBody\n' > "$draft"
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted invalid target'; fi
  assert_contains "$output" 'target'
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_invalid_title() {
  local repo="$TMP_ROOT/create_from_rejects_invalid_title" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:main\n\n' > "$draft"
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted invalid title'; fi
  assert_contains "$output" 'title'
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_invalid_body() {
  local repo="$TMP_ROOT/create_from_rejects_invalid_body" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:main\n\nTitle\n\n  \n' > "$draft"
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted invalid body'; fi
  assert_contains "$output" 'body'
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_create_from_rejects_invalid_separator() {
  local repo="$TMP_ROOT/create_from_rejects_invalid_separator" output
  make_pr_repo "$repo" "$repo.git"
  local draft="$(git -C "$repo" rev-parse --path-format=absolute --git-path QUILL_PR_EDITMSG)"
  local -x PATH="$(make_fake_bin)"
  local -x QUILL_STDIN_CAPTURE="$repo-prompt"
  local -x GH_ARGS_CAPTURE="$repo-gh-args"
  local -x GH_BODY_CAPTURE="$repo-gh-body"
  local -x XDG_CACHE_HOME="$repo-cache"
  printf 'From: feature\nInto: test/repo:main\nTitle\n\nBody\n' > "$draft"
  if output="$("$ROOT/quill" pr --create-from "$draft" "$repo" 2>&1)"; then fail 'accepted invalid separator'; fi
  assert_contains "$output" 'separator'
  [[ ! -e "$GH_ARGS_CAPTURE" && ! -e "$QUILL_STDIN_CAPTURE" ]] || fail 'refusal called gh or provider'
}

test_pr_rejects_commit_workflow_flags() {
  local repo="$TMP_ROOT/pr-invalid"
  git init -q "$repo"
  local output_file="$TMP_ROOT/pr-invalid-output.txt"

  local flag
  for flag in -c --commit --copy --quit --add --push --full; do
    if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" pr "$flag" "$repo" > "$output_file" 2>&1; then
      fail "expected quill pr to reject $flag"
    fi
    assert_contains "$(<"$output_file")" "Commit workflow flags cannot be combined with quill pr."
    assert_not_contains "$(<"$output_file")" "Generating"
  done
}

test_push_does_not_run_when_commit_has_no_staged_changes() {
  local repo="$TMP_ROOT/push-no-staged"
  local remote="$TMP_ROOT/push-no-staged.git"
  make_dirty_repo_with_remote "$repo" "$remote"
  local output_file="$TMP_ROOT/push-no-staged-output.txt"

  if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --commit --push "$repo" > "$output_file" 2>&1; then
    fail "expected commit push to fail without staged changes"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "No staged changes to commit."
  assert_not_contains "$output" "Push failed. Commit remains local."
  if git --git-dir "$remote" rev-parse --verify HEAD >/dev/null 2>&1; then
    fail "expected remote to remain without commits"
  fi
}

test_push_failure_leaves_local_commit() {
  local repo="$TMP_ROOT/push-failure"
  local remote="$TMP_ROOT/push-failure.git"
  make_dirty_repo_with_remote "$repo" "$remote"
  git -C "$repo" add file.txt
  rm -rf "$remote"
  local output_file="$TMP_ROOT/push-failure-output.txt"

  if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --commit --push "$repo" > "$output_file" 2>&1; then
    fail "expected push failure to return nonzero"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "Push failed. Commit remains local."
  assert_equals "$(git -C "$repo" log -1 --pretty=%s)" "Add terminal commit message helper"
  [[ -z "$(git -C "$repo" status --short)" ]] || fail "expected local commit to remain clean"
}

test_push_rejects_non_commit_modes_before_generation() {
  local repo="$TMP_ROOT/push-invalid-copy"
  make_dirty_repo "$repo"
  local output_file="$TMP_ROOT/push-invalid-copy-output.txt"

  if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --copy --push "$repo" > "$output_file" 2>&1; then
    fail "expected --copy --push to fail"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "--push cannot be combined with --copy"
  assert_not_contains "$output" "Generating commit message"
  assert_not_contains "$output" "Add terminal commit message helper"
}

test_full_rejects_non_commit_modes_regardless_of_order() {
  local repo="$TMP_ROOT/full-invalid-quit"
  make_dirty_repo "$repo"
  local output_file="$TMP_ROOT/full-invalid-quit-output.txt"

  if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --full --quit "$repo" > "$output_file" 2>&1; then
    fail "expected --full --quit to fail"
  fi

  local output
  output="$(<"$output_file")"
  assert_contains "$output" "--full cannot be combined with --quit"
  assert_not_contains "$output" "Generating commit message"
  assert_not_contains "$output" "Add terminal commit message helper"

  output_file="$TMP_ROOT/full-invalid-prepare-output.txt"
  if PATH="$(make_fake_bin):$PATH" "$ROOT/quill" --prepare --full "$repo" > "$output_file" 2>&1; then
    fail "expected --prepare --full to fail"
  fi

  output="$(<"$output_file")"
  assert_contains "$output" "--full cannot be combined with --prepare"
  assert_not_contains "$output" "Generating commit message"
  assert_not_contains "$output" "Add terminal commit message helper"
}

test_readme_documents_push_and_full_flags() {
  local readme
  readme="$(<"$ROOT/README.md")"

  assert_contains "$readme" "quill --commit --push"
  assert_contains "$readme" "quill --add --commit --push"
  assert_contains "$readme" "quill --full"
  assert_contains "$readme" "quill -c -p"
  assert_contains "$readme" "quill -f"
  assert_contains "$readme" "quill pr"
  assert_contains "$readme" "Push failures leave the local commit in place."
}

# Exercise dependency packaging without downloading or trusting a host fzf.
make_install_source() {
  local source="$1"
  mkdir -p "$source/scripts" "$source/third-party" "$source/fake-bin" "$source/archive"
  cp "$ROOT/quill" "$ROOT/quill.config" "$ROOT/QUILLMIT.md" "$ROOT/VERSION" "$ROOT/install" "$source/"
  cp -R "$ROOT/scripts/worktree" "$source/scripts/"
  cp "$ROOT/scripts/setup-deps" "$ROOT"/scripts/{filter-diff,run-provider,provider-reset,parse-pr-draft,issue,setup-file}.ts "$source/scripts/"
  cp "$ROOT/third-party/fzf.LICENSE" "$source/third-party/"
  print -rl -- '#!/bin/sh' 'echo fixture-fzf' > "$source/archive/fzf"
  chmod +x "$source/archive/fzf"
  tar -czf "$source/fzf.tar.gz" -C "$source/archive" fzf
  local checksum="$(shasum -a 256 "$source/fzf.tar.gz")"
  {
    print -- 'version 0.74.3'
    local target
    for target in darwin_arm64 darwin_amd64 linux_arm64 linux_amd64; do
      print -- "${checksum%% *}  fzf-0.74.3-$target.tar.gz"
    done
  } > "$source/third-party/fzf.lock"
  cat > "$source/fake-bin/curl" <<'SCRIPT'
#!/bin/zsh
set -eu
while [[ $# -gt 0 ]]; do
  if [[ "$1" == --output ]]; then cp "${0:A:h:h}/fzf.tar.gz" "$2"; exit 0; fi
  shift
done
exit 1
SCRIPT
  chmod +x "$source/fake-bin/curl"
}

test_install_land_flag_conflict_is_write_free() {
  local source="$TMP_ROOT/land-conflict-source" target="$TMP_ROOT/land-conflict-target"
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  if "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --land-rule --no-auto-mode-cleanup >/dev/null 2>&1; then
    fail 'conflicting land and allowance flags succeeded'
  fi
  [[ ! -e "$target" ]] || fail 'conflicting land flags caused writes'
  if "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --land-rule --no-land-rule >/dev/null 2>&1; then
    fail 'conflicting land flags succeeded'
  fi
  [[ ! -e "$target" ]] || fail 'conflicting land flags caused writes'
  mkdir -p "$HOME/.claude"
  : > "$HOME/.claude/CLAUDE.md"
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --auto-mode-cleanup --land-rule >/dev/null 2>&1 || fail 'explicit land consent failed'
  grep -Fq 'Bash(quill worktree land *)' "$HOME/.claude/settings.json" || fail 'land consent did not add rule'
}

test_install_auto_mode_cleanup_allowance() {
  local source="$TMP_ROOT/auto-source" target="$TMP_ROOT/auto-target"
  make_install_source "$source"
  python3 - "$source" "$target" <<'PYTEST'
import errno, json, os, pathlib, pty, select, shutil, subprocess, sys
source, target = map(pathlib.Path, sys.argv[1:])
home = target / 'home'
home.mkdir(parents=True)
settings = home / '.claude' / 'settings.json'
preference = target / 'packages' / 'auto-mode-cleanup-disabled'
env = dict(os.environ, HOME=str(home), CODEX_HOME=str(target / 'codex'), PATH=str(source / 'fake-bin') + ':' + os.environ['PATH'])
base = [str(source / 'install'), '--bin-dir', str(target / 'bin'), '--install-root', str(target / 'packages')]
prefix = 'Quillmit worktree cleanup is allowed:'
old_worktree_rules = [
    'Bash(quill worktree create)', 'Bash(quill worktree create *)',
    'Bash(quill worktree remove)', 'Bash(quill worktree remove *)',
    'Bash(quill worktree sweep)', 'Bash(quill worktree sweep *)',
]
rules = ['Bash(quill -c)', 'Bash(quill -a -c)'] + old_worktree_rules + [
    'Bash(quill worktree start)', 'Bash(quill worktree start *)',
    'Bash(quill issue tree)', 'Bash(quill issue tree *)',
]
legacy_rules = ['Bash(quill worktree land)', 'Bash(quill worktree land *)']
pull_disclosure = ('The existing sweep permission also allows quill worktree sweep --pull,'
                   ' which fast-forwards the main checkout before retiring branches and runs repository hooks.')
prompt = ('Add the auto mode entry and permission rules for quill -c, quill -a -c, quill worktree start, create, remove and sweep, and quill issue tree to ~/.claude/settings.json? Start can name or rename an unpushed worktree branch. '
          + pull_disclosure + ' Remove and sweep may be given --discard-ignored. This deletes ignored files, including .env and nested Git repositories. A nested repository with a configured remote and unpushed or uncommitted work blocks removal. [y/N]')
entry = (prefix + " run quill worktree remove or sweep with --discard-ignored. This deletes ignored files, including .env and nested Git repositories. A nested repository with a configured remote and unpushed or uncommitted work blocks removal. Quill refuses to remove a worktree with pending changes or to delete an unmerged branch. " + pull_disclosure)
def run(*args, reply=None, extra=None, on_prompt=None):
    e = dict(env, **(extra or {}))
    if reply is None:
        p = subprocess.run(base + list(args), input='', text=True, capture_output=True, env=e)
        return p.returncode, p.stdout + p.stderr
    master, slave = pty.openpty()
    p = subprocess.Popen(base + list(args), stdin=slave, stdout=slave, stderr=slave, env=e)
    os.close(slave)
    output = b''
    sent = 0
    replies = reply if isinstance(reply, list) else [reply]
    try:
        while True:
            ready, _, _ = select.select([master], [], [], 10)
            if not ready:
                raise AssertionError('installer stalled on terminal')
            try: chunk = os.read(master, 4096)
            except OSError as error:
                if error.errno == errno.EIO: break
                raise
            if not chunk: break
            output += chunk
            if output.count(b'[y/N]') > sent and sent >= len(replies):
                raise AssertionError('unexpected prompt: ' + output.decode())
            if output.count(b'[y/N]') > sent:
                if on_prompt and not sent: on_prompt()
                answer = replies[sent]
                os.write(master, b'\x04' if answer == 'EOF' else answer.encode() + b'\n'); sent += 1
        return p.wait(), output.decode()
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        os.close(master)
def write(value):
    settings.parent.mkdir(parents=True, exist_ok=True)
    settings.write_text(json.dumps(value))
def read(): return json.loads(settings.read_text())
def ok(*args, **kwargs):
    code, output = run(*args, **kwargs)
    assert code == 0, output
    return output
# Flags conflict before any writes, in either order, and are documented.
for flags in [('--auto-mode-cleanup', '--no-auto-mode-cleanup'), ('--no-auto-mode-cleanup', '--auto-mode-cleanup')]:
    code, _ = run(*flags)
    assert code != 0 and not target.joinpath('packages').exists()
# Missing Claude Code never prompts or changes settings or preferences.
for flags, reply in [((), 'y'), (('--auto-mode-cleanup',), None), (('--no-auto-mode-cleanup',), None)]:
    out = ok(*flags, reply=reply)
    assert '[y/N]' not in out and not settings.parent.exists() and not preference.exists()
    assert out.count('Claude Code was not found') == (1 if flags == ('--auto-mode-cleanup',) else 0)
# Start the remaining cases with an existing Claude directory.
settings.parent.mkdir()
(settings.parent / "CLAUDE.md").touch()
out = ok(reply='EOF')
assert prompt in out and not preference.exists() and not settings.exists()
(target / 'packages' / 'land-rule-disabled').touch()
# Ordinary unattended installation does not depend on Python; an explicit request warns and succeeds.
no_python_bin = target / 'no-python-bin'
no_python_bin.mkdir()
for name in ('zsh', 'dirname', 'tr', 'cp', 'mkdir', 'chmod', 'awk', 'uname', 'mktemp', 'shasum', 'sha256sum', 'tar', 'gzip', 'rm', 'mv', 'cmp', 'diff', 'cat', 'grep', 'readlink'):
    executable = shutil.which(name)
    if executable:
        (no_python_bin / name).symlink_to(executable)
(no_python_bin / 'curl').symlink_to(source / 'fake-bin' / 'curl')
no_python_env = dict(env, PATH=str(no_python_bin))
no_python_target = target / 'no-python'
no_python_base = [str(source / 'install'), '--bin-dir', str(no_python_target / 'bin'), '--install-root', str(no_python_target / 'packages')]
p = subprocess.run(no_python_base, input='', text=True, capture_output=True, env=no_python_env)
assert p.returncode == 0 and 'python3 is unavailable' not in p.stderr, p.stdout + p.stderr
p = subprocess.run(no_python_base + ['--auto-mode-cleanup'], input='', text=True, capture_output=True, env=no_python_env)
assert p.returncode == 0 and 'python3 is unavailable' in p.stderr, p.stdout + p.stderr
# Unattended refresh removes unmarked land rules and preserves partial grants.
old = prefix + ' old wording'
write({'other': 'sentinel-private-value', 'autoMode': {'allow': ['first', old, '$defaults', 'last']},
       'permissions': {'allow': ['before'] + old_worktree_rules + legacy_rules + ['after'], 'deny': ['keep']}})
out = ok()
assert 'sentinel-private-value' not in out
assert read()['autoMode']['allow'][1] == entry and read()['permissions']['allow'] == ['before'] + old_worktree_rules + ['after'] and not preference.exists()
# A previous approval updates in place without a prompt, preserving order and mode.
os.chmod(settings, 0o640)
out = ok(reply='n')
assert '[y/N]' not in out and 'sentinel-private-value' not in out
allow = read()['autoMode']['allow']
assert allow[0] == 'first' and allow[2:] == ['$defaults', 'last'] and allow[1] == entry and allow[1] != old
assert read()['permissions'] == {'allow': ['before'] + old_worktree_rules + ['after'], 'deny': ['keep']}
help_text = subprocess.check_output([str(source / 'install'), '--help'], text=True, env=env)
assert '--land-rule' in help_text and '--no-land-rule' in help_text
assert 'allowing land --verify to run any\ncommand without a prompt' in help_text
assert (
    '--auto-mode-cleanup adds the auto mode entry and permission rules for\n'
    'quill -c, quill -a -c, quill worktree start, create, remove and sweep, and\n'
    'quill issue tree.\n'
    'Start can name or rename an unpushed worktree branch.\n'
    'The existing sweep permission also allows quill worktree sweep --pull,\n'
    'which fast-forwards the main checkout before retiring branches and runs\n'
    'repository hooks.\n'
    '--no-auto-mode-cleanup removes both and the land rules, and remembers the opt-out.'
) in help_text
assert settings.stat().st_mode & 0o777 == 0o640
before = settings.read_bytes()
inode = settings.stat().st_ino
out = ok(reply='n')
assert '[y/N]' not in out and settings.read_bytes() == before and settings.stat().st_ino == inode
# Explicit decline removes all owned entries, remembers it, and preserves other settings.
write({'other': 7, 'autoMode': {'allow': ['first', old, '$defaults', old, 'last']}, 'permissions': {'allow': ['before'] + rules + [rules[0]] + legacy_rules + ['Bash(quill worktree create  *)', 'after'], 'deny': ['keep']}})
ok('--no-auto-mode-cleanup')
assert preference.exists() and read() == {'other': 7, 'autoMode': {'allow': ['first', '$defaults', 'last']}, 'permissions': {'allow': ['before', 'Bash(quill worktree create  *)', 'after'], 'deny': ['keep']}}
# A remembered no keeps its no-prompt/no-refresh behavior and narrows only by removing legacy land rules.
write({'other': 7, 'autoMode': {'allow': ['first', old, '$defaults', 'last']},
       'permissions': {'allow': ['before'] + rules + legacy_rules + ['after'], 'deny': ['keep']}})
out = ok(reply='y')
assert '[y/N]' not in out and read() == {'other': 7, 'autoMode': {'allow': ['first', old, '$defaults', 'last']}, 'permissions': {'allow': ['before'] + rules + ['after'], 'deny': ['keep']}}
assert preference.exists()
(source / 'VERSION').write_text('99.0.1\n')
out = ok(reply='y')
assert '[y/N]' not in out and preference.exists()
# Explicit approval preserves a nonempty custom list and clears the preference.
write({'other': 7, 'autoMode': {'allow': ['first']}, 'permissions': {'allow': ['user'] + legacy_rules, 'deny': ['keep']}})
ok('--auto-mode-cleanup')
allow = read()['autoMode']['allow']
assert not preference.exists() and len(allow) == 2 and allow[0] == 'first'
assert allow[1].startswith(prefix)
assert read()['permissions'] == {'allow': ['user'] + rules, 'deny': ['keep']}
# Existing rules retain their positions; only missing exact strings are appended.
write({'autoMode': {'allow': [allow[1]]}, 'permissions': {'allow': ['before', rules[3], 'middle', rules[2], 'after'] + legacy_rules, 'ask': ['keep']}})
ok('--auto-mode-cleanup')
assert read()['permissions'] == {'allow': ['before', rules[3], 'middle', rules[2], 'after'] + [r for r in rules if r not in (rules[3], rules[2])], 'ask': ['keep']}
before = settings.read_bytes(); inode = settings.stat().st_ino
ok(reply='n')
assert settings.read_bytes() == before and settings.stat().st_ino == inode
write({'autoMode': {'allow': []}})
ok('--auto-mode-cleanup')
assert read()['autoMode']['allow'][0] == '$defaults' and read()['autoMode']['allow'][1].startswith(prefix)
# Updating settings preserves unrelated JSON numbers without floating-point rounding.
settings.write_text('{"precise": 0.1234567890123456789, "negativeZero": -0, "exponent": 1.234567890123456789e+30}')
ok('--auto-mode-cleanup')
numbers = settings.read_text()
assert '0.1234567890123456789' in numbers and '-0' in numbers and '1.234567890123456789E+30' in numbers
# Invalid or wrong-shaped settings stay byte-for-byte intact and do not clear opt-out.
for bad in ['{sentinel-private-value', '[]', '{"autoMode": []}', '{"autoMode": {"allow": [1]}}', '{"permissions": []}', '{"permissions": {"allow": {}}}', '{"permissions": {"allow": [1]}}']:
    preference.touch(); settings.write_text(bad)
    out = ok('--auto-mode-cleanup')
    assert 'sentinel-private-value' not in out and 'Could not update Claude Code auto mode settings; existing settings were preserved.' in out
    assert settings.read_text() == bad and preference.exists()
# Explicit decline persists even when malformed or wrongly shaped settings cannot be processed.
for bad in ['{sentinel-private-value', '{"autoMode": []}']:
    preference.unlink(missing_ok=True); settings.write_text(bad)
    out = ok('--no-auto-mode-cleanup')
    assert preference.exists() and settings.read_text() == bad
    assert 'sentinel-private-value' not in out and 'Could not update Claude Code auto mode settings' in out
# Duplicate keys at any level are rejected without exposing or rewriting contents.
for bad in ['{"secret":"sentinel-private-value","secret":"second"}', '{"autoMode":{"allow":[],"allow":[]}}']:
    settings.write_text(bad); inode = settings.stat().st_ino
    out = ok('--auto-mode-cleanup')
    assert settings.read_text() == bad and settings.stat().st_ino == inode and preference.exists()
    assert 'sentinel-private-value' not in out and 'Could not update Claude Code auto mode settings' in out
# Malformed settings encountered interactively remain quiet and unchanged.
preference.unlink(missing_ok=True)
settings.write_text('{sentinel-private-value')
out = ok(reply='y')
assert 'Could not update Claude Code auto mode settings' not in out and 'sentinel-private-value' not in out
assert settings.read_text() == '{sentinel-private-value' and not preference.exists()
# A symlinked settings file and its target remain untouched.
settings.unlink()
target_settings = target / 'linked-settings.json'
target_settings.write_text('{"sentinel-private-value": true}')
settings.symlink_to(target_settings)
out = ok('--auto-mode-cleanup')
assert settings.is_symlink() and target_settings.read_text() == '{"sentinel-private-value": true}'
assert 'sentinel-private-value' not in out and 'Could not update Claude Code auto mode settings' in out
settings.unlink()
# An immediately symlinked Claude directory is also left untouched.
(settings.parent / 'CLAUDE.md').unlink()
(settings.parent / 'QUILLMIT.md').unlink()
settings.parent.rmdir()
linked_dir = target / 'linked-claude'
linked_dir.mkdir()
(linked_dir / 'CLAUDE.md').touch()
(linked_dir / 'settings.json').write_text('{"sentinel-private-value": true}')
settings.parent.symlink_to(linked_dir, target_is_directory=True)
out = ok('--auto-mode-cleanup')
assert settings.parent.is_symlink() and (linked_dir / 'settings.json').read_text() == '{"sentinel-private-value": true}'
assert 'sentinel-private-value' not in out and 'Could not update Claude Code auto mode settings' in out
settings.parent.unlink(); settings.parent.mkdir(); (settings.parent / "CLAUDE.md").touch()
# Unexpected helper failures are quiet, isolated, and do not interrupt installation.
fake_python = source / 'fake-bin' / 'python3'
fake_python.write_text('#!/bin/sh\nprintf "%s\\n" "$1" > "$PYTHON_FLAG_CAPTURE"\necho sentinel-private-diagnostic >&2\nexit 7\n')
fake_python.chmod(0o755)
flag_capture = target / 'python-flag'
out = ok('--auto-mode-cleanup', extra={'PYTHON_FLAG_CAPTURE': str(flag_capture)})
assert flag_capture.read_text().strip() == '-I'
assert out.count('Claude Code auto mode guidance skipped') == 1 and 'sentinel-private-diagnostic' not in out
assert 'is not on PATH' in out and 'Installed Quillmit ' in out and 'Installed quill launcher' in out
fake_python.unlink()
# A preference failure after successful settings processing is reported separately.
preference.unlink(missing_ok=True); preference.mkdir()
out = ok('--auto-mode-cleanup')
assert read()['autoMode']['allow'][1].startswith(prefix)
assert 'Could not update Claude Code auto mode preference' in out
assert 'existing settings were preserved' not in out
preference.rmdir()
# Default response remembers opt-out; preflight on a terminal does nothing.
settings.unlink(); preference.unlink(missing_ok=True)
out = ok(reply='', extra={'QUILLMIT_SKIP_AGENT_GUIDE': '1'})
assert '[y/N]' not in out and not settings.exists() and not preference.exists()
out = ok('--auto-mode-cleanup', '--land-rule', reply='', extra={'QUILLMIT_SKIP_AGENT_GUIDE': '1'})
assert '[y/N]' not in out and not settings.exists() and not preference.exists() and not (target / 'packages' / 'land-rule-enabled').exists()
out = ok(reply='EOF')
assert prompt in out and not preference.exists() and not settings.exists()
out = ok(reply='')
assert prompt in out and preference.exists() and not settings.exists()
# Prompt EOF with legacy settings preserves current grants and only removes the old land pair.
preference.unlink()
write({'other': 7, 'autoMode': {'allow': ['first']},
       'permissions': {'allow': ['before'] + rules + legacy_rules + ['after'], 'ask': ['keep']}})
out = ok(reply='EOF')
assert prompt in out and not preference.exists()
assert read() == {'other': 7, 'autoMode': {'allow': ['first']}, 'permissions': {'allow': ['before'] + rules + ['after'], 'ask': ['keep']}}
out = ok(reply='')
assert prompt in out and preference.exists()
assert read() == {'other': 7, 'autoMode': {'allow': ['first']}, 'permissions': {'allow': ['before', 'after'], 'ask': ['keep']}}
preference.unlink()
settings.unlink()
out = ok(reply='y')
assert '[y/N]' in out and read()['autoMode']['allow'][0] == '$defaults' and read()['permissions']['allow'] == rules
current = read()['autoMode']['allow'][1]
write({'autoMode': {'allow': ['before', current, 'middle', old, 'after']}})
ok('--auto-mode-cleanup')
assert read()['autoMode']['allow'] == ['before', current, 'middle', 'after']
write({'autoMode': {'allow': [current]}})
before = settings.read_bytes(); inode = settings.stat().st_ino
out = ok(reply='n')
assert '[y/N]' not in out and settings.read_bytes() == before and settings.stat().st_ino == inode
# Land consent is separate, remembered and removable without allowance.
land_yes = target / 'packages' / 'land-rule-enabled'
land_no = target / 'packages' / 'land-rule-disabled'
land_no.unlink(missing_ok=True); preference.unlink(missing_ok=True); settings.unlink()
out = ok(reply=['y', 'y'])
assert prompt in out and 'Also add a permission rule for quill worktree land? Land merges into the base branch, and its --verify option runs any command passed to it, without a prompt. [y/N]' in out
assert read()['permissions']['allow'] == rules + legacy_rules and land_yes.exists() and not land_no.exists()
settings_data = read(); settings_data['permissions']['allow'] = rules
write(settings_data)
os.utime(land_yes, (1000000000, 1000000000))
marker_stat = land_yes.stat()
out = ok()
assert (land_yes.stat().st_ino, land_yes.stat().st_mtime_ns) == (marker_stat.st_ino, marker_stat.st_mtime_ns)
assert '[y/N]' not in out and read()['permissions']['allow'] == rules + legacy_rules
before_settings = settings.read_bytes()
settings.write_text('{bad')
out = ok('--no-land-rule')
assert 'Could not update Claude Code auto mode settings' in out
assert settings.read_text() == '{bad' and land_yes.exists() and not land_no.exists()
settings.write_bytes(before_settings)
ok('--no-land-rule')
assert land_no.exists() and not land_yes.exists() and read()['permissions']['allow'] == rules
ok('--land-rule')
assert land_yes.exists() and not land_no.exists() and read()['permissions']['allow'] == rules + legacy_rules
ok('--no-auto-mode-cleanup')
assert not land_yes.exists() and read()['permissions']['allow'] == []
ok('--no-land-rule')
assert land_no.exists()
# A concurrent cleanup opt-out is not cleared by an inferred allowance.
land_yes.unlink(missing_ok=True); land_no.unlink(missing_ok=True); preference.unlink(missing_ok=True)
write({'autoMode': {'allow': [entry]}, 'permissions': {'allow': rules}})
out = ok(reply='EOF', on_prompt=preference.touch)
assert preference.exists()
preference.unlink()
# Cleanup re-opt-in cannot revive land consent left behind by a failed forget.
land_no.unlink(missing_ok=True); preference.touch(); land_yes.touch()
ok('--auto-mode-cleanup')
assert not preference.exists() and not land_yes.exists() and read()['permissions']['allow'] == rules
ok()
assert read()['permissions']['allow'] == rules
# If stale consent cannot be forgotten, retain the cleanup opt-out.
preference.touch(); land_yes.mkdir()
out = ok('--auto-mode-cleanup')
assert preference.exists() and land_yes.is_dir() and 'Could not update Claude Code auto mode preference' in out
ok()
assert preference.exists() and read()['permissions']['allow'] == rules
land_yes.rmdir(); preference.unlink()
preference.touch(); land_yes.touch()
ok('--auto-mode-cleanup', '--land-rule')
assert not preference.exists() and land_yes.exists() and read()['permissions']['allow'] == rules + legacy_rules
ok('--no-auto-mode-cleanup')
# Declining land keeps the allowance and records the separate no.
land_no.unlink(missing_ok=True); settings.unlink(); preference.unlink(missing_ok=True)
out = ok(reply=['y', 'n'])
assert land_no.exists() and not land_yes.exists() and read()['permissions']['allow'] == rules
out = ok(reply='y')
assert '[y/N]' not in out and read()['permissions']['allow'] == rules
# Declining the allowance never grants land, even when land was explicitly requested.
preference.unlink(missing_ok=True); land_no.unlink(missing_ok=True); settings.unlink()
out = ok('--land-rule', reply='n')
assert preference.exists() and not land_yes.exists() and not settings.exists()
preference.unlink(); out = ok('--land-rule', reply='y')
assert read()['permissions']['allow'] == rules + legacy_rules and land_yes.exists()
ok('--no-auto-mode-cleanup'); preference.unlink(); settings.unlink()
out = ok('--land-rule', reply='EOF')
assert not preference.exists() and not land_yes.exists() and not settings.exists()
# A remembered decline blocks an unattended or interactive land request before writes.
preference.touch(); before = (target / 'bin' / 'quill').read_bytes()
for response in (None, 'y'):
    code, out = run('--land-rule', reply=response)
    assert code != 0 and (target / 'bin' / 'quill').read_bytes() == before
preference.unlink()
# Preflight uses the same validated settings parser and leaves installation untouched.
for bad in ['{bad', '{"autoMode":{"allow":[],"allow":[]}}', '{"autoMode":{"allow":[1]}}']:
    settings.write_text(bad); inode = (target / 'bin' / 'quill').stat().st_ino
    code, out = run('--land-rule')
    assert code != 0 and settings.read_text() == bad and (target / 'bin' / 'quill').stat().st_ino == inode
settings.unlink()
linked = target / 'preflight-settings'; linked.write_text('{"autoMode":{"allow":["' + prefix + '"]}}')
settings.symlink_to(linked); inode = (target / 'bin' / 'quill').stat().st_ino
code, out = run('--land-rule')
assert code != 0 and settings.is_symlink() and (target / 'bin' / 'quill').stat().st_ino == inode
settings.unlink()
# A malformed settings file cannot retain remembered land consent after explicit no.
land_yes.touch(); settings.write_text('{bad')
ok('--no-auto-mode-cleanup')
assert not land_yes.exists() and settings.read_text() == '{bad'
preference.unlink()
# A prompted allowance decline forgets prior land consent.
settings.unlink(missing_ok=True); preference.unlink(missing_ok=True); land_no.unlink(missing_ok=True); land_yes.touch()
out = ok(reply='n')
assert preference.exists() and not land_yes.exists()
# A failed opt-out write must still forget prior land consent.
preference.unlink(); preference.symlink_to(target / 'missing-parent' / 'preference')
land_yes.touch(); settings.unlink(missing_ok=True)
out = ok(reply='n')
assert 'Could not update Claude Code auto mode preference' in out and not land_yes.exists()
preference.unlink()
# A remembered land no wins over a stale yes.
preference.unlink(missing_ok=True); land_yes.touch(); land_no.touch()
write({'autoMode': {'allow': [entry]}, 'permissions': {'allow': rules}})
ok()
assert read()['permissions']['allow'] == rules
ok('--land-rule')
assert read()['permissions']['allow'] == rules + legacy_rules and land_yes.exists() and not land_no.exists()
# Standalone land yes cannot ask when settings cannot be validated on a terminal.
land_yes.unlink(); settings.write_text('{bad'); before = (target / 'bin' / 'quill').stat().st_ino
code, out = run('--land-rule', reply='y')
assert code != 0 and settings.read_text() == '{bad' and (target / 'bin' / 'quill').stat().st_ino == before
settings.unlink(); preference.unlink(missing_ok=True); land_no.unlink(missing_ok=True)
# A symlink, missing instructions or missing Python cannot support a terminal prompt.
settings.symlink_to(linked)
code, out = run('--land-rule', reply='y')
assert code != 0 and settings.is_symlink()
settings.unlink(); (settings.parent / 'CLAUDE.md').unlink()
code, out = run('--land-rule', reply='y')
assert code != 0 and not settings.exists()
(settings.parent / 'CLAUDE.md').touch()
code, out = run('--land-rule', reply='y', extra={'PATH': str(no_python_bin)})
assert code != 0 and not settings.exists()
# A concurrent change while consent is pending is never overwritten.
settings.unlink(missing_ok=True)
out = ok(reply=['y', 'n'], on_prompt=lambda: settings.write_text('{"concurrent": true}'))
assert settings.read_text() == '{"concurrent": true}'
PYTEST
}

test_install_links_agent_guide_to_existing_global_instructions() {
  local source="$TMP_ROOT/guide-source" target="$TMP_ROOT/guide-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/relocated codex"
  local -x PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Keep my instructions.\n\nLiteral $HOME and \\slashes.\n' > "$HOME/.claude/CLAUDE.md"
  cp "$HOME/.claude/CLAUDE.md" "$target/expected"
  printf '\n@QUILLMIT.md\n' >> "$target/expected"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  cmp -s "$target/expected" "$HOME/.claude/CLAUDE.md" || fail 'installer changed user instructions'
  [[ -f "$HOME/.claude/QUILLMIT.md" ]] || fail 'missing Agent Guide'
  assert_contains "$output" "linked: $HOME/.claude/CLAUDE.md"
  assert_contains "$output" "skipped (file absent): $CODEX_HOME/AGENTS.md"
  [[ ! -e "$CODEX_HOME/AGENTS.md" && ! -e "$CODEX_HOME/QUILLMIT.md" && ! -e "$HOME/.codex" ]] || fail 'installer created unused agent configuration'
}

test_install_detects_agent_guide_links_with_trailing_whitespace() {
  local source="$TMP_ROOT/whitespace-source" target="$TMP_ROOT/whitespace-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex [custom]" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Before\n@QUILLMIT.md \t\nAfter without a newline' > "$HOME/.claude/CLAUDE.md"
  printf 'Before\r\n@QUILLMIT.md\r\nAfter\r\n' > "$CODEX_HOME/AGENTS.md"
  cp "$HOME/.claude/CLAUDE.md" "$target/expected-claude"
  printf 'Before\r\nQuillmit Agent Guide: read %s/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.\r\nAfter\r\n' "$CODEX_HOME" > "$target/expected-codex"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "refreshed: $HOME/.claude/CLAUDE.md"
  assert_contains "$output" "refreshed: $CODEX_HOME/AGENTS.md"
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'duplicated trailing-whitespace link'
  cmp -s "$target/expected-codex" "$CODEX_HOME/AGENTS.md" || { diff -u "$target/expected-codex" "$CODEX_HOME/AGENTS.md"; fail 'duplicated CRLF link'; }
}

test_install_preserves_user_agent_guide_pointers() {
  local source="$TMP_ROOT/pointer-source" target="$TMP_ROOT/pointer-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Before\r\nBefore committing: `~/.claude/QUILLMIT.md` \t\r\nAfter without a newline' > "$HOME/.claude/CLAUDE.md"
  printf 'Before\nRead `%s/QUILLMIT.md` before opening pull requests' "$CODEX_HOME" > "$CODEX_HOME/AGENTS.md"
  cp "$HOME/.claude/CLAUDE.md" "$target/expected-claude"
  cp "$CODEX_HOME/AGENTS.md" "$target/expected-codex"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "refreshed: $HOME/.claude/CLAUDE.md"
  assert_contains "$output" "refreshed: $CODEX_HOME/AGENTS.md"
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'installer changed Claude user pointer'
  cmp -s "$target/expected-codex" "$CODEX_HOME/AGENTS.md" || fail 'installer changed Codex user pointer'
}

test_install_refreshes_agent_guide_with_user_pointers() {
  local source="$TMP_ROOT/pointer-refresh-source" target="$TMP_ROOT/pointer-refresh-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  print -- 'Read QUILLMIT.md before committing.' > "$HOME/.claude/CLAUDE.md"
  print -- 'Read QUILLMIT.md before committing.' > "$CODEX_HOME/AGENTS.md"
  print -- stale > "$HOME/.claude/QUILLMIT.md"
  print -- stale > "$CODEX_HOME/QUILLMIT.md"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  cmp -s "$source/QUILLMIT.md" "$HOME/.claude/QUILLMIT.md" || fail 'Claude guide was not refreshed'
  cmp -s "$source/QUILLMIT.md" "$CODEX_HOME/QUILLMIT.md" || fail 'Codex guide was not refreshed'
}

test_install_refreshes_owned_links_beside_user_pointers() {
  local source="$TMP_ROOT/mixed-pointer-source" target="$TMP_ROOT/mixed-pointer-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Read QUILLMIT.md before committing.\n@QUILLMIT.md\n' > "$HOME/.claude/CLAUDE.md"
  cp "$HOME/.claude/CLAUDE.md" "$target/expected-claude"
  printf 'Read QUILLMIT.md before committing.\nQuillmit Agent Guide: read stale\nRead QUILLMIT.md before opening PRs.\n@QUILLMIT.md\n' > "$CODEX_HOME/AGENTS.md"
  printf 'Read QUILLMIT.md before committing.\nQuillmit Agent Guide: read %s/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.\nRead QUILLMIT.md before opening PRs.\n' "$CODEX_HOME" > "$target/expected-codex"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'installer changed mixed Claude links'
  cmp -s "$target/expected-codex" "$CODEX_HOME/AGENTS.md" || fail 'installer did not refresh the first owned Codex link beside user pointers'
}

test_install_removes_owned_links_beside_user_pointers() {
  local source="$TMP_ROOT/remove-pointer-source" target="$TMP_ROOT/remove-pointer-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Read QUILLMIT.md before committing.\r\n@QUILLMIT.md\n' > "$HOME/.claude/CLAUDE.md"
  printf 'Quillmit Agent Guide: read stale\nRead QUILLMIT.md before committing.' > "$CODEX_HOME/AGENTS.md"
  printf 'Read QUILLMIT.md before committing.\r\n' > "$target/expected-claude"
  printf 'Read QUILLMIT.md before committing.' > "$target/expected-codex"
  print -- stale > "$HOME/.claude/QUILLMIT.md"
  print -- stale > "$CODEX_HOME/QUILLMIT.md"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --no-agent-guide 2>&1)" || fail "$output"
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'opt-out changed Claude user pointer'
  cmp -s "$target/expected-codex" "$CODEX_HOME/AGENTS.md" || fail 'opt-out changed Codex user pointer'
  [[ ! -e "$HOME/.claude/QUILLMIT.md" && ! -e "$CODEX_HOME/QUILLMIT.md" ]] || fail 'opt-out left an Agent Guide'
}

test_install_refreshes_agent_guide_without_rewriting_existing_links() {
  local source="$TMP_ROOT/refresh-source" target="$TMP_ROOT/refresh-target" output
  make_install_source "$source"
  local -x HOME="$target/home" PATH="$source/fake-bin:$PATH"
  local -x CODEX_HOME="$HOME/.codex"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Claude instructions without a final newline' > "$HOME/.claude/CLAUDE.md"
  printf 'Before\n@QUILLMIT.md\n\nAfter without a final newline' > "$CODEX_HOME/AGENTS.md"
  printf 'Before\nQuillmit Agent Guide: read %s/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.\n\nAfter without a final newline' "$CODEX_HOME" > "$target/expected-codex"
  printf 'Claude instructions without a final newline\n\n@QUILLMIT.md\n' > "$target/expected-claude"
  cat > "$target/expected-guide" <<'GUIDE'
# Quillmit Agent Guide

- Run `quill` alone per call.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude prompts because `Bash(quill -c)` is exact.
- Message only: `quill --prepare`.
- `--gemini` needs `agy`.
- After `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- `quill init --hook pre-pr "<cmd>"`. Ask user before `quill approve`.
- **Worktrees:** `quill worktree start [--kind K --topic T --from B]`. `--any-name` (user choice). `list`, `remove`, `land` (local). `sweep --pull` fast-forwards main checkout first. Failed pull sweeps nothing. `--discard-ignored` deletes ignored files, repos, `.env`. Dirty/unpushed clones block. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **Issues:** `quill issue tree <n>` shows blockers. `--ready` omits claims. `status <n,...> <name>` sets Status. `start <n>` claims, moves parents. `close <n> --cascade` closes finished parents. `quill issue --help`.

Bare `quill` needs TTY.
GUIDE
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null 2>&1
  print -- stale > "$CODEX_HOME/QUILLMIT.md"
  print -- stale > "$HOME/.claude/QUILLMIT.md"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  local instructions
  for instructions in "$HOME/.claude/CLAUDE.md" "$CODEX_HOME/AGENTS.md"; do
    assert_contains "$output" "refreshed: $instructions"
    cmp -s "$target/expected-guide" "${instructions:h}/QUILLMIT.md" || fail 'Agent Guide text differs from the spec'
  done
  cmp -s "$target/expected-codex" "$CODEX_HOME/AGENTS.md" || fail 'moved link changed user content'
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'reinstall duplicated the link'
  local version="$(<"$source/VERSION")"
  cmp -s "$target/expected-guide" "$target/packages/versions/$version/QUILLMIT.md" || fail 'guide missing from package'
  print -- changed >> "$source/QUILLMIT.md"
  if output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)"; then
    fail 'accepted changed Agent Guide bytes under the same version'
  fi
  assert_contains "$output" 'Bump VERSION before installing changed release bytes'
}

test_install_migrates_and_deduplicates_codex_read_lines() {
  local source="$TMP_ROOT/migrate-source" target="$TMP_ROOT/migrate-target"
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$CODEX_HOME"
  printf 'First\nQuillmit Agent Guide: read \nMiddle\n@/old/home/QUILLMIT.md \t\r\n@%s/QUILLMIT.md \t\r\n@QUILLMIT.md\nQuillmit Agent Guide: read stale\nLast\n' "$CODEX_HOME" > "$CODEX_HOME/AGENTS.md"
  printf 'First\nQuillmit Agent Guide: read %s/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.\nMiddle\n@/old/home/QUILLMIT.md \t\r\nLast\n' "$CODEX_HOME" > "$target/expected"
  local output
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)"
  assert_contains "$output" 'Claude Code:'
  assert_contains "$output" 'Codex:'
  cmp -s "$target/expected" "$CODEX_HOME/AGENTS.md" || fail 'Codex read line migration did not retain one line'
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --no-agent-guide >/dev/null 2>&1
  printf 'First\nMiddle\n@/old/home/QUILLMIT.md \t\r\nLast\n' > "$target/expected"
  cmp -s "$target/expected" "$CODEX_HOME/AGENTS.md" || fail 'Codex read line removal failed'
}

test_install_warns_about_codex_override_without_writing_it() {
  local source="$TMP_ROOT/override-source" target="$TMP_ROOT/override-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$CODEX_HOME"
  : > "$CODEX_HOME/AGENTS.md"
  printf 'Temporary instructions without a newline' > "$CODEX_HOME/AGENTS.override.md"
  cp "$CODEX_HOME/AGENTS.override.md" "$target/expected-override"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" 'Codex ignores AGENTS.md'
  assert_contains "$output" "$CODEX_HOME/AGENTS.override.md"
  cmp -s "$target/expected-override" "$CODEX_HOME/AGENTS.override.md" || fail 'installer changed the override'
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "refreshed: $CODEX_HOME/AGENTS.md"
  assert_contains "$output" 'Codex ignores AGENTS.md'
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --no-agent-guide 2>&1)" || fail "$output"
  assert_not_contains "$output" 'Codex ignores AGENTS.md'
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_not_contains "$output" 'Codex ignores AGENTS.md'
  cmp -s "$target/expected-override" "$CODEX_HOME/AGENTS.override.md" || fail 'opt-out changed the override'
  printf ' \t\n' > "$CODEX_HOME/AGENTS.override.md"
  cp "$CODEX_HOME/AGENTS.override.md" "$target/expected-override"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --agent-guide 2>&1)" || fail "$output"
  assert_not_contains "$output" 'Codex ignores AGENTS.md'
  cmp -s "$target/expected-override" "$CODEX_HOME/AGENTS.override.md" || fail 'installer changed the blank override'
  printf 'Temporary instructions' > "$CODEX_HOME/AGENTS.override.md"
  rm "$CODEX_HOME/AGENTS.md"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "skipped (file absent): $CODEX_HOME/AGENTS.md"
  assert_not_contains "$output" 'Codex ignores AGENTS.md'
}

test_install_remembers_agent_guide_opt_out_across_versions() {
  local source="$TMP_ROOT/opt-out-source" target="$TMP_ROOT/opt-out-target" output instructions
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  : > "$HOME/.claude/CLAUDE.md"
  : > "$CODEX_HOME/AGENTS.md"
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null 2>&1
  printf '\n@QUILLMIT.md\nTail without a newline' > "$HOME/.claude/CLAUDE.md"
  printf 'Keep\r\n@QUILLMIT.md \t\n @QUILLMIT.md\n\n@QUILLMIT.md\r\nAfter\\literal\n@QUILLMIT.md \t\r' > "$CODEX_HOME/AGENTS.md"
  printf '\n@/other/QUILLMIT.md \t\r\n@%s/QUILLMIT.md \t\r' "$CODEX_HOME" >> "$CODEX_HOME/AGENTS.md"
  printf 'Keep\r\n @QUILLMIT.md\n\nAfter\\literal\n@/other/QUILLMIT.md \t\r\n' > "$target/expected"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --no-agent-guide 2>&1)" || fail "$output"
  for instructions in "$HOME/.claude/CLAUDE.md" "$CODEX_HOME/AGENTS.md"; do
    assert_contains "$output" "removed: $instructions"
    [[ ! -e "${instructions:h}/QUILLMIT.md" ]] || fail 'opt-out left an Agent Guide'
  done
  cmp -s "$target/expected" "$CODEX_HOME/AGENTS.md" || fail 'opt-out did not remove only link lines'
  printf '\nTail without a newline' > "$target/expected-claude"
  cmp -s "$target/expected-claude" "$HOME/.claude/CLAUDE.md" || fail 'opt-out removed the separating blank line'
  # A new release must leave even user-restored links and guides alone.
  printf 'User-owned text without a newline' >> "$CODEX_HOME/AGENTS.md"
  cp "$CODEX_HOME/AGENTS.md" "$target/expected"
  print -- 'Keep while opted out' > "$CODEX_HOME/QUILLMIT.md"
  cp "$CODEX_HOME/QUILLMIT.md" "$target/expected-guide"
  print -- '99.0.0' > "$source/VERSION"
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "skipped (opted out): $CODEX_HOME/AGENTS.md"
  cmp -s "$target/expected" "$CODEX_HOME/AGENTS.md" || fail 'upgrade ignored remembered opt-out'
  cmp -s "$target/expected-guide" "$CODEX_HOME/QUILLMIT.md" || fail 'upgrade touched an opted-out guide'
  [[ ! -e "$HOME/.claude/QUILLMIT.md" ]] || fail 'upgrade re-linked an opted-out guide'
  output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --agent-guide 2>&1)" || fail "$output"
  assert_contains "$output" "refreshed: $CODEX_HOME/AGENTS.md"
  assert_contains "$output" "linked: $HOME/.claude/CLAUDE.md"
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null 2>&1
  for instructions in "$HOME/.claude/CLAUDE.md" "$CODEX_HOME/AGENTS.md"; do
    cmp -s "$source/QUILLMIT.md" "${instructions:h}/QUILLMIT.md" || fail 'opt-in failed to restore guide'
  done
  assert_equals "$(grep -Fxc '@QUILLMIT.md' "$HOME/.claude/CLAUDE.md")" 1
  cmp -s "$target/expected" "$CODEX_HOME/AGENTS.md" || fail 'opt-in changed user pointers'
}

test_install_rejects_conflicting_agent_guide_flags() {
  local source="$TMP_ROOT/conflict-source" target="$TMP_ROOT/conflict-target" output first second
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  for first second in --agent-guide --no-agent-guide --no-agent-guide --agent-guide; do
    if output="$("$source/install" --bin-dir "$target/bin" --install-root "$target/packages" "$first" "$second" 2>&1)"; then
      fail 'accepted conflicting Agent Guide flags'
    fi
    assert_contains "$output" 'mutually exclusive'
  done
  [[ ! -e "$target" ]] || fail 'conflicting flags caused installation writes'
}

test_install_can_skip_agent_files_without_changing_remembered_preference() {
  local source="$TMP_ROOT/skip-source" target="$TMP_ROOT/skip-target" output
  make_install_source "$source"
  local -x HOME="$target/home" CODEX_HOME="$target/codex" PATH="$source/fake-bin:$PATH"
  mkdir -p "$HOME/.claude" "$CODEX_HOME"
  printf 'Leave instructions alone' > "$CODEX_HOME/AGENTS.md"
  print -- 'Leave guide alone' > "$CODEX_HOME/QUILLMIT.md"
  cp "$CODEX_HOME/AGENTS.md" "$target/expected-instructions"
  cp "$CODEX_HOME/QUILLMIT.md" "$target/expected-guide"
  output="$(QUILLMIT_SKIP_AGENT_GUIDE=1 "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" 2>&1)" || fail "$output"
  assert_contains "$output" "skipped (this run): $CODEX_HOME/AGENTS.md"
  cmp -s "$target/expected-instructions" "$CODEX_HOME/AGENTS.md" || fail 'check install touched instructions'
  cmp -s "$target/expected-guide" "$CODEX_HOME/QUILLMIT.md" || fail 'check install touched guide'
  [[ ! -e "$HOME/.claude/CLAUDE.md" && ! -e "$HOME/.claude/QUILLMIT.md" ]] || fail 'check install created agent files'
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null 2>&1
  grep -Fxq "Quillmit Agent Guide: read $CODEX_HOME/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees." "$CODEX_HOME/AGENTS.md" || fail 'check install recorded an opt-out'
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --no-agent-guide >/dev/null 2>&1
  cp "$CODEX_HOME/AGENTS.md" "$target/expected-instructions"
  QUILLMIT_SKIP_AGENT_GUIDE=1 "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" --agent-guide >/dev/null 2>&1
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null 2>&1
  cmp -s "$target/expected-instructions" "$CODEX_HOME/AGENTS.md" || fail 'check install cleared an existing opt-out'
  [[ ! -e "$CODEX_HOME/QUILLMIT.md" ]] || fail 'check install restored an opted-out guide'
}

test_pr_scripted_validation() {
  local repo="$TMP_ROOT/pr-validation"
  make_pr_repo "$repo" "$TMP_ROOT/pr-validation.git"
  local bin="$(make_fake_bin)" output
  for invalid in remote base; do
    if output="$(PATH="$bin" "$ROOT/quill" pr --remote origin --base develop --no-preview --$invalid missing "$repo" 2>&1)"; then
      fail "expected invalid PR $invalid to fail"
    fi
    assert_contains "$output" "Unknown"
  done
  if output="$(PATH="$bin" "$ROOT/quill" pr --base develop "$repo" 2>&1)"; then
    fail "expected approval to require a terminal"
  fi
  assert_contains "$output" "--no-preview"
  git -C "$repo" remote add second "$TMP_ROOT/pr-validation.git"
  if output="$(PATH="$bin" "$ROOT/quill" pr --base develop --no-preview "$repo" 2>&1)"; then
    fail "expected ambiguous remote to require selection"
  fi
  assert_contains "$output" "--remote"
  for invalid in --base --remote; do
    if "$ROOT/quill" pr "$invalid" > /dev/null 2>&1; then fail "expected missing argument rejection"; fi
  done
  if "$ROOT/quill" --no-preview "$repo" >/dev/null 2>&1; then fail "expected PR-only flag rejection"; fi
}

test_install_copies_versioned_quill_package() {
  local source="$TMP_ROOT/install-source"
  make_install_source "$source"
  local ROOT="$source"
  local -x PATH="$source/fake-bin:$PATH"
  local install_bin="$TMP_ROOT/install-bin"
  local install_root="$TMP_ROOT/install root"
  mkdir -p "$install_bin"
  mkdir -p "$install_root/versions/0.2.9" "$install_root/versions/notes"
  print -r -- "old" > "$install_root/versions/0.2.9/quill"
  print -r -- "old" > "$install_root/versions/0.2.9/quill.config"
  print -r -- "0.2.9" > "$install_root/versions/0.2.9/VERSION"
  print -r -- "keep" > "$install_root/versions/notes/README"
  ln -s "$ROOT/gcommit" "$install_bin/gcommit"
  ln -s "/Users/liadgoren/Repositories/quill/quill" "$install_bin/old-quill"
  ln -s "/Users/liadgoren/Repositories/quill/quill" "$install_bin/quill"

  local output
  output="$("$ROOT/install" --bin-dir "$install_bin" --install-root "$install_root" 2>&1)" || fail "$output"

  local version
  version="$(<"$ROOT/VERSION")"
  local version_dir="$install_root/versions/$version"
  assert_contains "$output" "Installed Quillmit $version"
  assert_contains "$output" "Installed quill launcher"
  assert_contains "$output" "Removed legacy gcommit"
  assert_contains "$output" "Removed legacy quill symlink"
  assert_contains "$output" "Removed Quillmit 0.2.9"
  assert_contains "$output" "Preserved unrecognized install artifact"
  [[ -f "$install_bin/quill" && ! -L "$install_bin/quill" ]] || fail "expected a copied quill launcher"
  [[ -x "$install_bin/quill" ]] || fail "expected executable quill launcher"
  assert_equals "$("$install_bin/quill" --version)" "quill $version"
  cmp -s "$ROOT/quill" "$version_dir/quill" || fail "installed quill differs from release source"
  cmp -s "$ROOT/quill.config" "$version_dir/quill.config" || fail "installed config differs from release source"
  cmp -s "$ROOT/VERSION" "$version_dir/VERSION" || fail "installed version differs from release source"
  cmp -s "$ROOT/scripts/parse-pr-draft.ts" "$version_dir/scripts/parse-pr-draft.ts" || fail "installed draft parser differs from release source"
  cmp -s "$ROOT/scripts/setup-file.ts" "$version_dir/scripts/setup-file.ts" || fail "installed setup-file parser differs from release source"
  cmp -s "$ROOT/scripts/issue.ts" "$version_dir/scripts/issue.ts" || fail "installed issue helper differs from release source"
  [[ -d "$version_dir/scripts/worktree" ]] || fail "installed worktree modules are missing"
  diff -rq "$ROOT/scripts/worktree" "$version_dir/scripts/worktree" || fail "installed worktree modules differ from release source"
  local installed_repo="$TMP_ROOT/installed-worktree-repo"
  make_dirty_repo "$installed_repo"
  git -C "$installed_repo" config user.email test@example.com
  git -C "$installed_repo" config user.name 'Install Test'
  git -C "$installed_repo" add file.txt
  git -C "$installed_repo" commit -qm Initial
  "$install_bin/quill" worktree create --branch package-check --from HEAD --no-preview --repo "$installed_repo" >/dev/null
  "$install_bin/quill" worktree remove package-check --repo "$installed_repo" >/dev/null
  git -C "$installed_repo" show-ref --verify --quiet refs/heads/package-check || fail 'installed worktree command lost the branch'

  [[ ! -e "$install_root/versions/0.2.9" ]] || fail "expected old Quillmit version to be removed"
  [[ -f "$install_root/versions/notes/README" ]] || fail "expected unrecognized install artifact to be preserved"
  [[ ! -e "$install_bin/gcommit" ]] || fail "did not expect gcommit symlink"
  [[ -L "$install_bin/old-quill" ]] || fail "unrelated legacy-looking symlink should remain when not named quill"

  "$ROOT/install" --bin-dir "$install_bin" --install-root "$install_root" >/dev/null 2>&1
  local failure="$TMP_ROOT/install-version-mismatch.txt"
  print -r -- "changed" >> "$version_dir/scripts/worktree/proof"
  if "$ROOT/install" --bin-dir "$install_bin" --install-root "$install_root" > "$failure" 2>&1; then
    fail "expected changed worktree module bytes for an installed version to be refused"
  fi
  assert_contains "$(<"$failure")" "Bump VERSION before installing changed release bytes"
  cp "$ROOT/scripts/worktree/proof" "$version_dir/scripts/worktree/proof"
  print -r -- "changed" >> "$version_dir/quill"
  if "$ROOT/install" --bin-dir "$install_bin" --install-root "$install_root" > "$failure" 2>&1; then
    fail "expected changed bytes for an installed version to be refused"
  fi
  assert_contains "$(<"$failure")" "Bump VERSION before installing changed release bytes"
  local relative="$TMP_ROOT/relative-install"
  mkdir -p "$relative"
  mkdir -p "$relative/bin"
  ln -s "$relative/unrelated-command" "$relative/bin/gcommit"
  (cd "$relative" && "$ROOT/install" --bin-dir bin --install-root packages) >/dev/null 2>&1
  [[ -L "$relative/bin/gcommit" ]] || fail "unowned gcommit was removed"
  assert_equals "$(cd / && "$relative/bin/quill" --version)" "quill $version"
  # Reject an unowned launcher before downloading or creating a release package.
  mkdir -p "$TMP_ROOT/unowned/bin"
  print -- keep > "$TMP_ROOT/unowned/bin/quill"
  if "$ROOT/install" --bin-dir "$TMP_ROOT/unowned/bin" --install-root "$TMP_ROOT/unowned/packages" >/dev/null 2>&1; then
    fail "expected unowned launcher rejection"
  fi
  [[ ! -e "$TMP_ROOT/unowned/packages" ]] || fail "unowned launcher caused package writes"
  assert_equals "$(cat "$TMP_ROOT/unowned/bin/quill")" keep
  # A failed download checksum must not switch the current launcher.
  print -- corrupted > "$source/fzf.tar.gz"
  if "$ROOT/install" --bin-dir "$relative/bin" --install-root "$relative/packages" >/dev/null 2>&1; then
    fail "expected checksum failure"
  fi
  assert_equals "$(cd / && "$relative/bin/quill" --version)" "quill $version"
}


test_version_script_supports_semantic_bumps() {
  local sandbox="$TMP_ROOT/version-script"
  mkdir -p "$sandbox/scripts"
  cp "$ROOT/scripts/version" "$sandbox/scripts/version"
  print -r -- "2.4.9" > "$sandbox/VERSION"

  local output
  output="$("$sandbox/scripts/version")"
  assert_contains "$output" "2.4.9 -> 2.4.10 (patch)"
  assert_equals "$(<"$sandbox/VERSION")" "2.4.10"

  output="$("$sandbox/scripts/version" --minor)"
  assert_contains "$output" "2.4.10 -> 2.5.0 (minor)"
  assert_equals "$(<"$sandbox/VERSION")" "2.5.0"

  output="$("$sandbox/scripts/version" --major)"
  assert_contains "$output" "2.5.0 -> 3.0.0 (major)"
  assert_equals "$(<"$sandbox/VERSION")" "3.0.0"
}

test_version_and_deploy_reject_multiple_bump_flags() {
  local sandbox="$TMP_ROOT/version-invalid"
  mkdir -p "$sandbox/scripts"
  cp "$ROOT/scripts/version" "$sandbox/scripts/version"
  print -r -- "1.0.0" > "$sandbox/VERSION"

  local failure="$TMP_ROOT/version-multiple-flags.txt"
  if "$sandbox/scripts/version" --patch --minor > "$failure" 2>&1; then
    fail "expected version to reject multiple bump flags"
  fi
  assert_contains "$(<"$failure")" "Choose exactly one"
  assert_equals "$(<"$sandbox/VERSION")" "1.0.0"

  failure="$TMP_ROOT/deploy-multiple-flags.txt"
  if "$ROOT/deploy" --minor --major > "$failure" 2>&1; then
    fail "expected deploy to reject multiple bump flags"
  fi
  assert_contains "$(<"$failure")" "Choose exactly one"
}

test_deploy_help_documents_release_boundary() {
  local output
  output="$("$ROOT/deploy" --help)"
  assert_contains "$output" "default: patch"
  assert_contains "$output" "All working-tree changes are included"
  assert_contains "$output" "create the matching GitHub release"
}


# Provider failures must preserve the index and history. A usage-limit failure
# permits one configured fallback; ordinary failures and empty output do not.
test_provider_failure_contracts() {
  local bin="$TMP_ROOT/provider-bin" config="$TMP_ROOT/provider.config"
  mkdir -p "$bin"
  cat > "$bin/codex" <<'SCRIPT'
#!/bin/zsh
set -eu
model='' out=''
while (( $# )); do
  case "$1" in
    -m) model="$2"; shift 2 ;;
    -o) out="$2"; shift 2 ;;
    *) shift ;;
  esac
done
prompt="$(cat)"
print -r -- "$model" >> "$CALLS"
case "$BEHAVIOR" in
  error) print -u2 -- 'connection failed'; exit 1 ;;
  empty) : > "$out"; exit 0 ;;
  limit|fallback-error)
    if [[ "$model" == primary ]]; then
      print -u2 -- "ERROR: You've hit your usage limit for primary"; exit 1
    fi
    [[ "$BEHAVIOR" != fallback-error ]] || exit 1 ;;
  batch-error)
    [[ "$prompt" != *'Generate one git commit message from summaries'* ]] || touch "$SYNTHESIS"
    [[ "$prompt" != *'Summarize this portion'* ]] || exit 1 ;;
esac
print -r -- 'Successful generated message' > "$out"
SCRIPT
  chmod +x "$bin/codex"
  local scenario fallback repo before index calls
  for scenario in error empty limit fallback-error batch-error success; do
    for fallback in '' secondary; do
      repo="$TMP_ROOT/provider-$scenario-${fallback:-none}"
      make_pr_repo "$repo" "$repo.git"
      print -- pending > "$repo/pending"
      if [[ "$scenario" == batch-error ]]; then
        write_large_file "$repo/large" 'batch data' 700
      fi
      git -C "$repo" add -A
      before="$(git -C "$repo" rev-parse HEAD)"
      index="$(git -C "$repo" write-tree)"
      print -rl -- 'CODEX_MODEL=primary' "CODEX_FALLBACK_MODEL=$fallback" 'CODEX_MAX_PROMPT_BYTES=20000' > "$config"
      calls="$repo.calls"
      if BEHAVIOR="$scenario" CALLS="$calls" SYNTHESIS="$repo.synthesis" PATH="$bin:$PATH" \
        "$ROOT/quill" --config "$config" --commit "$repo" > "$repo.output" 2>&1; then
        [[ "$scenario" == success || ( "$scenario" == limit && -n "$fallback" ) ]] || fail "unexpected provider success: $scenario"
        assert_equals "$(git -C "$repo" log -1 --pretty=%s)" 'Successful generated message'
      else
        [[ "$scenario" != success && ! ( "$scenario" == limit && -n "$fallback" ) ]] || fail "unexpected provider failure: $scenario"
        assert_equals "$(git -C "$repo" rev-parse HEAD)" "$before"
        assert_equals "$(git -C "$repo" write-tree)" "$index"
      fi
      [[ ! -e "$repo.synthesis" ]] || fail 'failed batches reached synthesis'
      if [[ "$scenario" != batch-error ]]; then
        local expected=primary
        if [[ ( "$scenario" == limit || "$scenario" == fallback-error ) && -n "$fallback" ]]; then
          expected=$'primary\nsecondary'
        fi
        assert_equals "$(cat "$calls")" "$expected"
      fi
    done
  done
}

test_dependency_failures_preserve_installation() {
  local source="$TMP_ROOT/dependency-source" target="$TMP_ROOT/dependency-target"
  make_install_source "$source"
  local -x PATH="$source/fake-bin:$PATH"
  "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" >/dev/null
  local launcher="$(cat "$target/bin/quill")" version="$("$target/bin/quill" --version)"
  cp "$source/fzf.tar.gz" "$source/good.tar.gz"
  cp "$source/third-party/fzf.lock" "$source/good.lock"
  print -- '99.0.0' > "$source/VERSION"
  local failure
  for failure in download checksum archive; do
    cp "$source/good.tar.gz" "$source/fzf.tar.gz"
    cp "$source/good.lock" "$source/third-party/fzf.lock"
    case "$failure" in
      download) rm "$source/fzf.tar.gz" ;;
      checksum) print -- corrupted > "$source/fzf.tar.gz" ;;
      archive)
        print -- 'not an archive' > "$source/fzf.tar.gz"
        local checksum="$(shasum -a 256 "$source/fzf.tar.gz")"
        awk -v sum="${checksum%% *}" 'NR == 1 {print; next} {$1=sum; print}' "$source/good.lock" > "$source/third-party/fzf.lock" ;;
    esac
    if "$source/install" --bin-dir "$target/bin" --install-root "$target/packages" > "$target/output" 2>&1; then
      fail "accepted $failure failure"
    fi
    assert_equals "$(cat "$target/bin/quill")" "$launcher"
    assert_equals "$(cd / && "$target/bin/quill" --version)" "$version"
    [[ ! -d "$target/packages/versions/99.0.0" ]] || fail 'failed dependency installed a release'
  done
}

test_git_paths_and_change_types() {
  local repo="$TMP_ROOT/path repo" capture="$TMP_ROOT/path-prompt"
  make_pr_repo "$repo" "$TMP_ROOT/path-remote.git"
  git -C "$repo" mv file.txt 'renamed file.txt'
  rm "$repo/feature.txt"
  print -- 'unicode content marker' > "$repo/café notes.txt"
  printf '\000\001\002' > "$repo/binary.dat"
  local output
  output="$(QUILL_STDIN_CAPTURE="$capture" PATH="$(make_fake_bin)" "$ROOT/quill" --add --commit "$repo")"
  assert_contains "$(cat "$capture")" 'unicode content marker'
  assert_contains "$(cat "$capture")" 'renamed file.txt'
  assert_contains "$(cat "$capture")" 'binary.dat'
  assert_equals "$(git -C "$repo" status --porcelain)" ''
  [[ -f "$repo/café notes.txt" && -f "$repo/renamed file.txt" && ! -f "$repo/feature.txt" ]] || fail 'incorrect committed file set'
}

CASES=(
  test_pr_branch_names_block_prepare_before_provider_and_gh
  test_pr_no_hooks_skips_branch_names
  test_pr_example_refused_patterns_reject_ai_trailers_case_insensitively
  test_pr_example_refused_patterns_accept_human_trailer
  test_pr_refused_generated_text_and_missing_draft_base
  test_pr_refused_lines_block_commits_and_draft_before_hook
  test_pr_branch_names_block_before_fetch_and_allow_bypass
  test_init_preserves_branch_names
  test_gemini_usage_timeout_does_not_switch
  test_agent_guide_keeps_commit_and_pr_basics_within_budget
  test_provider_failure_contracts
  test_dependency_failures_preserve_installation
  test_git_paths_and_change_types
  test_init_creates_setup_at_worktree_root
  test_init_preserves_commands_and_is_idempotent
  test_init_adds_repeated_hooks_in_order
  test_init_refuses_unknown_hook_without_creating_setup
  test_init_refuses_invalid_setup_without_writing
  test_init_reads_shell_syntax_as_data
  test_clean_repo_reports_no_changes
  test_codex_is_default_and_receives_git_context
  test_interactive_commit_refuses_without_terminal_before_side_effects
  test_prepare_mode_prepares_and_exits
  test_prepare_uses_linked_worktree_commit_message_path
  test_help_documents_gemini_and_fallback_provider
  test_help_documents_non_interactive_workflows
  test_quit_prints_without_preparing
  test_staged_changes_use_staged_context_only
  test_claude_provider_uses_configured_model
  test_gemini_provider_uses_configured_model
  test_gemini_result_failures
  test_gemini_quota_fallback
  test_provider_switch_on_limit
  test_provider_switch_on_empty_quota
  test_gemini_remembers_exhausted_bucket
  test_codex_remembers_usage_limit
  test_claude_remembers_usage_limits
  test_provider_limit_without_reset_still_switches
  test_provider_success_does_not_query_quota
  test_provider_failure_with_quota_left_does_not_switch
  test_empty_fallback_provider_does_not_switch
  test_missing_fallback_cli_preserves_provider_failure
  test_fallback_provider_matching_primary_does_not_switch
  test_fallback_provider_does_not_chain
  test_both_providers_spent
  test_pr_switches_provider
  test_config_overrides_default_provider_and_models
  test_settings_target_selected_provider
  test_claude_settings_refuse_reasoning_and_haiku_fast_without_writes
  test_claude_fast_is_invocation_only_and_blocks_haiku_before_cli
  test_claude_fast_guard_allows_worktree_commands_without_ai
  test_large_context_uses_sequential_batches_and_synthesis
  test_single_oversized_file_splits_across_batches
  test_batch_budget_is_selected_per_provider
  test_commits_with_generated_message
  test_non_terminal_output_drops_timestamps_and_commit_echo
  test_commits_only_staged_changes_when_staged_changes_exist
  test_commit_mode_fails_cleanly_without_staged_changes
  test_add_flag_stages_all_changes_before_commit
  test_add_flag_stages_before_generation
  test_add_flag_stages_before_provider_check
  test_commit_alias_commits_with_generated_message
  test_copy_mode_copies_without_committing
  test_copy_mode_supports_linux_clipboard_fallback
  test_commit_push_pushes_staged_commit
  test_yes_push_pushes_staged_commit
  test_full_stages_commits_and_pushes_all_changes
  test_short_flags_match_long_workflows
  test_pr_flow_uses_selected_base_and_generated_content
  test_pr_unapproved_hook_blocks_before_fetch
  test_pr_changed_hook_needs_new_approval
  test_pr_added_hook_blocks_all_commands
  test_pr_ignores_nonlocal_approval
  test_approve_refuses_invalid_setup_before_recording_any_commands
  test_pr_approved_hook_runs_in_order_at_root
  test_pr_hook_failure_shows_output_without_ai_or_pr
  test_pr_hook_missing_command_has_distinct_failure
  test_pr_hook_stops_at_first_failure
  test_pr_hook_untracked_file_blocks_before_fetch
  test_pr_hook_ignores_ignored_files
  test_pr_hook_reads_stdin
  test_pr_empty_or_missing_hook_allows_dirty_tree
  test_pr_hook_tree_change_blocks_pr
  test_pr_hook_approval_is_shared_across_worktrees
  test_pr_hook_approval_does_not_travel_to_clone
  test_pr_hook_approvals_accumulate_across_worktrees
  test_pr_prepare_runs_hook_and_keeps_path_last
  test_pr_create_from_runs_hook_again_and_blocks_failure
  test_pr_no_hooks_skips_invalid_setup_for_every_form
  test_pr_invalid_setup_fails_before_fetch
  test_pr_rejects_commit_workflow_flags
  test_pr_scripted_validation
  test_pr_prompt_without_guidance
  test_pr_closes_rejects_invalid_values
  test_pr_agent_flags_require_values
  test_pr_agent_flags_require_pr_workflow
  test_pr_prepare_writes_draft_with_closing_lines
  test_pr_prompt_follows_output_requirements
  test_pr_prepare_overwrites_previous_draft
  test_pr_no_preview_appends_closing_lines
  test_pr_create_from_preserves_reviewed_content_without_provider
  test_pr_create_from_respects_assignment
  test_pr_create_from_rejects_conflicting_flags
  test_pr_create_from_rejects_branch_mismatch
  test_pr_create_from_rejects_detached_head
  test_pr_create_from_rejects_invalid_target
  test_pr_create_from_rejects_invalid_title
  test_pr_create_from_rejects_invalid_body
  test_pr_create_from_rejects_invalid_separator
  test_push_does_not_run_when_commit_has_no_staged_changes
  test_push_failure_leaves_local_commit
  test_push_rejects_non_commit_modes_before_generation
  test_full_rejects_non_commit_modes_regardless_of_order
  test_readme_documents_push_and_full_flags
  test_install_land_flag_conflict_is_write_free
  test_install_auto_mode_cleanup_allowance
  test_install_links_agent_guide_to_existing_global_instructions
  test_install_detects_agent_guide_links_with_trailing_whitespace
  test_install_preserves_user_agent_guide_pointers
  test_install_refreshes_agent_guide_with_user_pointers
  test_install_refreshes_owned_links_beside_user_pointers
  test_install_removes_owned_links_beside_user_pointers
  test_install_refreshes_agent_guide_without_rewriting_existing_links
  test_install_migrates_and_deduplicates_codex_read_lines
  test_install_warns_about_codex_override_without_writing_it
  test_install_remembers_agent_guide_opt_out_across_versions
  test_install_rejects_conflicting_agent_guide_flags
  test_install_can_skip_agent_files_without_changing_remembered_preference
  test_install_copies_versioned_quill_package
  test_version_script_supports_semantic_bumps
  test_version_and_deploy_reject_multiple_bump_flags
  test_deploy_help_documents_release_boundary
)
source "$ROOT/scripts/test-case-dispatch"
dispatch_cases "$ROOT/test_quill.sh" "$@"

print -- "All tests passed"
