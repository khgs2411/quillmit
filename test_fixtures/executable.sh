# Reuse identical executable fixtures through a run-owned cache. Call only after
# writing a private file; remove the fixture link before any subsequent rewrite.
reuse_fixture_executable() {
  local file="$1" key="$2" cache="${QUILL_TEST_EXECUTABLES:-}"
  [[ -n "$cache" ]] || return 0
  local shared="$cache/$key"
  if ln "$file" "$shared" 2>/dev/null; then
    return 0
  fi
  if cmp -s "$file" "$shared"; then
    ln -f "$shared" "$file"
  fi
}
