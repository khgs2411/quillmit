#!/bin/zsh
set -euo pipefail
ROOT="${0:A:h}"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/quill-release-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT
fail() { print -u2 -- "FAIL: $*"; exit 1; }
contains() { [[ "$1" == *"$2"* ]] || fail "expected: $2; got: $1"; }
fixture() {
  CASE="$TMP_ROOT/$1"
  mkdir -p "$CASE/repo/scripts" "$CASE/bin"
  cp "$ROOT/deploy" "$CASE/repo/deploy"
  cp "$ROOT/scripts/version" "$CASE/repo/scripts/version"
  print -- '1.2.3' > "$CASE/repo/VERSION"
  cp -R "$ROOT/scripts/worktree" "$CASE/repo/scripts/"
  for file in test_quill.sh test_release.sh scripts/setup-deps; do
    print -r -- '#!/bin/zsh' > "$CASE/repo/$file"
  done
  : > "$CASE/repo/test_tui.py"
  : > "$CASE/repo/test_worktree.py"
  cat > "$CASE/repo/scripts/check" <<'SCRIPT'
#!/bin/zsh
set -eu
[[ "$*" == --live ]] || exit 91
print -- check-all >> "$RELEASE_CASE/events"
[[ "${FAIL_CHECKS:-0}" == 0 ]] || exit 1
SCRIPT
  chmod +x "$CASE/repo/scripts/check"
  cat > "$CASE/repo/quill" <<'SCRIPT'
#!/bin/zsh
set -eu
[[ "$*" == "--add --commit $PWD" ]] || exit 80
print -- commit >> "$RELEASE_CASE/events"
git add -A
git commit -qm 'Release fixture'
SCRIPT
  cat > "$CASE/repo/install" <<'SCRIPT'
#!/bin/zsh
set -eu
if [[ $# -gt 0 ]]; then
  [[ "${QUILLMIT_SKIP_AGENT_GUIDE:-}" == 1 && $# -eq 4 && "$1" == --bin-dir && "$3" == --install-root ]] || exit 92
  print -- verify-package >> "$RELEASE_CASE/events"
  [[ "${FAIL_VERIFY:-0}" == 0 ]] || exit 1
  mkdir -p "$2"
  print -rl -- '#!/bin/sh' 'echo quill-fixture' > "$2/quill"
  chmod +x "$2/quill"
else
  [[ -z "${QUILLMIT_SKIP_AGENT_GUIDE:-}" ]] || exit 93
  [[ -f "$RELEASE_CASE/published" ]] || exit 81
  [[ "${FAIL_INSTALL:-0}" == 0 ]] || exit 1
  print -- install >> "$RELEASE_CASE/events"
fi
SCRIPT
  cat > "$CASE/bin/quill" <<'SCRIPT'
#!/bin/sh
exit 82
SCRIPT
  cat > "$CASE/bin/gh" <<'SCRIPT'
#!/bin/zsh
set -eu
[[ -z "${GH_REPO:-}" && "${GH_HOST:-}" == github.com ]] || exit 83
print -r -- "$*" >> "$RELEASE_CASE/gh-calls"
case "$1 $2" in
  'auth status') : ;;
  'repo view') print -- https://github.com/test/release ;;
  'api --include')
    [[ "$3" == repos/test/release/releases/tags/v* ]] || exit 84
    if [[ "${FAIL_LOOKUP:-0}" == 1 ]]; then print -- 'HTTP/2.0 403 Forbidden'; exit 1; fi
    if [[ -f "$RELEASE_CASE/published" ]]; then print -- 'HTTP/2.0 200 OK'; else print -- 'HTTP/2.0 404 Not Found'; exit 1; fi ;;
  'run list')
    [[ "$*" == *'--repo test/release'* && "$*" == *"--commit $(git rev-parse HEAD)"* && "$*" == *'--event push'* ]] || exit 85
    print -- 17 ;;
  'run watch')
    [[ "$*" == *'--repo test/release'* ]] || exit 86
    print -- ci >> "$RELEASE_CASE/events"
    [[ "${FAIL_CI:-0}" == 0 ]] || exit 1 ;;
  'release view')
    [[ "$*" == *'--repo test/release'* ]] || exit 87
    print -- false ;;
  'release create')
    [[ "$*" == *'--repo test/release'* && "$*" == *'--verify-tag'* ]] || exit 88
    [[ "$(git ls-remote origin "refs/tags/$3" | awk '{print $1}')" == "$(git rev-parse HEAD)" ]] || exit 89
    [[ "${FAIL_PUBLISH:-}" != before ]] || exit 1
    print -- publish >> "$RELEASE_CASE/events"
    touch "$RELEASE_CASE/published"
    [[ "${FAIL_PUBLISH:-}" != after ]] || exit 1 ;;
  *) exit 90 ;;
esac
SCRIPT
  chmod +x "$CASE/repo/"{deploy,install,quill} "$CASE/bin/"{gh,quill}
  git init -q -b master "$CASE/repo"
  git -C "$CASE/repo" config user.name 'Release Test'
  git -C "$CASE/repo" config user.email test@example.com
  git -C "$CASE/repo" add -A
  git -C "$CASE/repo" commit -qm Initial
  git init -q --bare "$CASE/remote.git"
  git -C "$CASE/repo" remote add origin "$CASE/remote.git"
  git -C "$CASE/repo" push -qu origin master
  git --git-dir="$CASE/remote.git" update-ref refs/tags/v1.2.3 "$(git -C "$CASE/repo" rev-parse HEAD)"
  cat > "$CASE/remote.git/hooks/pre-receive" <<'SCRIPT'
#!/bin/sh
[ "${FAIL_PUSH:-0}" = 0 ]
SCRIPT
  chmod +x "$CASE/remote.git/hooks/pre-receive"
  : > "$CASE/events"
}
run_release() {
  # Invoke from outside the checkout and with a conflicting caller GH_REPO.
  (cd "$TMP_ROOT" && HOME="$CASE/home" CODEX_HOME="$CASE/codex" RELEASE_CASE="$CASE" GH_REPO=wrong/repo PATH="$CASE/bin:$PATH" "$CASE/repo/deploy" "$@") > "$CASE/output" 2>&1
}
expect_failure() {
  if run_release "$@"; then fail 'expected release failure'; fi
}
count_event() { awk -v event="$1" '$0 == event {n++} END {print n+0}' "$CASE/events"; }

test_prepared() {
fixture prepared
print -- 1.3.0 > "$CASE/repo/VERSION"
run_release || { cat "$CASE/output"; fail prepared; }
[[ "$(cat "$CASE/repo/VERSION")" == 1.3.0 ]] || fail 'prepared version bumped again'
[[ "$(cat "$CASE/events")" == $'check-all\nverify-package\ncommit\nci\npublish\ninstall' ]] || fail 'incorrect release ordering'
[[ ! -f "$CASE/repo/.git/quill-release/pending" ]] || fail 'state not cleared'
}

test_committed_version() {
fixture committed-version
git --git-dir="$CASE/remote.git" update-ref -d refs/tags/v1.2.3
print -- change > "$CASE/repo/release-change"
run_release --no-bump || { cat "$CASE/output"; fail committed-version; }
[[ "$(cat "$CASE/repo/VERSION")" == 1.2.3 ]] || fail 'explicit version bumped'
[[ "$(git --git-dir="$CASE/remote.git" rev-parse refs/tags/v1.2.3)" == "$(git -C "$CASE/repo" rev-parse HEAD)" ]] || fail 'explicit version tag mismatch'
}

test_clean_committed_version() {
fixture clean-committed-version
git --git-dir="$CASE/remote.git" update-ref -d refs/tags/v1.2.3
run_release --no-bump || { cat "$CASE/output"; fail clean-committed-version; }
[[ "$(count_event commit)" == 0 && "$(count_event publish)" == 1 ]] || fail 'clean committed release made a redundant commit'
[[ "$(cat "$CASE/repo/VERSION")" == 1.2.3 ]] || fail 'clean committed version bumped'
}

test_automatic_prepared_version() {
fixture automatic-prepared-version
print -- 1.3.0 > "$CASE/repo/VERSION"
git -C "$CASE/repo" add VERSION
git -C "$CASE/repo" commit -qm 'Prepare version'
git -C "$CASE/repo" push -q origin master
before="$(git -C "$CASE/repo" rev-parse HEAD)"
run_release || { cat "$CASE/output"; fail automatic-prepared-version; }
[[ "$(cat "$CASE/repo/VERSION")" == 1.3.0 ]] || fail 'committed prepared version bumped'
[[ "$(count_event commit)" == 0 && "$(git --git-dir="$CASE/remote.git" rev-parse refs/tags/v1.3.0)" == "$before" ]] || fail 'prepared commit not reused'
}

test_preflight() {
fixture preflight
FAIL_LOOKUP=1 expect_failure
[[ "$(cat "$CASE/repo/VERSION")" == 1.2.3 ]] || fail 'preflight changed VERSION'
[[ ! -f "$CASE/repo/.git/quill-release/pending" ]] || fail 'preflight created pending release'
contains "$(cat "$CASE/output")" 'Could not determine'
}

test_check_gate() {
fixture check-gate
FAIL_CHECKS=1 expect_failure
[[ "$(count_event verify-package)" == 0 && "$(count_event commit)" == 0 && "$(count_event publish)" == 0 && "$(count_event install)" == 0 ]] || fail 'failed checks crossed the release gate'
run_release --resume || { cat "$CASE/output"; fail check-gate-resume; }
[[ "$(count_event check-all)" == 2 ]] || fail 'resume skipped full checks'
}

test_verification() {
fixture verification
FAIL_VERIFY=1 expect_failure
[[ "$(count_event commit)" == 0 && "$(count_event install)" == 0 ]] || fail 'verification failure changed live state'
expect_failure
contains "$(cat "$CASE/output")" '--resume'
run_release --resume || { cat "$CASE/output"; fail verification-resume; }
[[ "$(cat "$CASE/repo/VERSION")" == 1.2.4 ]] || fail 'resume bumped version'
}

test_push() {
fixture push
FAIL_PUSH=1 expect_failure
release_head="$(git -C "$CASE/repo" rev-parse HEAD)"
[[ "$(count_event commit)" == 1 && "$(count_event install)" == 0 ]] || fail 'push failure boundary'
run_release --resume || { cat "$CASE/output"; fail push-resume; }
[[ "$(git -C "$CASE/repo" rev-parse HEAD)" == "$release_head" && "$(count_event commit)" == 1 ]] || fail 'push resume made another commit'
}

test_ci() {
fixture ci
FAIL_CI=1 expect_failure
[[ "$(count_event publish)" == 0 && "$(count_event install)" == 0 ]] || fail 'CI failure published or installed'
[[ "$(git --git-dir="$CASE/remote.git" tag)" == v1.2.3 ]] || fail 'CI failure created tag'
print -- changed > "$CASE/repo/new-file"
expect_failure --resume
contains "$(cat "$CASE/output")" 'clean checkout'
rm "$CASE/repo/new-file"
run_release --resume || { cat "$CASE/output"; fail ci-resume; }
[[ "$(count_event commit)" == 1 ]] || fail 'CI resume made another commit'
}

test_publication() {
fixture publication
FAIL_PUBLISH=after expect_failure
[[ "$(count_event install)" == 0 ]] || fail 'uncertain publication installed locally'
run_release --resume || { cat "$CASE/output"; fail publication-resume; }
[[ "$(count_event publish)" == 1 && "$(count_event install)" == 1 ]] || fail 'publication repeated on resume'
}

test_installation() {
fixture installation
FAIL_INSTALL=1 expect_failure
run_release --resume || { cat "$CASE/output"; fail installation-resume; }
[[ "$(count_event publish)" == 1 && "$(count_event commit)" == 1 ]] || fail 'install resume repeated publication'
}

test_interrupted_commit() {
fixture interrupted-commit
FAIL_PUSH=1 expect_failure
# Simulate interruption after Git committed but before the commit ID was saved.
state="$CASE/repo/.git/quill-release/pending"
awk 'NR == 3 { print ""; next } {print}' "$state" > "$state.tmp"
mv "$state.tmp" "$state"
run_release --resume || { cat "$CASE/output"; fail interrupted-commit-resume; }
[[ "$(count_event commit)" == 1 ]] || fail 'interrupted commit duplicated'
}

test_publication_before() {
fixture publication-before
FAIL_PUBLISH=before expect_failure
run_release --resume || { cat "$CASE/output"; fail publication-before-resume; }
[[ "$(count_event publish)" == 1 && "$(count_event commit)" == 1 ]] || fail 'tag recovery duplicated release'
}

test_tag_conflict() {
fixture tag-conflict
FAIL_CI=1 expect_failure
base="$(git -C "$CASE/repo" rev-parse HEAD^)"
git --git-dir="$CASE/remote.git" update-ref refs/tags/v1.2.4 "$base"
expect_failure --resume
contains "$(cat "$CASE/output")" 'does not match'
[[ "$(count_event publish)" == 0 ]] || fail 'mismatched tag published'
}

test_changed_target() {
fixture changed-target
FAIL_PUSH=1 expect_failure
before="$(git -C "$CASE/repo" rev-parse HEAD)"
git clone -q --bare "$CASE/remote.git" "$CASE/other.git"
git -C "$CASE/repo" remote set-url origin "$CASE/other.git"
expect_failure --resume
contains "$(cat "$CASE/output")" 'Pending release target differs'
[[ "$(git -C "$CASE/repo" rev-parse HEAD)" == "$before" && "$(count_event publish)" == 0 ]] || fail 'changed target accepted'
}

test_changed_commit() {
fixture changed-commit
FAIL_PUSH=1 expect_failure
print -- additional > "$CASE/repo/additional"
git -C "$CASE/repo" add additional
git -C "$CASE/repo" commit -qm Additional
before="$(git -C "$CASE/repo" rev-parse HEAD)"
expect_failure --resume
contains "$(cat "$CASE/output")" 'Resume requires a clean checkout'
[[ "$(git -C "$CASE/repo" rev-parse HEAD)" == "$before" && "$(count_event publish)" == 0 ]] || fail 'changed commit accepted'
}

test_locked() {
fixture locked
mkdir -p "$CASE/repo/.git/quill-release/lock"
expect_failure
contains "$(cat "$CASE/output")" 'Another deploy may be running'
[[ -d "$CASE/repo/.git/quill-release/lock" && ! -s "$CASE/events" ]] || fail 'competing release changed state'
[[ "$(cat "$CASE/repo/VERSION")" == 1.2.3 ]] || fail 'competing release bumped version'
}

test_check_quick() {
  local repo="$TMP_ROOT/check-fixture" file args output
  mkdir -p "$repo/scripts/worktree"
  cp "$ROOT/scripts/check" "$ROOT/scripts/check_offline.ts" "$repo/scripts/"
  for file in quill install deploy scripts/version scripts/setup-deps scripts/worktree/stub scripts/test-case-dispatch test_quill.sh test_release.sh; do
    print -rl -- '#!/bin/zsh' 'if [[ "${1:-}" == --list-cases ]]; then print -- fixture; else touch "$0.ran"; fi' > "$repo/$file"
    chmod +x "$repo/$file"
  done
  for file in test_large_context.ts test_tui.ts test_worktree.ts test_tui_real.ts; do
    print -r -- 'if (process.argv.includes("--list-cases")) console.log("fixture"); else await Bun.write(import.meta.path + ".ran", "");' > "$repo/$file"
  done
  cp "$ROOT/scripts/check_offline_worker.ts" "$repo/scripts/"
  print -r -- 'export class CaseSkipped extends Error {}' 'export const cleanupSeed = () => {};' 'export const cases = { fixture: async () => { await Bun.write("test_worktree.ts.ran", ""); } };' 'if (import.meta.main && process.argv.includes("--list-cases")) console.log("fixture");' > "$repo/test_worktree.ts"

  (cd "$repo" && ./scripts/check --quick) > "$repo/output" 2>&1 || { cat "$repo/output"; fail 'quick check failed'; }
  output="$(cat "$repo/output")"
  contains "$output" 'Quick subset checks passed.'
  [[ "$output" != *'All requested checks passed.'* ]] || fail 'quick claimed full checks passed'
  for file in test_quill.sh test_large_context.ts test_release.sh test_tui.ts; do
    [[ -f "$repo/$file.ran" ]] || fail "quick omitted $file"
  done
  for file in scripts/setup-deps test_worktree.ts test_tui_real.ts; do
    [[ ! -f "$repo/$file.ran" ]] || fail "quick ran $file"
  done
  (cd "$repo" && bun --no-env-file --config=/dev/null scripts/check_offline.ts --quick) > "$repo/output" 2>&1 || fail 'direct quick runner failed'
  contains "$(cat "$repo/output")" 'Quick subset checks passed.'
  (cd "$repo" && ./scripts/check) > "$repo/output" 2>&1 || { cat "$repo/output"; fail 'full fixture check failed'; }
  contains "$(cat "$repo/output")" 'All requested checks passed.'
  for file in scripts/setup-deps test_worktree.ts test_tui_real.ts; do
    [[ -f "$repo/$file.ran" ]] || fail "full check omitted $file"
  done
  for args in '--quick --live' '--live --quick'; do
    if (cd "$repo" && ./scripts/check ${=args}) > "$repo/output" 2>&1; then fail "accepted $args"; fi
    contains "$(cat "$repo/output")" 'Usage:'
  done
  if (cd "$repo" && bun --no-env-file --config=/dev/null scripts/check_offline.ts --bad) > "$repo/output" 2>&1; then fail 'runner accepted bad option'; fi
  contains "$(cat "$repo/output")" 'Usage:'
  (cd "$repo" && ./scripts/check --help) > "$repo/output" 2>&1
  contains "$(cat "$repo/output")" '--quick'
  print -- 'if then' > "$repo/quill"
  if (cd "$repo" && ./scripts/check --quick) > "$repo/output" 2>&1; then fail 'quick skipped syntax checks'; fi
}

CASES=(
  test_check_quick
  test_prepared
  test_committed_version
  test_clean_committed_version
  test_automatic_prepared_version
  test_preflight
  test_check_gate
  test_verification
  test_push
  test_ci
  test_publication
  test_installation
  test_interrupted_commit
  test_publication_before
  test_tag_conflict
  test_changed_target
  test_changed_commit
  test_locked
)
source "$ROOT/scripts/test-case-dispatch"
dispatch_cases "$ROOT/test_release.sh" "$@"

print -- 'All release tests passed'
