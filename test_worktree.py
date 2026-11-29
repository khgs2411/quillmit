"""Worktree contracts: real Git, private fake UI, and fake AI; no network services."""
import atexit
import os
from pathlib import Path
import pty
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parent
_BASE_FIXTURE_LOCK = threading.Lock()
_BASE_FIXTURE_TEMP = None


def _write_script(path, body):
    path.write_text("#!" + sys.executable + "\nimport os, sys\nfrom pathlib import Path\nroot=Path(os.environ['WT_TEST_ROOT'])\n" + body)
    path.chmod(0o755)


def _git(repo, *args, cwd=None):
    return subprocess.check_output(["git", *args], cwd=cwd or repo, stderr=subprocess.PIPE).decode().strip()


def _populate_fixture(root):
    repo = root / "project with spaces"
    package = root / "package"
    bin_dir = root / "bin"
    bin_dir.mkdir()
    (package / "scripts").mkdir(parents=True)
    (package / ".deps/fzf").mkdir(parents=True)
    shutil.copy2(ROOT / "quill", package / "quill")
    shutil.copytree(ROOT / "scripts/worktree", package / "scripts/worktree")
    shutil.copy2(ROOT / "scripts/filter-diff.ts", package / "scripts/filter-diff.ts")
    shutil.copy2(ROOT / "scripts/run-provider.ts", package / "scripts/run-provider.ts")
    (package / "quill.config").write_text("CODEX_FALLBACK_MODEL=\n")

    _git(repo, "init", "-q", "-b", "main", str(repo), cwd=root)
    _git(repo, "config", "user.name", "Worktree Test")
    _git(repo, "config", "user.email", "test@example.com")
    (repo / "file").write_text("initial\n")
    _git(repo, "add", "file")
    _git(repo, "commit", "-qm", "Initial")
    _write_script(bin_dir / "codex", r'''
prompt = sys.stdin.read()
(root / 'prompt').write_text(prompt)
if (root / 'fail-provider').exists(): sys.exit(1)
Path(sys.argv[sys.argv.index('-o') + 1]).write_text((root / 'proposal').read_text())
''')
    (root / "proposal").write_text("Branch: issue/retries\nExisting: -\nReason: A focused branch for retry behavior.\n")
    _write_script(package / ".deps/fzf/fzf", r'''
assert not os.environ.get('FZF_DEFAULT_OPTS')
options = sys.stdin.read().splitlines()
with (root / 'previews').open('a') as f:
    f.write(Path(os.environ['QUILL_WORKTREE_PREVIEW']).read_text())
actions = (root / 'actions').read_text().splitlines()
action = actions.pop(0)
(root / 'actions').write_text('\n'.join(actions))
if action == 'esc': print('esc\n')
else:
    assert action in options
    print('\n' + action)
''')


def _base_fixture_root():
    global _BASE_FIXTURE_TEMP
    with _BASE_FIXTURE_LOCK:
        if _BASE_FIXTURE_TEMP is None:
            temp = tempfile.TemporaryDirectory(prefix="quill-worktree-base-")
            try:
                _populate_fixture(Path(temp.name).resolve())
            except BaseException:
                temp.cleanup()
                raise
            _BASE_FIXTURE_TEMP = temp
            atexit.register(temp.cleanup)
        return Path(_BASE_FIXTURE_TEMP.name).resolve()


class WorktreeContracts(unittest.TestCase):
    def setUp(self):
        base_fixture = _base_fixture_root()
        self.temp = tempfile.TemporaryDirectory(prefix="quill-worktree-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        shutil.copytree(base_fixture, self.root, dirs_exist_ok=True)
        self.repo = self.root / "project with spaces"
        self.package = self.root / "package"
        self.bin = self.root / "bin"
        self.env = dict(os.environ, WT_TEST_ROOT=str(self.root), PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                        XDG_CACHE_HOME=str(self.root / "cache"), XDG_CONFIG_HOME=str(self.root / "config"),
                        FZF_DEFAULT_OPTS="--filter=Create")

    def script(self, path, body):
        _write_script(path, body)

    def git(self, *args, cwd=None):
        return _git(self.repo, *args, cwd=cwd)

    def run_quill(self, *args, ok=True, cwd=None):
        result = self.run_quill_process(*args, cwd=cwd)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def run_quill_process(self, *args, cwd=None):
        return subprocess.run([str(self.package / "quill"), "worktree", *args], cwd=cwd or self.repo,
                              env=self.env, text=True, capture_output=True, timeout=20)

    def fail_git(self, condition, message, status):
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if {condition}:
    print({message.rstrip()!r}, file=sys.stderr)
    sys.exit({status})
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

    def create(self, name="feature", cwd=None):
        self.run_quill("create", "--branch", name, "--from", "HEAD", "--no-preview", cwd=cwd)
        return self.repo / ".worktrees" / name

    def remote(self):
        remote = self.root / "remote.git"
        self.git("init", "-q", "--bare", str(remote))
        self.git("symbolic-ref", "HEAD", "refs/heads/main", cwd=remote)
        self.git("remote", "add", "origin", str(remote))
        self.git("push", "-qu", "origin", "main")
        return remote

    def use_path_without_gh(self):
        git_only_path = self.root / "offline-bin"
        git_only_path.mkdir()
        for tool in ("awk", "dirname", "git", "mkdir", "mktemp", "rm", "tr"):
            (git_only_path / tool).symlink_to(shutil.which(tool))
        self.env["PATH"] = str(git_only_path)

    def preview(self, actions, *args, edit=None):
        (self.root / "actions").write_text("\n".join(actions))
        master, slave = pty.openpty()
        process = subprocess.Popen([str(self.package / "quill"), "worktree", "create", *args], cwd=self.repo,
                                   env=self.env, stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        output = bytearray()
        try:
            deadline = time.monotonic() + 20
            while process.poll() is None:
                self.assertLess(time.monotonic(), deadline, output.decode(errors="replace"))
                if select.select([master], [], [], 0.1)[0]:
                    try:
                        output.extend(os.read(master, 65536))
                    except OSError:
                        break
                if edit is not None and b"Task description" in output:
                    os.write(master, (edit + "\n").encode())
                    edit = None
            self.assertEqual(process.wait(timeout=5), 0, output.decode(errors="replace"))
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            os.close(master)

    def test_local_creation_links_to_main_and_preserves_ignore_and_index(self):
        (self.repo / ".gitignore").write_text("cache/")
        index = self.git("write-tree")
        target = self.create("feature/café")
        self.assertEqual((self.repo / ".gitignore").read_text(), "cache/\n/.worktrees/\n")
        self.assertEqual(self.git("write-tree"), index)
        common = self.git("rev-parse", "--path-format=absolute", "--git-common-dir", cwd=target)
        self.assertEqual(Path(common), self.repo / ".git")
        self.assertEqual(self.git("branch", "--show-current", cwd=target), "feature/café")
        self.create("second", cwd=target)
        self.assertTrue((self.repo / ".worktrees/second").is_dir())
        self.assertFalse((target / ".worktrees").exists())
        self.assertEqual((self.repo / ".gitignore").read_text().count("/.worktrees/"), 1)

    def test_ignore_notice_prints_only_when_create_changes_the_root_ignore(self):
        notice = "The root .gitignore update is not staged or committed."
        first = self.run_quill("create", "--branch", "one", "--from", "HEAD", "--no-preview")
        self.assertIn(notice, first)
        second = self.run_quill("create", "--branch", "two", "--from", "HEAD", "--no-preview")
        self.assertNotIn(notice, second)

    def test_ai_reads_instructions_and_proposes_branch(self):
        (self.repo / "AGENTS.md").write_text("Branch names use fix/ for defects.\n")
        self.run_quill("create", "pr", "--from", "HEAD", "--no-preview")
        self.assertTrue((self.repo / ".worktrees/issue/retries").is_dir())
        self.assertIn("Branch names use fix/", (self.root / "prompt").read_text())
        self.assertIn("Task: pr", (self.root / "prompt").read_text())
        self.assertIn("feature, issue, change-request, release", (self.root / "prompt").read_text())

    def test_scripted_names_create_without_a_provider_a_preview_or_a_tty(self):
        def forbidden(tool):
            return f"(root / {tool!r}).touch()\nsys.exit(1)\n"

        self.script(self.bin / "codex", forbidden("ai-called"))
        self.script(self.package / ".deps/fzf/fzf", forbidden("fzf-called"))
        for args, branch in (
            (("--kind", "feature", "--topic", "parser-retries"), "feature/parser-retries"),
            (("--prefix", "mst-ctrl", "--topic", "battle-choice"), "mst-ctrl/battle-choice"),
            (("--prefix", "release/0.8.0", "--topic", "notes"), "release/0.8.0/notes"),
            (("--kind", "release", "--topic", "notes-2"), "release/notes-2"),
            (("--branch", "fix/retries"), "fix/retries"),
        ):
            with self.subTest(args=args):
                output = self.run_quill("create", *args, "--from", "HEAD")
                self.assertIn(f"Branch: {branch}", output.splitlines())
                self.assertEqual(self.git("branch", "--show-current", cwd=self.repo / ".worktrees" / branch), branch)
        self.assertFalse((self.root / "ai-called").exists())
        self.assertFalse((self.root / "fzf-called").exists())

    def test_ai_supplies_topic_for_a_selected_kind_or_prefix(self):
        for flag, namespace in (("--kind", "issue"), ("--prefix", "team/parser")):
            with self.subTest(flag=flag):
                (self.root / "proposal").write_text("Topic: retries-502\nExisting: -\nReason: Covers retry failures.\n")
                output = self.run_quill("create", flag, namespace, "retries fail on 502", "--from", "HEAD", "--no-preview")
                self.assertIn(f"Branch: {namespace}/retries-502", output.splitlines())
                self.assertTrue((self.repo / ".worktrees" / namespace / "retries-502").is_dir())

    def test_invalid_naming_options_do_not_change_repository_state(self):
        self.remote()
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        config = self.git("config", "--local", "--list")
        refs = self.git("show-ref")
        bad_topics = ("Two", "two_words", "two/words", "two--words", "two-", "two words")
        for args, reason in (
            (("--kind", "other", "--topic", "one"), "--kind"),
            (("--kind", "-feature", "--topic", "one"), "--kind requires a value"),
            (("--kind", "issue", "--prefix", "team"), "--kind"),
            (("--branch", "one", "--kind", "issue"), "--branch"),
            (("--branch", "one", "--prefix", "team"), "--branch"),
            (("--branch", "one", "--topic", "two"), "--branch"),
            (("--topic", "retry-502"), "--topic"),
            (("--prefix", "team/", "--topic", "one"), "branch name"),
            *((("--kind", "issue", "--topic", topic), "--topic") for topic in bad_topics),
        ):
            with self.subTest(args=args):
                result = subprocess.run([str(self.package / "quill"), "worktree", "create", *args, "--no-preview"],
                                        cwd=self.repo, env=self.env, capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(len(result.stderr.splitlines()), 1)
                self.assertTrue(result.stderr.startswith("Creation blocked: "), result.stderr)
                self.assertIn(reason, result.stderr)
                self.assertEqual(self.git("config", "--local", "--list"), config)
                self.assertEqual(self.git("show-ref"), refs)
                self.assertFalse((self.repo / ".gitignore").exists())
                self.assertFalse((self.repo / ".worktrees").exists())
                self.assertFalse((self.root / "prompt").exists())

    def test_ai_output_must_use_a_supported_kind_and_kebab_case_topic(self):
        for branch in ("fix/retries", "feature/Two", "release/0.8.0/notes"):
            with self.subTest(branch=branch):
                (self.root / "proposal").write_text(f"Branch: {branch}\nExisting: -\nReason: Retry failures.\n")
                self.run_quill("create", "retries fail on 502", "--from", "HEAD", "--no-preview", ok=False)
                self.assertFalse((self.repo / ".worktrees").exists())
                self.assertFalse((self.repo / ".gitignore").exists())

    def test_default_base_is_fetched_remote_head_and_new_branch_has_no_upstream(self):
        remote = self.remote()
        clone = self.root / "other"
        self.git("clone", "-q", str(remote), str(clone))
        self.git("config", "user.name", "Other", cwd=clone)
        self.git("config", "user.email", "other@example.com", cwd=clone)
        (clone / "new").write_text("remote update")
        self.git("add", "new", cwd=clone)
        self.git("commit", "-qm", "Remote update", cwd=clone)
        self.git("push", "-q", cwd=clone)
        self.git("branch", "origin/main")  # A local branch must not shadow the remote ref.
        output = self.run_quill("create", "--branch", "new-feature", "--no-preview")
        target = self.repo / ".worktrees/new-feature"
        remote_head = self.git("rev-parse", "HEAD", cwd=clone)
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=target), remote_head)
        self.assertEqual(self.git("for-each-ref", "--format=%(upstream)", "refs/heads/new-feature"), "")
        self.assertIn("Base: main", output.splitlines())
        self.assertEqual(self.git("config", "--local", "--get", "branch.new-feature.quill-base"), "main")
        self.assertEqual(self.git("config", "--local", "--get", "branch.new-feature.quill-start"), remote_head)

    def test_local_branch_refs_and_attached_head_record_the_base_and_start(self):
        self.git("branch", "selected/base")
        current = self.root / "current"
        self.git("worktree", "add", "-q", "-b", "current/base", str(current))
        self.git("commit", "-qm", "Current work", "--allow-empty", cwd=current)
        for ref, base, branch in (
            ("selected/base", "selected/base", "feature/short-ref"),
            ("refs/heads/selected/base", "selected/base", "feature/full-ref"),
            ("HEAD", "current/base", "feature/attached-head"),
        ):
            with self.subTest(ref=ref):
                output = self.run_quill("create", "--branch", branch, "--from", ref, cwd=current)
                start = self.git("rev-parse", "refs/heads/" + base)
                self.assertIn(f"Base: {base}", output.splitlines())
                self.assertEqual(self.git("config", "--local", "--get", f"branch.{branch}.quill-base"), base)
                self.assertEqual(self.git("config", "--local", "--get", f"branch.{branch}.quill-start"), start)
                self.assertEqual(self.git("rev-parse", "refs/heads/" + branch), start)

    def test_commit_tag_and_detached_head_print_no_base_and_write_no_record(self):
        commit = self.git("rev-parse", "HEAD")
        self.git("tag", "snapshot")
        self.git("switch", "-q", "--detach")
        for ref, branch in ((commit, "from-commit"), ("snapshot", "from-tag"), ("HEAD", "from-detached")):
            with self.subTest(ref=ref):
                output = self.run_quill("create", "--branch", branch, "--from", ref)
                self.assertIn(f"No base recorded: {ref} is not a branch.", output.splitlines())
                self.assertNotIn("Base:", output)
                self.assertEqual(self.git("rev-parse", "refs/heads/" + branch), commit)
                config = self.git("config", "--local", "--list").splitlines()
                self.assertFalse(any(line.startswith(f"branch.{branch}.quill-") for line in config), config)

    def test_failed_base_write_keeps_the_worktree_without_a_partial_record(self):
        branch = "feature/kept"
        target = self.repo / ".worktrees" / branch
        config = self.git("config", "--local", "--list")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f"""
if 'config' in sys.argv and 'branch.{branch}.quill-base' in sys.argv:
    (root / 'base-write-failed').touch()
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
""")
        output = self.run_quill("create", "--branch", branch, "--from", "HEAD", ok=False)
        self.assertTrue((self.root / "base-write-failed").exists())
        self.assertEqual(self.git("config", "--local", "--list"), config)
        self.assertEqual(sorted(path.name for path in (self.repo / ".git").glob("config*")), ["config"])
        self.assertEqual(self.git("symbolic-ref", "HEAD", cwd=target), f"refs/heads/{branch}")
        self.assertIn(
            f"Creation blocked: could not write the base record. Kept worktree {target} on branch {branch}. Check the repository Git config.",
            output.splitlines(),
        )

    def test_base_record_respects_an_existing_git_config_lock(self):
        lock = self.repo / ".git/config.lock"
        lock.touch()
        config = Path(self.env["XDG_CONFIG_HOME"]) / "quillmit/quill.config"
        config.parent.mkdir(parents=True)
        config.write_text("setopt clobber_empty\n")
        output = self.run_quill("create", "--branch", "feature/locked", "--from", "HEAD", ok=False)
        self.assertIn("could not write the base record", output)
        self.assertEqual(lock.read_bytes(), b"")
        self.assertNotIn("branch.feature/locked.quill-", self.git("config", "--local", "--list"))
        self.assertTrue((self.repo / ".worktrees/feature/locked").is_dir())

    def test_local_repo_requires_explicit_base(self):
        output = self.run_quill("create", "--branch", "feature", "--no-preview", ok=False)
        self.assertIn("--from HEAD", output)
        self.assertFalse((self.repo / ".gitignore").exists())

    def test_invalid_proposals_and_provider_failure_do_not_mutate_repo(self):
        for response in ("", "Branch: ../../escape\nExisting: -\nReason: invalid\n", "Branch: feature/safe\nExisting: invented\nReason: invalid\n"):
            with self.subTest(response=response):
                (self.root / "proposal").write_text(response)
                self.run_quill("create", "some task", "--from", "HEAD", "--no-preview", ok=False)
                self.assertFalse((self.repo / ".worktrees").exists())
                self.assertFalse((self.repo / ".gitignore").exists())
        (self.root / "fail-provider").touch()
        self.run_quill("create", "some task", "--from", "HEAD", "--no-preview", ok=False)
        self.assertFalse((self.repo / ".gitignore").exists())

    def test_destination_and_ignore_symlinks_are_refused(self):
        outside = self.root / "outside"
        outside.mkdir()
        (self.repo / ".worktrees").symlink_to(outside, target_is_directory=True)
        self.run_quill("create", "--branch", "one", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual(list(outside.iterdir()), [])
        (self.repo / ".worktrees").unlink()
        (outside / "ignore").write_text("keep")
        (self.repo / ".gitignore").symlink_to(outside / "ignore")
        self.run_quill("create", "--branch", "one", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual((outside / "ignore").read_text(), "keep")

    def test_existing_branch_and_destination_are_preserved(self):
        target = self.create()
        head = self.git("rev-parse", "feature")
        self.run_quill("create", "--branch", "feature", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual(self.git("rev-parse", "feature"), head)
        self.assertTrue(target.is_dir())
        occupied = self.repo / ".worktrees/occupied"
        occupied.mkdir()
        (occupied / "keep").write_text("keep")
        self.run_quill("create", "--branch", "occupied", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual((occupied / "keep").read_text(), "keep")

    def test_cancel_and_existing_suggestion_do_not_create(self):
        self.preview(["Cancel"], "some task", "--from", "HEAD")
        self.assertFalse((self.repo / ".worktrees").exists())
        existing = self.create("existing")
        (self.root / "proposal").write_text("Branch: feature/new-task\nExisting: existing\nReason: Related task.\n")
        self.preview(["Use existing worktree"], "some task", "--from", "HEAD")
        self.assertTrue(existing.is_dir())
        self.assertFalse((self.repo / ".worktrees/feature/new-task").exists())

    def test_preview_edit_and_approval(self):
        self.preview(["esc", "Create worktree"], "first task", "--from", "HEAD", edit="revised task")
        self.assertTrue((self.repo / ".worktrees/issue/retries").is_dir())
        self.assertIn("Task: revised task", (self.root / "prompt").read_text())
        self.assertIn("Path:", (self.root / "previews").read_text())

    def test_local_removal_preserves_committed_branch(self):
        target = self.create()
        (target / "file").write_text("local work")
        self.git("commit", "-qam", "Local work", cwd=target)
        head = self.git("rev-parse", "HEAD", cwd=target)
        self.run_quill("remove", str(target), cwd=target)
        self.assertFalse(target.exists())
        self.assertEqual(self.git("rev-parse", "feature"), head)
        self.assertNotIn(str(target), self.git("worktree", "list", "--porcelain"))

    def test_plain_removal_keeps_exact_output_and_branch(self):
        target = self.create()
        head = self.git("rev-parse", "feature")
        self.assertEqual(self.run_quill("remove", "feature"),
                         f"Removed worktree: {target}\nPreserved local branch: feature\nMain worktree: {self.repo}\n")
        self.assertFalse(target.exists())
        self.assertEqual(self.git("rev-parse", "feature"), head)

    def test_plain_removal_warns_and_continues_after_optional_git_read_failures(self):
        self.remote()
        scenarios = (
            ("feature/remote", 'sys.argv[-1:] == ["remote"]', "Simulated remote listing failure\n", 1),
            ("feature/rev-list", '"rev-list" in sys.argv and "--count" in sys.argv',
             "Simulated rev-list failure\n", 1),
            ("feature/status", '"status" in sys.argv and "--porcelain=v1" in sys.argv',
             "Simulated status failure\n", 2),
        )
        for branch, command, warning, occurrences in scenarios:
            with self.subTest(branch=branch):
                target = self.create(branch)
                self.git("push", "-qu", "origin", branch, cwd=target)
                head = self.git("rev-parse", branch)
                self.fail_git(f"{command} and {str(target)!r} in sys.argv", warning, 47)

                result = self.run_quill_process("remove", branch)

                self.assertEqual(result.returncode, 0)
                self.assertEqual(result.stdout, f"Removed worktree: {target}\nPreserved local branch: {branch}\nMain worktree: {self.repo}\n")
                self.assertEqual(result.stderr, warning * occurrences)
                self.assertFalse(target.exists())
                self.assertEqual(self.git("rev-parse", branch), head)

    def test_plain_removal_preserves_worktree_after_removal_and_ignore_read_failures(self):
        scenarios = (
            ("feature/worktree-remove", '"worktree" in sys.argv and "remove" in sys.argv and '
             'sys.argv[-2:] == ["--", {target!r}]', 48, "Simulated worktree removal failure\n"),
            ("feature/ignored-files", '"ls-files" in sys.argv and "--ignored" in sys.argv and '
             '{target!r} in sys.argv', 47, "Simulated ignored-file listing failure\n"),
        )
        for branch, command, status, failure in scenarios:
            with self.subTest(branch=branch):
                target = self.create(branch)
                head = self.git("rev-parse", branch)
                self.fail_git(command.format(target=str(target)), failure, status)

                result = self.run_quill_process("remove", branch)

                self.assertEqual(result.returncode, status)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr, failure)
                self.assertTrue(target.is_dir())
                self.assertEqual(self.git("rev-parse", branch), head)

    def commit_worktree_change(self, target):
        (target / "file").write_text("branch work\n")
        self.git("commit", "-qam", "Branch work", cwd=target)
        return self.git("rev-parse", "HEAD", cwd=target)

    def github_remote(self):
        if "github" not in self.git("remote").splitlines():
            self.git("remote", "add", "github", "git@github.com:quill-tests/example.git")

    def fake_merged_prs(self, *tips, base="main", branch="feature"):
        remotes = self.git("remote").splitlines()
        try:
            selected = self.git("config", "--get", f"branch.{base}.remote")
        except subprocess.CalledProcessError:
            selected = "origin" if "origin" in remotes else (remotes[0] if len(remotes) == 1 else "")
        if not selected:
            selected = "github"
            self.github_remote()
        else:
            url = self.git("remote", "get-url", selected)
            if not url.startswith("git@github.com:"):
                self.git("remote", "set-url", selected, "git@github.com:quill-tests/example.git")
                self.script(self.bin / "ssh", f'''
command = sys.argv[-1].split()[0]
os.execvp(command, [command, {url!r}])
''')
        response = "\n".join(tips)
        self.script(self.bin / "gh", f'''
if sys.argv[1:] == ["repo", "set-default", "--view"]:
    sys.exit(0)
assert sys.argv[1:3] == ["pr", "list"]
for flag, value in {{"--head": {branch!r}, "--base": {base!r}, "--state": "merged"}}.items():
    assert sys.argv[sys.argv.index(flag) + 1] == value
(root / "gh-called").touch()
print({response!r})
''')

    def fail_verbose_remote_listing(self):
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[-2:] == ["remote", "-v"]:
    print("fake git failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

    def assert_branch_removed(self, target, branch="feature"):
        self.assertFalse(target.exists())
        self.assertNotIn(f"refs/heads/{branch}", self.git("for-each-ref", "--format=%(refname)", "refs/heads").splitlines())

    def run_sweep(self, *args, status=0, cwd=None):
        result = subprocess.run([str(self.package / "quill"), "worktree", "sweep", *args],
                                cwd=cwd or self.repo, env=self.env, stdin=subprocess.DEVNULL,
                                text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return result

    def test_sweep_pull_updates_main_before_retiring_and_runs_hook_from_linked_repo(self):
        self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        hook = self.repo / ".git/hooks/post-merge"
        hook.write_text("#!/bin/sh\ntouch " + str(self.root / "hook-ran") + "\n")
        hook.chmod(0o755)
        result = self.run_sweep("--pull", "--repo", str(target), cwd=self.root)
        self.assertEqual(result.stdout, "Pulled main from origin/main.\nswept feature\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main"), tip)
        self.assertEqual(self.git("rev-parse", "origin/main"), tip)
        self.assertTrue((self.root / "hook-ran").exists())
        self.assert_branch_removed(target)

    def test_sweep_pull_from_linked_worktree_updates_main(self):
        self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        result = self.run_sweep("--pull", cwd=target)
        self.assertEqual(result.stdout, "Pulled main from origin/main.\nswept feature\n")
        self.assertEqual(self.git("rev-parse", "main"), tip)
        self.assert_branch_removed(target)

    def test_sweep_pull_uses_its_own_fetch_when_another_fetch_runs(self):
        self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        tree = self.git("rev-parse", "main^{tree}")
        other = self.git("commit-tree", tree, "-p", "main", "-m", "Other")
        self.git("push", "origin", f"{other}:refs/heads/other")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
import subprocess
args = sys.argv[1:]
if len(args) >= 4 and args[:3] == ["-C", {str(self.repo)!r}, "fetch"] and any(
    arg.lstrip("+") == "refs/heads/main" or arg.lstrip("+").startswith("refs/heads/main:") for arg in args
):
    result = subprocess.run([{real_git!r}, *args])
    if result.returncode == 0:
        for arg in args:
            if arg.lstrip("+").startswith("refs/heads/main:"):
                (root / "pull-ref").write_text(arg.split(":", 1)[1])
        subprocess.run([{real_git!r}, "-C", {str(self.repo)!r}, "fetch", "-q", "origin", "refs/heads/other"], check=True)
        (root / "concurrent-fetch").touch()
    sys.exit(result.returncode)
os.execv({real_git!r}, [{real_git!r}, *args])
''')
        self.run_sweep("--pull")
        self.assertTrue((self.root / "concurrent-fetch").exists())
        self.assertEqual(self.git("rev-parse", "main"), tip)
        self.assert_branch_removed(target)
        ref = (self.root / "pull-ref").read_text()
        self.assertNotEqual(subprocess.run([real_git, "show-ref", "--verify", "--quiet", ref], cwd=self.repo).returncode, 0)

    def test_sweep_pull_removes_temporary_ref_after_failed_merge(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        (self.repo / "file").write_text("uncommitted\n")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
for arg in sys.argv[1:]:
    if arg.lstrip("+").startswith("refs/heads/main:refs/worktree/quill-pull/"):
        (root / "pull-ref").write_text(arg.split(":", 1)[1])
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.run_sweep("--pull", status=1)
        ref = (self.root / "pull-ref").read_text()
        self.assertNotEqual(subprocess.run([real_git, "show-ref", "--verify", "--quiet", ref], cwd=self.repo).returncode, 0)

    def test_sweep_does_not_remove_an_inherited_temporary_ref(self):
        ref = "refs/worktree/quill-pull/unrelated"
        self.git("update-ref", ref, "HEAD")
        self.env["WT_PULL_REF"] = ref
        self.run_sweep()
        self.assertEqual(self.git("rev-parse", ref), self.git("rev-parse", "HEAD"))

    def test_sweep_pull_does_not_remove_a_ref_reserved_by_another_invocation(self):
        self.remote()
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
import subprocess
args = sys.argv[1:]
refs = [arg for arg in args if arg.startswith("refs/worktree/quill-pull/")]
if refs and ("show-ref" in args or ("update-ref" in args and "-d" not in args)):
    ref = refs[0]
    (root / "raced-ref").write_text(ref)
    subprocess.run([{real_git!r}, "-C", {str(self.repo)!r}, "update-ref", ref, "HEAD"], check=True)
    if "show-ref" in args: sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *args])
''')
        result = self.run_quill_process("sweep", "--pull")
        self.assertNotEqual(result.returncode, 0)
        ref = (self.root / "raced-ref").read_text()
        self.assertEqual(self.git("rev-parse", ref), self.git("rev-parse", "HEAD"))

    def test_sweep_pull_up_to_date_and_missing_cached_tracking_ref(self):
        self.remote()
        self.git("tag", "main")
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        result = self.run_sweep("--pull")
        self.assertEqual(result.stdout, "main is up to date with origin/main.\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")

    def test_sweep_pull_refuses_dirty_worktree_without_autostashing(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        self.git("config", "merge.autostash", "true")
        (self.repo / "file").write_text("uncommitted\n")
        before = self.git("rev-parse", "main")
        result = self.run_sweep("--pull", status=1)
        self.assertIn("Sweep blocked:", result.stderr)
        self.assertEqual(self.git("rev-parse", "main"), before)
        self.assertEqual((self.repo / "file").read_text(), "uncommitted\n")
        self.assertEqual(self.git("stash", "list"), "")
        self.assertTrue(target.is_dir())

    def test_sweep_pull_accepts_an_upstream_outside_heads(self):
        self.remote()
        self.git("tag", "-a", "upstream", "-m", "Upstream")
        self.git("push", "origin", "refs/tags/upstream")
        self.git("config", "branch.main.merge", "refs/tags/upstream")
        result = self.run_sweep("--pull")
        self.assertEqual(result.stdout, "main is up to date with origin/refs/tags/upstream.\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")

    def test_sweep_pull_refuses_divergence_even_when_rebase_is_configured(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        (self.repo / "other").write_text("local\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Local")
        self.git("config", "pull.rebase", "true")
        before = self.git("rev-parse", "main")
        result = self.run_sweep("--pull", status=1)
        self.assertIn("Sweep blocked:", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(self.git("rev-parse", "main"), before)
        self.assertTrue(target.is_dir())

    def test_sweep_pull_refuses_fetch_mapping_that_would_overwrite_checked_out_main(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        (self.repo / "other").write_text("local\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Local")
        before = self.git("rev-parse", "main")
        self.git("config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/heads/main")
        result = self.run_sweep("--pull", status=1)
        self.assertIn("Sweep blocked:", result.stderr)
        self.assertEqual(self.git("rev-parse", "main"), before)
        self.assertTrue(target.is_dir())

    def test_sweep_pull_refuses_detached_and_no_upstream_without_sweeping(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        for detached in (False, True):
            if detached:
                self.git("checkout", "--detach", "-q")
            result = self.run_sweep("--pull", status=1)
            self.assertIn("Sweep blocked:", result.stderr)
            self.assertEqual(result.stdout, "")
            self.assertTrue(target.is_dir())

    def test_sweep_pull_reports_malformed_upstream_without_git_usage(self):
        self.remote()
        self.git("config", "branch.main.merge", "--branch")
        result = self.run_sweep("--pull", status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep blocked: main has no single configured upstream. Configure an upstream before pulling.\n")

    def test_sweep_pull_and_dry_run_refuses_before_any_effects(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main")
        before = self.git("rev-parse", "main")
        tracking = self.git("rev-parse", "origin/main")
        result = self.run_sweep("--pull", "--dry-run", status=1)
        self.assertIn("Sweep blocked:", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(self.git("rev-parse", "main"), before)
        self.assertEqual(self.git("rev-parse", "origin/main"), tracking)
        self.assertTrue(target.is_dir())

    def test_sweep_retires_merged_worktree_and_branch_only_then_has_nothing_to_sweep(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("branch", "branch.only", "feature")
        self.git("config", "branch.branch.only.quill-base", "main")
        self.git("config", "branch.branch.only.quill-start", self.git("rev-parse", "main"))
        self.git("branch", "unrecorded", "feature")
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        self.script(self.bin / "codex", "(root / 'ai-called').touch()\nsys.exit(1)\n")
        self.script(self.package / ".deps/fzf/fzf", "(root / 'fzf-called').touch()\nsys.exit(1)\n")

        result = self.run_sweep()
        self.assertEqual(result.stdout, "swept branch.only\nswept feature\n")
        self.assertEqual(result.stderr, "")
        self.assert_branch_removed(target)
        self.assertEqual(self.git("branch", "--list", "branch.only", "unrecorded"), "unrecorded")
        self.assertEqual(self.run_sweep().stdout, "Nothing to sweep.\n")
        self.assertFalse((self.root / "ai-called").exists())
        self.assertFalse((self.root / "fzf-called").exists())

    def test_sweep_keeps_fresh_legacy_and_missing_base_branches(self):
        self.remote()
        fresh = self.create_land_worktree("fresh")
        legacy = self.create("legacy")
        tip = self.commit_worktree_change(legacy)
        self.git("merge", "--no-ff", "-m", "Merged legacy locally", "legacy")
        self.git("config", "--unset", "branch.legacy.quill-base")
        self.git("config", "--unset", "branch.legacy.quill-start")
        self.git("config", "branch.legacy.drive-base", "main")
        missing = self.create("missing")
        self.git("commit", "--allow-empty", "-qm", "Missing base work", cwd=missing)
        self.git("config", "branch.missing.quill-base", "gone")
        self.fake_merged_prs(self.git("rev-parse", "main^"), branch="legacy")

        result = self.run_sweep()
        self.assertEqual(result.stdout, "kept fresh: no commits yet\n"
                         "kept legacy: no start recorded; merge unconfirmed\nkept missing: base gone not found\n"
                         "Nothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(all(path.is_dir() for path in (fresh, legacy, missing)))
        self.assertEqual(self.git("rev-parse", "refs/heads/legacy"), tip)
        self.assertTrue((self.root / "gh-called").exists())

        self.fake_merged_prs(tip, branch="legacy")
        result = self.run_sweep()
        self.assertIn("swept legacy\n", result.stdout)
        self.assert_branch_removed(legacy, "legacy")

    def test_sweep_dry_run_fetches_once_without_changing_refs_or_ignored_files(self):
        remote = self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main", cwd=target)
        self.git("push", "origin", "feature", cwd=target)
        self.git("update-ref", "refs/remotes/origin/main", self.git("rev-parse", "main"))
        self.git("update-ref", "-d", "refs/remotes/origin/feature")
        exclude = Path(self.git("rev-parse", "--path-format=absolute", "--git-path", "info/exclude"))
        with exclude.open("a") as patterns:
            patterns.write("\ncache\n")
        (target / "cache").write_text("preserve until retirement")
        refs = self.git("show-ref")
        config = self.git("config", "--local", "--list")
        remote_before = self.git("show-ref", cwd=remote)
        self.script(remote / "hooks/pre-receive", "(root / 'remote-write').touch()\n")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "fetch" in sys.argv:
    with (root / "fetches").open("a") as log:
        log.write("fetch\\n")
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        blocked = self.run_sweep("--dry-run", "--delete-remote")
        self.assertEqual(blocked.stdout, "kept feature: ignored files (pass --discard-ignored)\n"
                         "Nothing to sweep.\n")
        preview = self.run_sweep("--dry-run", "--delete-remote", "--discard-ignored")
        self.assertEqual(preview.stdout, "Would delete remote branch: origin/feature\nwould sweep feature\n")
        self.assertEqual(preview.stderr, "")
        self.assertEqual((target / "cache").read_text(), "preserve until retirement")
        self.assertEqual(self.git("show-ref"), refs)
        self.assertEqual(self.git("config", "--local", "--list"), config)
        self.assertEqual(self.git("show-ref", cwd=remote), remote_before)
        self.assertFalse((self.root / "remote-write").exists())
        self.assertEqual((self.root / "fetches").read_text(), "fetch\nfetch\n")

        removed = self.run_sweep("--delete-remote", "--discard-ignored")
        self.assertIn("Discarding ignored: 1 files in cache\n", removed.stdout)
        self.assertIn("Deleted remote branch: origin/feature\n", removed.stdout)
        self.assertTrue(removed.stdout.endswith("swept feature\n"), removed.stdout)
        self.assert_branch_removed(target)
        self.assertNotIn("refs/heads/feature", self.git("show-ref", cwd=remote))
        self.assertTrue((self.root / "remote-write").exists())
        self.assertEqual((self.root / "fetches").read_text(), "fetch\nfetch\nfetch\n")

    def test_sweep_dry_run_preserves_branches_when_preview_output_cannot_be_written(self):
        remote = self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        self.git("push", "origin", "feature", cwd=target)

        config = Path(self.env["XDG_CONFIG_HOME"]) / "quillmit/quill.config"
        config.parent.mkdir(parents=True)
        config.write_text((self.package / "quill.config").read_text() + """
print() {
  [[ "$*" != *"Would delete remote branch:"* ]] || return 1
  builtin print "$@"
}
""")

        result = self.run_sweep("--dry-run", "--delete-remote")

        self.assertEqual(result.stdout, "would sweep feature\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertEqual(self.git("rev-parse", "feature", cwd=remote), tip)

    def test_sweep_reports_once_when_no_remote_can_be_selected_for_fetch(self):
        self.git("remote", "add", "backup", str(self.root / "missing-backup.git"))
        self.git("remote", "add", "mirror", str(self.root / "missing-mirror.git"))
        for branch in ("a", "b"):
            target = self.create(branch)
            self.git("commit", "--allow-empty", "-qm", f"Work on {branch}", cwd=target)
            self.git("merge", "--no-ff", "-m", f"Merge {branch}", branch)

        result = self.run_sweep("--dry-run")
        self.assertEqual(result.stdout, "Note: several remotes and no origin; merge ancestry is checked against local refs only.\n"
                         "would sweep a\nwould sweep b\n")
        self.assertEqual(result.stderr, "")

    def test_sweep_keeps_a_worktree_locked_before_the_remote_push(self):
        remote = self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("push", "origin", "feature", cwd=target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "ls-remote" in sys.argv and sys.argv[-1] == "refs/heads/feature":
    import subprocess
    subprocess.run([{real_git!r}, "-C", {str(self.repo)!r}, "worktree", "lock", {str(target)!r}], check=True)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "kept feature: the worktree is locked\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "refs/heads/feature", cwd=remote), tip)
        self.assertEqual(self.git("rev-parse", "refs/heads/feature"), tip)
        self.assertTrue(target.is_dir())

    def test_sweep_stops_if_a_worktree_is_locked_during_remote_deletion_and_can_retry(self):
        remote = self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("push", "origin", "feature", cwd=target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        later = self.create("z")
        self.git("commit", "--allow-empty", "-qm", "Later work", cwd=later)
        self.git("merge", "--no-ff", "-m", "Merged later work", "z")
        self.script(self.repo / ".git/hooks/pre-push", f'''
import subprocess
subprocess.run(["git", "worktree", "lock", {str(target)!r}], check=True)
''')

        result = self.run_sweep("--delete-remote", status=1)
        self.assertEqual(result.stdout, "Deleted remote branch: origin/feature\n")
        self.assertEqual(result.stderr, "Sweep blocked: local removal checks failed after deleting origin/feature. "
                         "Check the local branch and worktree, then retry.\n")
        self.assertEqual(self.git("branch", "--list", "feature", cwd=remote), "")
        self.assertEqual(self.git("rev-parse", "refs/heads/feature"), tip)
        self.assertTrue(target.is_dir())
        self.assertTrue(later.is_dir())

        self.git("worktree", "unlock", str(target))
        retry = self.run_sweep("--delete-remote")
        self.assertEqual(retry.stdout, "swept feature\nswept z\n")
        self.assertEqual(retry.stderr, "")
        self.assert_branch_removed(target)
        self.assert_branch_removed(later, "z")

    def test_sweep_stops_on_gh_failure_without_retiring_later_candidates(self):
        self.remote()
        unproven = self.create_land_worktree("a")
        self.commit_worktree_change(unproven)
        later = self.create("z")
        self.git("commit", "--allow-empty", "-qm", "Later work", cwd=later)
        self.git("merge", "--no-ff", "-m", "Merged later", "z")
        self.fake_merged_prs()
        self.script(self.bin / "gh", "sys.exit(1)\n")

        result = self.run_sweep(status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep failed: gh pr list exited 1.\n")
        self.assertTrue(unproven.is_dir())
        self.assertTrue(later.is_dir())

    def test_sweep_without_a_github_remote_notes_once_and_uses_ancestry(self):
        self.remote()
        for branch in ("a", "b", "legacy", "merged"):
            target = self.create(branch)
            self.git("commit", "--allow-empty", "-qm", f"Work on {branch}", cwd=target)
        self.git("config", "--unset", "branch.legacy.quill-start")
        self.git("merge", "--ff-only", "merged")
        self.script(self.bin / "gh", "(root / 'gh-called').touch()\nsys.exit(1)\n")

        result = self.run_sweep()
        self.assertEqual(result.stdout, "Note: no GitHub remote; squash merges are not detected.\n"
                         "kept a: not merged into main\nkept b: not merged into main\n"
                         "kept legacy: no start recorded; merge unconfirmed\nswept merged\n")
        self.assertEqual(result.stderr, "")
        self.assertFalse((self.root / "gh-called").exists())
        for branch in ("a", "b", "legacy"):
            self.assertTrue((self.repo / ".worktrees" / branch).is_dir())
        self.assert_branch_removed(target, "merged")

    def test_sweep_stops_on_fetch_failure(self):
        self.git("remote", "add", "origin", str(self.root / "unavailable.git"))
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")

        result = self.run_sweep(status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep blocked: Git could not fetch origin. Check the remote.\n")
        self.assertTrue(target.is_dir())

    def test_sweep_reports_missing_gh_once_and_keeps_unproven_legacy_branches(self):
        self.create("legacy-a")
        self.create("legacy-b")
        for branch in ("legacy-a", "legacy-b"):
            self.git("config", "--unset", f"branch.{branch}.quill-start")
        self.use_path_without_gh()

        result = self.run_sweep()
        self.assertEqual(result.stdout, "Note: gh not found; squash merges are not detected.\n"
                         "kept legacy-a: no start recorded; merge unconfirmed\n"
                         "kept legacy-b: no start recorded; merge unconfirmed\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")

    def test_sweep_reports_unconfirmed_merge_when_gh_finds_no_pr(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        self.git("config", "--unset", "branch.feature.quill-start")
        self.fake_merged_prs()

        result = self.run_sweep()
        self.assertEqual(result.stdout, "kept feature: no start recorded; merge unconfirmed\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(target.is_dir())

    def test_sweep_keeps_dirty_and_locked_worktrees_then_continues(self):
        dirty = self.create_land_worktree("a")
        locked = self.create("b")
        clean = self.create("c")
        for branch, target in (("a", dirty), ("b", locked), ("c", clean)):
            self.git("commit", "--allow-empty", "-qm", f"Work on {branch}", cwd=target)
            self.git("merge", "--no-ff", "-m", f"Merge {branch}", branch)
        (dirty / "pending").write_text("keep this")
        self.git("worktree", "lock", str(locked))

        result = self.run_sweep()
        self.assertEqual(result.stdout, "kept a: staged, unstaged, or untracked changes exist\n"
                         "kept b: the worktree is locked\nswept c\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue((dirty / "pending").exists())
        self.assertTrue(locked.exists())
        self.assert_branch_removed(clean, "c")

    def test_sweep_stops_when_git_cannot_read_worktree_operation_state(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "--git-path" in sys.argv and sys.argv[-1] == "MERGE_HEAD":
    print("fake git failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_sweep(status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep blocked: Git could not check for an operation in progress. Check the worktree.\n")
        self.assertTrue(target.is_dir())

    def test_sweep_stops_when_git_cannot_read_the_current_worktree_branch(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "symbolic-ref" in sys.argv and sys.argv[-1] == "HEAD":
    print("fake git failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_sweep(status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep blocked: Git could not read the worktree branch. Check the worktree.\n")
        self.assertTrue(target.is_dir())

    def test_sweep_preserves_worktree_when_branch_tip_read_fails(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        self.fail_git('sys.argv[-4:] == ["show-ref", "--verify", "--hash", "refs/heads/feature"]',
                      "fake tip read failure", 128)

        result = self.run_sweep(status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Removal blocked: the branch changed before deletion. Check its state.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_sweep_fetch_respects_repository_remote_configuration(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main", cwd=target)
        real_git = shutil.which("git")
        upload_pack = self.bin / "configured-upload-pack"
        self.script(upload_pack, f'''
(root / "configured-fetch").touch()
os.execv({real_git!r}, [{real_git!r}, "upload-pack", *sys.argv[1:]])
''')
        git_dir = self.git("rev-parse", "--absolute-git-dir")
        settings = self.root / "remote-settings"
        self.git("config", "--file", str(settings), "remote.origin.uploadpack", str(upload_pack))
        self.git("config", f"includeIf.gitdir:{git_dir}.path", str(settings))
        self.assertEqual(self.git("config", "--get", "remote.origin.uploadpack"), str(upload_pack))

        result = self.run_sweep("--dry-run", "--delete-remote")
        self.assertEqual(result.stdout, "would sweep feature\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue((self.root / "configured-fetch").exists())

    def test_sweep_proves_a_remote_tip_outside_the_fetch_snapshot_via_its_merged_pr(self):
        self.remote()
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        push_remote = self.root / "push.git"
        self.git("init", "-q", "--bare", str(push_remote))
        publisher = self.root / "publisher"
        self.git("init", "-q", "-b", "feature", str(publisher))
        self.git("-c", "user.name=Publisher", "-c", "user.email=test@example.com",
                 "commit", "--allow-empty", "-qm", "Published work", cwd=publisher)
        remote_tip = self.git("rev-parse", "HEAD", cwd=publisher)
        self.git("push", str(push_remote), "feature", cwd=publisher)
        self.git("remote", "set-url", "--push", "origin", str(push_remote))
        self.fake_merged_prs()

        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "kept feature: origin/feature is not merged into main\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "refs/heads/feature"), tip)
        self.assertTrue(target.exists())
        self.assertEqual(self.git("rev-parse", "feature", cwd=push_remote), remote_tip)

        self.fake_merged_prs(remote_tip)
        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "Deleted remote branch: origin/feature\nswept feature\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("branch", "--list", "feature", cwd=push_remote), "")
        self.assert_branch_removed(target)

    def test_sweep_reports_missing_gh_once_when_rechecking_remote_tips(self):
        self.remote()
        first = self.create_land_worktree("a")
        second = self.create("b")
        for branch, target in (("a", first), ("b", second)):
            (target / "remote-only").write_text(f"Remote work on {branch}")
            self.git("add", "remote-only", cwd=target)
            self.git("commit", "-qm", f"Remote-only commit on {branch}", cwd=target)
            self.git("push", "origin", branch, cwd=target)
            self.git("reset", "--hard", "HEAD^", cwd=target)
            self.git("commit", "--allow-empty", "-qm", f"Local work on {branch}", cwd=target)
            self.git("merge", "--no-ff", "-m", f"Merge local {branch}", branch)
        self.use_path_without_gh()

        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "Note: gh not found; squash merges are not detected.\n"
                         "kept a: origin/a is not merged into main\n"
                         "kept b: origin/b is not merged into main\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(first.exists())
        self.assertTrue(second.exists())

    def test_sweep_deletes_an_older_remote_tip_proven_by_ancestry(self):
        remote = self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature", cwd=target)
        self.git("commit", "--allow-empty", "-qm", "Further local work", cwd=target)
        self.git("merge", "--no-ff", "-m", "Merged both commits", "feature")
        self.script(self.bin / "gh", "(root / 'gh-called').touch()\nsys.exit(1)\n")

        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "Deleted remote branch: origin/feature\nswept feature\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("branch", "--list", "feature", cwd=remote), "")
        self.assertFalse((self.root / "gh-called").exists())
        self.assert_branch_removed(target)

    def test_sweep_keeps_processing_after_retiring_the_invocation_worktree(self):
        first = self.create_land_worktree("a")
        second = self.create("b")
        for branch, target in (("a", first), ("b", second)):
            self.git("commit", "--allow-empty", "-qm", f"Work on {branch}", cwd=target)
            self.git("merge", "--no-ff", "-m", f"Merge {branch}", branch)

        result = self.run_sweep(cwd=first)
        self.assertEqual(result.stdout, "swept a\nswept b\n")
        self.assertEqual(result.stderr, "")
        self.assert_branch_removed(first, "a")
        self.assert_branch_removed(second, "b")

    def test_sweep_does_not_use_origin_as_proof_for_a_base_tracking_another_remote(self):
        self.remote()
        backup = self.root / "backup.git"
        self.git("init", "-q", "--bare", str(backup))
        self.git("remote", "add", "backup", str(backup))
        self.git("push", "-u", "backup", "main")
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "origin", "feature:main", cwd=target)
        self.fake_merged_prs()

        result = self.run_sweep()
        self.assertEqual(result.stdout, "kept feature: not merged into main\nNothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(target.is_dir())

    def test_sweep_stops_if_git_fails_to_read_the_branch_remote(self):
        self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[-2:] == ["--get", "branch.feature.remote"]:
    print("fake git failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_sweep("--delete-remote", status=1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Sweep blocked: Git could not read branch configuration. Check the repository Git config.\n")
        self.assertTrue(target.is_dir())

    def test_sweep_keeps_a_branch_when_remote_deletion_has_multiple_push_destinations(self):
        remote = self.remote()
        self.git("config", "--add", "remote.origin.pushurl", str(remote))
        self.git("config", "--add", "remote.origin.pushurl", str(self.root / "other.git"))
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("merge", "--no-ff", "-m", "Merged feature", "feature")

        result = self.run_sweep("--delete-remote")
        self.assertEqual(result.stdout, "kept feature: no unambiguous remote for branch deletion\n"
                         "Nothing to sweep.\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(target.is_dir())

    def run_land(self, *args, status=0):
        if not (self.bin / "gh").exists():
            self.fake_merged_prs()
        result = subprocess.run([str(self.package / "quill"), "worktree", "land", *args], cwd=self.repo,
                                env=self.env, stdin=subprocess.DEVNULL, text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return result

    def create_land_worktree(self, name="feature", cwd=None):
        with (self.repo / ".gitignore").open("a") as ignore:
            ignore.write("/.worktrees/\n")
        self.git("add", ".gitignore")
        self.git("commit", "-qm", "Ignore worktrees")
        return self.create(name, cwd=cwd)

    def base_state(self, base=None):
        return (self.git("rev-parse", "HEAD", cwd=base), self.git("ls-files", "--stage", cwd=base),
                self.git("status", "--porcelain", cwd=base), (Path(base or self.repo) / "file").read_bytes())

    def assert_land_blocked(self, message, *args, base=None, stdout=""):
        before = self.base_state(base)
        result = self.run_land(*args, status=1)
        self.assertEqual(result.stderr, message + "\n")
        self.assertEqual(result.stdout, stdout)
        self.assertEqual(self.base_state(base), before)

    def test_land_verifies_in_base_worktree_and_merges_without_ai_fzf_or_push(self):
        remote = self.remote()
        base = self.root / "base worktree"
        self.git("worktree", "add", "-qb", "working", str(base))
        target = self.create_land_worktree("feature/retries", cwd=base)
        tip = self.commit_worktree_change(target)
        before, remote_before = self.git("rev-parse", "working"), self.git("rev-parse", "main", cwd=remote)
        self.fake_merged_prs(base="working", branch="feature/retries")
        self.script(self.bin / "codex", "(root / 'ai-called').touch()\nsys.exit(1)\n")
        self.script(self.package / ".deps/fzf/fzf", "(root / 'fzf-called').touch()\nsys.exit(1)\n")
        # A leading dash and a space belong to one command argument.
        self.script(self.bin / "-verify", f"""
assert Path.cwd() == Path({str(base)!r})
assert sys.argv[1:] == ['two words']
assert Path('file').read_text() == 'branch work\\n'
import subprocess
assert subprocess.check_output(['git', 'rev-parse', 'HEAD']).decode().strip() == {before!r}
assert subprocess.check_output(['git', 'rev-parse', 'MERGE_HEAD']).decode().strip() == {tip!r}
(root / 'verified').touch()
""")
        result = self.run_land("feature/retries", "--verify", "-verify 'two words'")
        short = self.git("rev-parse", "--short", "working")
        self.assertEqual(result.stdout, f"Merged: feature/retries into working ({short})\n"
                         f"Removed worktree: {target}\nDeleted branch: feature/retries\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("log", "-1", "--format=%B", "working"), "Merge branch 'feature/retries' into working")
        self.assertEqual(self.git("show", "-s", "--format=%P", "working"), f"{before} {tip}")
        self.assert_branch_removed(target, "feature/retries")
        self.assertTrue((self.root / "verified").exists())
        for tool in ("ai", "fzf"):
            self.assertFalse((self.root / f"{tool}-called").exists())
        self.assertEqual(self.git("show-ref", cwd=remote), f"{remote_before} refs/heads/main")

    def test_land_requires_a_base_and_into_overrides_missing_metadata(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("config", "--unset", "branch.feature.quill-base")
        self.assert_land_blocked("Land blocked: no base recorded for feature. Pass --into <branch>.", "feature")
        self.git("config", "branch.feature.quill-base", "gone")
        self.assert_land_blocked("Land blocked: base gone not found. Pass --into <branch>.", "feature")
        self.run_land("feature", "--into", "main")
        self.assert_branch_removed(target)

    def test_land_reports_missing_gh_and_merges_locally(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.use_path_without_gh()
        result = self.run_land("feature")
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, "Note: gh not found; squash merges are not detected.\n"
                         f"Merged: feature into main ({short})\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assert_branch_removed(target)

    def test_land_without_a_github_remote_merges_locally(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.script(self.bin / "gh", "(root / 'gh-called').touch()\nsys.exit(1)\n")

        result = self.run_land("feature")
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, "Note: no GitHub remote; squash merges are not detected.\n"
                         f"Merged: feature into main ({short})\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assertFalse((self.root / "gh-called").exists())
        self.assert_branch_removed(target)

    def test_land_stops_on_gh_failure_before_merging(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs()
        self.script(self.bin / "gh", "sys.exit(4)\n")

        self.assert_land_blocked("Land blocked: gh pr list exited 4. Verify GitHub CLI access.", "feature")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_stops_when_git_cannot_list_remote_urls(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs(tip)
        self.fail_verbose_remote_listing()

        self.assert_land_blocked("Land blocked: Git could not list remotes. Check the repository Git config.",
                                 "feature")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_uses_ghs_configured_enterprise_remote_without_gh_host(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("remote", "add", "origin", "ssh://git@code.example.com:2222/quill-tests/example.git")
        self.env.pop("GH_HOST", None)
        self.script(self.bin / "gh", '''
if sys.argv[1:] == ["repo", "set-default", "--view"]:
    sys.exit(0)
if sys.argv[1:] == ["config", "get", "oauth_token", "--host", "code.example.com"]:
    sys.exit(0)
assert sys.argv[1:3] == ["pr", "list"]
assert sys.argv[sys.argv.index("-R") + 1] == "code.example.com/quill-tests/example"
sys.exit(4)
''')

        self.assert_land_blocked("Land blocked: gh pr list exited 4. Verify GitHub CLI access.", "feature")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_uses_legacy_base_and_keep_preserves_the_branch_and_worktree(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("config", "--remove-section", "branch.feature")
        self.git("config", "branch.feature.drive-base", "main")
        self.fake_merged_prs()
        result = self.run_land("feature", "--keep")
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, f"Merged: feature into main ({short})\n")
        self.assertEqual(result.stderr, "")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: feature is not merged into main.\n")
        (self.root / "gh-called").unlink()
        self.git("commit", "--allow-empty", "-qm", "Later base commit")
        head = self.git("rev-parse", "main")
        cleanup = self.run_land("feature", "--verify", "exit 7")
        self.assertEqual(cleanup.stdout, f"Already merged: feature\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(cleanup.stderr, "")
        self.assertEqual(self.git("rev-parse", "main"), head)
        self.assert_branch_removed(target)
        self.assertFalse((self.root / "gh-called").exists())

    def assert_land_uses_exact_squash_merge_proof(self, target, tip):
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squashed branch")
        self.fake_merged_prs(self.git("rev-parse", "main^"))
        self.assert_land_blocked("Land blocked: verify failed (exit 7).", "feature", "--verify", "exit 7")
        self.assertTrue(target.is_dir())

        self.fake_merged_prs(tip)
        before = self.base_state()
        result = self.run_land("feature", "--verify", "exit 7")
        self.assertEqual(result.stdout, f"Already merged: feature\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.base_state(), before)
        self.assert_branch_removed(target)

    def test_land_accepts_squash_merge_proof_for_the_exact_legacy_tip(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("config", "--unset", "branch.feature.quill-start")
        self.assert_land_uses_exact_squash_merge_proof(target, tip)

    def test_land_accepts_squash_merge_proof_for_the_exact_recorded_tip(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.assert_land_uses_exact_squash_merge_proof(target, tip)

    def test_land_blocks_cleanup_when_git_cannot_recheck_the_pr_base(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs(tip)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[-4:] == ["show-ref", "--verify", "--quiet", "refs/heads/main"]:
    print("fake git ref failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        self.assert_land_blocked("Removal blocked: Git could not read branch refs. Check the repository.",
                                 "feature", stdout="Already merged: feature\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_replays_git_warning_when_rechecking_the_pr_base(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs(tip)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[-4:] == ["show-ref", "--verify", "--quiet", "refs/heads/main"]:
    print("fake git ref warning", file=sys.stderr)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_land("feature")
        self.assertEqual(result.stdout, "Already merged: feature\n"
                         f"Removed worktree: {target}\nDeleted branch: feature\n"
                         f"Main worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "fake git ref warning\n")
        self.assert_branch_removed(target)

    def test_land_accepts_second_parent_proof_from_a_merge_reachable_through_another_merge(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("config", "--unset", "branch.feature.quill-start")
        self.git("switch", "-qc", "integration")
        self.git("merge", "--no-ff", "-m", "Merge into integration", "feature")
        self.assertEqual(self.git("rev-parse", "integration^2"), tip)
        self.git("switch", "-q", "main")
        self.git("merge", "--no-ff", "-m", "Merge integration", "integration")
        head = self.git("rev-parse", "main")
        result = self.run_land("feature", "--verify", "exit 7")
        self.assertEqual(result.stdout, f"Already merged: feature\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main"), head)
        self.assert_branch_removed(target)
        self.assertFalse((self.root / "gh-called").exists())

    def test_land_does_not_retire_a_fresh_legacy_branch_by_ancestry_alone(self):
        target = self.create_land_worktree()
        self.git("config", "--unset", "branch.feature.quill-start")
        self.fake_merged_prs()
        self.assert_land_blocked("Land blocked: feature is not proven merged into main.", "feature")
        self.assertTrue(target.is_dir())
        self.assertTrue((self.root / "gh-called").exists())

    def test_land_rejects_unchecked_out_base_and_a_branch_without_commits(self):
        self.create_land_worktree()
        self.git("branch", "offline")
        self.assert_land_blocked("Land blocked: offline is not checked out in any worktree.",
                                 "feature", "--into", "offline")
        self.assert_land_blocked("Land blocked: feature has no commits.", "feature")

    def test_land_rejects_a_dirty_base_and_a_dirty_branch(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        (self.repo / "file").write_text("pending base\n")
        self.assert_land_blocked("Land blocked: main's worktree has pending changes.", "feature")
        self.git("restore", "file")
        base_operation = self.repo / ".git" / "rebase-merge"
        base_operation.mkdir()
        self.assert_land_blocked("Land blocked: main's worktree has pending changes.", "feature")
        self.assertTrue(base_operation.is_dir())
        base_operation.rmdir()
        (target / "file").write_text("pending branch\n")
        self.assert_land_blocked("Land blocked: feature has uncommitted changes.", "feature")
        self.assertEqual((target / "file").read_text(), "pending branch\n")

    def test_land_matches_branch_names_with_shell_pattern_characters(self):
        branch = "feature/retry(review)"
        target = self.create_land_worktree(branch)
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs(branch=branch)
        self.run_land(branch)
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assert_branch_removed(target, branch)

    def test_land_aborts_conflicts_and_failed_verification(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.assert_land_blocked("Land blocked: verify failed (exit 7).", "feature", "--verify",
                                 "print -u2 'verify details'; exit 7", stdout="verify details\n")
        self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
        (self.repo / "file").write_text("conflicting base\n")
        self.git("commit", "-qam", "Base work")
        self.assert_land_blocked("Land blocked: feature conflicts with main.", "feature")
        self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertTrue(target.is_dir())

    def test_land_distinguishes_a_merge_refused_before_it_starts(self):
        target = self.create_land_worktree()
        tree = self.git("rev-parse", "HEAD^{tree}", cwd=target)
        unrelated = self.git("commit-tree", tree, "-m", "Unrelated history", cwd=target)
        self.git("reset", "--hard", unrelated, cwd=target)
        self.assert_land_blocked("Land blocked: Git could not merge feature into main. Check the base worktree.",
                                 "feature")
        self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
        self.assertEqual(self.git("rev-parse", "feature"), unrelated)
        self.assertTrue(target.is_dir())

    def test_land_blocks_old_git_before_preview_without_changing_state(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        before = self.base_state()
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[1:] == ['version']:
    print('git version 2.37.0')
    sys.exit(0)
if 'merge-tree' in sys.argv[1:]:
    (root / 'merge-tree-called').touch()
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.assert_land_blocked("Land blocked: Git could not preview the merge of feature into main. "
                                 "Git 2.38 or later is required.", "feature")
        self.assertFalse((self.root / "merge-tree-called").exists())
        self.assertEqual(self.base_state(), before)
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertTrue(target.is_dir())

    def test_land_accepts_supported_source_build_git_version(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if sys.argv[1:] == ['version']:
    print('git version 2.38.0.3.g1234567')
    sys.exit(0)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.run_land("feature")
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assert_branch_removed(target)

    def test_land_replaces_a_tracked_file_with_a_directory(self):
        (self.repo / "foo").write_text("base file\n")
        self.git("add", "foo")
        self.git("commit", "-qm", "Add file")
        target = self.create_land_worktree()
        (target / "foo").unlink()
        (target / "foo").mkdir()
        (target / "foo/bar").write_text("branch file\n")
        self.git("add", "-A", cwd=target)
        self.git("commit", "-qm", "Replace file with directory", cwd=target)

        self.run_land("feature")

        self.assertEqual((self.repo / "foo/bar").read_text(), "branch file\n")

    def test_land_replaces_a_tracked_directory_with_a_file(self):
        (self.repo / "foo").mkdir()
        (self.repo / "foo/x").write_text("base file\n")
        self.git("add", "foo/x")
        self.git("commit", "-qm", "Add directory")
        target = self.create_land_worktree()
        (target / "foo/x").unlink()
        (target / "foo").rmdir()
        (target / "foo").write_text("branch file\n")
        self.git("add", "-A", cwd=target)
        self.git("commit", "-qm", "Replace directory with file", cwd=target)

        self.run_land("feature")

        self.assertEqual((self.repo / "foo").read_text(), "branch file\n")

    def test_land_accepts_a_case_only_rename(self):
        (self.repo / "Foo").write_text("base file\n")
        if not (self.repo / "foo").exists():
            self.skipTest("fixture filesystem is case-sensitive")
        self.git("add", "Foo")
        self.git("commit", "-qm", "Add file")
        target = self.create_land_worktree()
        self.git("mv", "Foo", "temporary-name", cwd=target)
        self.git("mv", "temporary-name", "foo", cwd=target)
        self.git("commit", "-qm", "Rename file", cwd=target)

        self.run_land("feature")

        self.assertEqual((self.repo / "foo").read_text(), "base file\n")
        self.assertIn("foo", self.git("ls-tree", "--name-only", "main").splitlines())

    def test_land_blocks_an_ignored_case_variant(self):
        (self.repo / ".gitignore").write_text(".ENV\n")
        (self.repo / ".ENV").write_text("local secret\n")
        if not (self.repo / ".env").exists():
            self.skipTest("fixture filesystem is case-sensitive")
        target = self.create_land_worktree()
        (target / ".env").write_text("branch secret\n")
        self.git("add", "-f", ".env", cwd=target)
        self.git("commit", "-qm", "Add secret", cwd=target)

        result = self.run_land("feature", status=1)

        self.assertIn("In the way: .env\n", result.stderr)
        self.assertEqual((self.repo / ".ENV").read_text(), "local secret\n")

    def test_land_blocks_ignored_files_in_the_way_of_the_merge(self):
        (self.repo / ".gitignore").write_text(".env\nfolder\nnode/\n")
        target = self.create_land_worktree()
        (target / ".env").write_text("branch secret\n")
        (target / "folder").mkdir()
        (target / "folder/child").write_text("branch child\n")
        (target / "node").write_text("branch file\n")
        self.git("add", "-f", ".env", "folder/child", "node", cwd=target)
        self.git("commit", "-qm", "Add paths", cwd=target)
        (self.repo / ".env").write_text("local secret\n")
        (self.repo / "folder").write_text("local file\n")
        (self.repo / "node").mkdir()
        (self.repo / "node/child").write_text("local child\n")
        before = self.base_state()

        result = self.run_land("feature", status=1)

        *paths, blocked = result.stderr.splitlines()
        self.assertCountEqual(paths, ["In the way: .env", "In the way: folder", "In the way: node/child"])
        self.assertEqual(blocked, "Land blocked: merging feature would overwrite ignored files in main's worktree.")
        self.assertEqual(result.stdout, "")
        self.assertEqual(self.base_state(), before)
        self.assertEqual((self.repo / ".env").read_text(), "local secret\n")
        self.assertEqual((self.repo / "folder").read_text(), "local file\n")
        self.assertEqual((self.repo / "node/child").read_text(), "local child\n")
        self.assertTrue(target.is_dir())

    def test_land_rechecks_base_after_preview(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if 'merge-tree' in sys.argv[1:]:
    import subprocess
    result = subprocess.run([{real_git!r}, *sys.argv[1:]], capture_output=True)
    Path(sys.argv[2], 'file').write_text('concurrent edit\\n')
    sys.stdout.buffer.write(result.stdout)
    sys.exit(result.returncode)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        result = self.run_land("feature", status=1)
        self.assertEqual(result.stderr, "Land blocked: main's worktree has pending changes.\n")
        self.assertEqual((self.repo / "file").read_text(), "concurrent edit\n")

    def test_land_signal_before_recheck_cannot_rollback_an_open_merge(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if 'merge-tree' in sys.argv[1:]:
    import subprocess
    result = subprocess.run([{real_git!r}, *sys.argv[1:]], capture_output=True)
    (root / 'previewed').touch()
    sys.stdout.buffer.write(result.stdout)
    sys.exit(result.returncode)
if 'status' in sys.argv[1:] and (root / 'previewed').exists():
    import time
    base = Path(sys.argv[2])
    (base / 'file').write_text('external edit\\n')
    (base / '.git/MERGE_HEAD').write_text({tip!r} + '\\n')
    (root / 'ready').touch()
    time.sleep(1)
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.fake_merged_prs()
        with subprocess.Popen([str(self.package / "quill"), "worktree", "land", "feature"], cwd=self.repo,
                              env=self.env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            deadline = time.monotonic() + 20
            while not (self.root / "ready").exists():
                self.assertIsNone(process.poll())
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.01)
            process.send_signal(signal.SIGTERM)
            stdout, stderr = process.communicate(timeout=20)
        self.assertEqual(process.returncode, 143)
        self.assertEqual(stdout, "")
        self.assertEqual(stderr, "Land blocked: Git could not merge feature into main. Check the base worktree.\n")
        self.assertEqual((self.repo / "file").read_text(), "external edit\n")
        self.assertTrue((self.repo / ".git/MERGE_HEAD").exists())

    def test_land_preserves_staged_edit_outside_preview_when_merge_refuses(self):
        (self.repo / "other").write_text("original\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Add other")
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    import subprocess
    Path(sys.argv[2], 'other').write_text('concurrent edit\\n')
    subprocess.run([{real_git!r}, '-C', sys.argv[2], 'add', 'other'], check=True)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        result = self.run_land("feature", status=1)
        self.assertEqual(result.stderr, "Land blocked: Git could not merge feature into main. Check the base worktree.\n")
        self.assertEqual((self.repo / "other").read_text(), "concurrent edit\n")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "other")

    def test_land_preserves_outside_edit_after_partial_merge_signal(self):
        (self.repo / "other").write_text("original\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Add other")
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    import signal
    Path(sys.argv[2], 'file').write_text('partial merge\\n')
    Path(sys.argv[2], 'other').write_text('concurrent edit\\n')
    os.kill(os.getppid(), signal.SIGTERM)
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        result = self.run_land("feature", status=143)
        self.assertEqual(result.stderr, "Land blocked: Git could not merge feature into main. Check the base worktree.\n")
        self.assertEqual((self.repo / "file").read_text(), "partial merge\n")
        self.assertEqual((self.repo / "other").read_text(), "concurrent edit\n")

    def test_land_preserves_cancelled_index_and_worktree_changes(self):
        (self.repo / "other").write_text("original\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Add other")
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    import subprocess
    other = Path(sys.argv[2], 'other')
    other.write_text('staged\\n')
    subprocess.run([{real_git!r}, '-C', sys.argv[2], 'add', 'other'], check=True)
    other.write_text('original\\n')
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.run_land("feature", status=1)
        self.assertEqual((self.repo / "other").read_text(), "original\n")
        self.assertEqual(self.git("show", ":other"), "staged")

    def test_land_does_not_move_recovery_files_when_index_is_locked(self):
        (self.repo / "foo").write_text("base\n")
        self.git("add", "foo")
        self.git("commit", "-qm", "Add file")
        target = self.create_land_worktree()
        (target / "foo").unlink()
        (target / "foo").mkdir()
        (target / "foo/bar").write_text("branch\n")
        self.git("add", "-A", cwd=target)
        self.git("commit", "-qm", "Replace file", cwd=target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    base = Path(sys.argv[2])
    (base / 'foo').unlink()
    (base / 'foo').mkdir()
    (base / 'foo/local').write_text('keep\\n')
    (base / '.git/index.lock').touch()
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        self.run_land("feature", status=1)
        self.assertEqual((self.repo / "foo/local").read_text(), "keep\n")
        self.assertEqual(list(self.repo.glob("quill-verify-untracked.*")), [])

    def test_land_blocks_held_index_lock(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        lock = self.repo / ".git/index.lock"
        lock.touch()
        result = self.run_land("feature", status=1)
        self.assertEqual(result.stderr, "Land blocked: main's worktree has pending changes.\n")
        self.assertTrue(lock.exists())

    def assert_land_restores_incomplete_merge(self, interrupted):
        (self.repo / ".gitignore").write_text("ignored\n")
        target = self.create_land_worktree()
        (target / "file").write_text("branch change\n")
        (target / "new file").write_text("branch addition\n")
        self.git("add", "file", "new file", cwd=target)
        self.git("commit", "-qm", "Change and add files", cwd=target)
        (self.repo / "ignored").write_text("keep this\n")
        before = self.base_state()
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    base = Path(sys.argv[2])
    (base / 'file').write_text('partial merge\\n')
    (base / 'new file').write_text('branch addition\\n')
    if {interrupted!r}:
        import signal
        os.kill(os.getppid(), signal.SIGTERM)
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_land("feature", status=143 if interrupted else 1)

        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "" if interrupted else
                         "Land blocked: Git could not merge feature into main. Check the base worktree.\n")
        self.assertEqual(self.base_state(), before)
        self.assertFalse((self.repo / "new file").exists())
        self.assertEqual((self.repo / "ignored").read_text(), "keep this\n")
        self.assertFalse((self.repo / ".git/MERGE_HEAD").exists())
        self.assertTrue(target.is_dir())

    def test_land_restores_file_after_partial_merge_replaces_it_with_directory(self):
        (self.repo / "foo").write_text("base file\n")
        self.git("add", "foo")
        self.git("commit", "-qm", "Add file")
        target = self.create_land_worktree()
        (target / "foo").unlink()
        (target / "foo").mkdir()
        (target / "foo/bar").write_text("branch file\n")
        self.git("add", "-A", cwd=target)
        self.git("commit", "-qm", "Replace file with directory", cwd=target)
        before = self.base_state()
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[3] == 'merge':
    base = Path(sys.argv[2])
    (base / 'foo').unlink()
    (base / 'foo').mkdir()
    (base / 'foo/bar').write_text('branch file\\n')
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_land("feature", status=1)

        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Land blocked: Git could not merge feature into main. Check the base worktree.\n")
        self.assertEqual(self.base_state(), before)
        self.assertEqual((self.repo / "foo").read_text(), "base file\n")
        self.assertEqual(list(self.repo.glob("quill-verify-untracked.*")), [])
        self.assertTrue(target.is_dir())

    def test_land_restores_incomplete_merge_when_git_fails(self):
        self.assert_land_restores_incomplete_merge(False)

    def test_land_restores_incomplete_merge_when_signalled(self):
        self.assert_land_restores_incomplete_merge(True)

    def test_land_rolls_back_when_signalled_during_verification(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs()
        head, index, _, original = self.base_state()
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            with self.subTest(signum=signum):
                verifier = ("print edited > file; print saved > verifier-output; "
                            "print ready; exec sleep 20")
                with subprocess.Popen([str(self.package / "quill"), "worktree", "land", "feature",
                                       "--verify", verifier], cwd=self.repo, env=self.env,
                                      stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      text=True, start_new_session=True) as process:
                    try:
                        self.assertTrue(select.select([process.stdout], [], [], 20)[0], "verifier never started")
                        self.assertEqual(process.stdout.readline(), "ready\n")
                        self.assertTrue((self.repo / ".git" / "MERGE_HEAD").exists())
                        process.send_signal(signum)
                        stdout, stderr = process.communicate(timeout=5)
                    finally:
                        if process.poll() is None:
                            os.killpg(process.pid, signal.SIGKILL)
                self.assertEqual(process.returncode, 128 + signum, stdout + stderr)
                self.assertEqual(stdout, "Left untracked: verifier-output\n")
                self.assertEqual(stderr, "")
                self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
                self.assertEqual(self.base_state(), (head, index, "?? verifier-output", original))
                artifact = self.repo / "verifier-output"
                self.assertEqual(artifact.read_text(), "saved\n")
                artifact.unlink()
                self.assertEqual(self.git("rev-parse", "feature"), tip)
                self.assertTrue(target.is_dir())

    def test_land_preserves_a_commit_created_by_the_verifier(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        base = self.git("rev-parse", "main")
        result = self.run_land("feature", "--verify", "git commit -qm 'Verifier merge'; exit 7", status=1)
        self.assertEqual(result.stderr, "Land blocked: the base worktree changed during verification. Check its state.\n")
        self.assertEqual(self.git("show", "-s", "--format=%P", "main"), f"{base} {tip}")
        self.assertEqual(self.git("log", "-1", "--format=%s"), "Verifier merge")
        self.assertTrue(target.is_dir())

    def test_land_stops_if_the_verifier_switches_branches(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        base = self.git("rev-parse", "main")
        self.git("branch", "other")
        result = self.run_land("feature", "--verify",
                               "git merge --abort && git switch -q other && print kept > verifier-output", status=1)
        self.assertEqual(result.stderr, "Land blocked: the base worktree changed during verification. Check its state.\n")
        self.assertEqual(self.git("branch", "--show-current"), "other")
        self.assertEqual(self.git("rev-parse", "main"), base)
        self.assertEqual((self.repo / "verifier-output").read_text(), "kept\n")
        self.assertTrue(target.is_dir())

    def test_land_does_not_reset_a_merge_started_by_the_verifier(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("switch", "-qc", "other")
        self.git("commit", "--allow-empty", "-qm", "Other work")
        other_tip = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "main")
        result = self.run_land("feature", "--verify",
                               "git merge --abort && git merge --no-ff --no-commit other; exit 7",
                               status=1)
        self.assertEqual(result.stderr, "Land blocked: the base worktree changed during verification. Check its state.\n")
        self.assertEqual(self.git("rev-parse", "MERGE_HEAD"), other_tip)
        self.assertTrue(target.is_dir())

    def test_land_restores_tracked_edits_and_lists_untracked_verifier_files(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        head, index, _, original = self.base_state()
        result = self.run_land("feature", "--verify",
                               "print changed > file; print staged > staged; git add staged; "
                               "print output > 'verify output'; print details >&2; exit 7", status=1)
        self.assertEqual(result.stdout, "details\nLeft untracked: verify output\n")
        self.assertEqual(result.stderr, "Land blocked: verify failed (exit 7).\n")
        self.assertEqual(self.base_state(), (head, index, '?? "verify output"', original))
        self.assertEqual((self.repo / "verify output").read_text(), "output\n")
        self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertTrue(target.is_dir())

    def test_land_preserves_untracked_files_that_obstruct_the_reset(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        before = self.base_state()
        result = self.run_land("feature", "--verify",
                               "rm file; mkdir file; print output > file/artifact; exit 7", status=1)
        self.assertEqual(result.stderr, "Land blocked: verify failed (exit 7).\n")
        prefix = "Left untracked: "
        self.assertTrue(result.stdout.startswith(prefix), result.stdout)
        (saved_file,) = result.stdout.removeprefix(prefix).splitlines()
        self.assertEqual((self.repo / saved_file).read_text(), "output\n")
        head, index, _, original = self.base_state()
        self.assertEqual((head, index, original), (before[0], before[1], before[3]))

    def test_land_preserves_a_verifier_file_at_a_path_deleted_by_the_merge(self):
        target = self.create_land_worktree()
        self.git("rm", "file", cwd=target)
        self.git("commit", "-qm", "Remove file", cwd=target)
        before = self.base_state()
        result = self.run_land("feature", "--verify", "print output > file; exit 7", status=1)
        self.assertEqual(result.stderr, "Land blocked: verify failed (exit 7).\n")
        prefix = "Left untracked: "
        self.assertTrue(result.stdout.startswith(prefix), result.stdout)
        (saved_file,) = result.stdout.removeprefix(prefix).splitlines()
        self.assertEqual((self.repo / saved_file).read_text(), "output\n")
        head, index, _, original = self.base_state()
        self.assertEqual((head, index, original), (before[0], before[1], before[3]))

    def test_land_retries_cleanup_without_another_merge_or_verify(self):
        (self.repo / ".gitignore").write_text("cache/\n")
        self.git("add", ".gitignore")
        self.git("commit", "-qm", "Ignore cache")
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        (target / "cache").mkdir()
        (target / "cache/data").write_text("ignored data\n")
        result = self.run_land("feature", status=1)
        short = self.git("rev-parse", "--short", "main")
        merged = self.git("rev-parse", "main")
        self.assertEqual(result.stdout, f"Merged: feature into main ({short})\n")
        self.assertEqual(result.stderr, "Removal blocked: ignored files exist. Preserve or remove them explicitly:\n"
                         "  cache/data\n")
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assertTrue((target / "cache/data").is_file())

        result = self.run_land("feature", "--discard-ignored", "--verify", "exit 7")
        self.assertEqual(result.stdout, f"Already merged: feature\nDiscarding ignored: 1 files in cache/\n"
                         f"Removed worktree: {target}\nDeleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main"), merged)
        self.assert_branch_removed(target)

    def test_land_retires_a_local_branch_without_a_worktree(self):
        self.git("switch", "-qc", "feature")
        tip = self.commit_worktree_change(self.repo)
        self.git("switch", "-q", "main")
        self.fake_merged_prs()
        result = self.run_land("feature", "--into", "main")
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, f"Merged: feature into main ({short})\nDeleted branch: feature\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("rev-parse", "main^2"), tip)
        self.assertEqual(self.git("for-each-ref", "--format=%(refname)", "refs/heads/feature"), "")

    def test_land_retries_branch_deletion_after_the_worktree_was_removed(self):
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("config", "--unset", "branch.feature.quill-start")
        self.fake_merged_prs()
        real_git = shutil.which("git")
        self.script(self.bin / "git", f"""
if sys.argv[3:5] == ['branch', '-D'] and not (root / 'deletion-attempted').exists():
    (root / 'deletion-attempted').touch()
    sys.exit(1)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
""")
        result = self.run_land("feature", status=1)
        self.assertEqual(result.stderr, "Removal blocked: Git could not delete the local branch. Check its state.\n")
        self.assertFalse(target.exists())
        merged = self.git("rev-parse", "main")
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: feature is not merged into main.\n")
        retry = self.run_land("feature", "--verify", "exit 7")
        self.assertEqual(retry.stdout, "Already merged: feature\nDeleted branch: feature\n")
        self.assertEqual(retry.stderr, "")
        self.assertEqual(self.git("rev-parse", "main"), merged)
        self.assert_branch_removed(target)

    def test_land_preserves_a_branch_with_an_unavailable_registered_worktree(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        target.rename(self.root / "moved")
        self.assert_land_blocked("Land blocked: feature is not checked out in any worktree.", "feature")
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_deletes_only_the_proven_remote_branch_when_requested(self):
        remote = self.remote()
        target = self.create_land_worktree()
        self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        original_remote_base = self.git("rev-parse", "main", cwd=remote)
        self.run_land("feature", "--keep", "--delete-remote")
        self.assertTrue(target.is_dir())
        self.assertNotEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")
        result = self.run_land("feature", "--delete-remote")
        self.assertEqual(result.stdout, f"Already merged: feature\nRemoved worktree: {target}\n"
                         f"Deleted branch: feature\nDeleted remote branch: origin/feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assert_branch_removed(target)
        self.assertEqual(self.git("show-ref", cwd=remote), f"{original_remote_base} refs/heads/main")

    def test_land_delete_remote_preserves_an_unproven_remote_tip(self):
        remote = self.remote()
        target = self.create_land_worktree()
        local_tip = self.commit_worktree_change(target)
        self.git("commit", "--allow-empty", "-qm", "Remote-only work", cwd=target)
        remote_tip = self.git("rev-parse", "HEAD", cwd=target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("reset", "--hard", local_tip, cwd=target)
        self.fake_merged_prs()
        result = self.run_land("feature", "--delete-remote", status=1)
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, f"Merged: feature into main ({short})\n")
        self.assertEqual(result.stderr, "Removal blocked: origin/feature is not merged into main.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature", cwd=remote), remote_tip)

    def test_land_deletes_a_proven_remote_branch_without_a_worktree(self):
        remote = self.remote()
        self.git("switch", "-qc", "feature")
        self.commit_worktree_change(self.repo)
        self.git("push", "-qu", "origin", "feature")
        self.git("switch", "-q", "main")
        self.fake_merged_prs()
        original_remote_base = self.git("rev-parse", "main", cwd=remote)
        result = self.run_land("feature", "--into", "main", "--delete-remote")
        short = self.git("rev-parse", "--short", "main")
        self.assertEqual(result.stdout, f"Merged: feature into main ({short})\n"
                         "Deleted branch: feature\nDeleted remote branch: origin/feature\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(self.git("show-ref", cwd=remote), f"{original_remote_base} refs/heads/main")

    def test_delete_merged_branch_even_when_its_remote_branch_is_gone(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.git("push", "-q", "origin", "--delete", "feature")
        self.fake_merged_prs()
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch"),
                         f"Removed worktree: {target}\nDeleted branch: feature\nMain worktree: {self.repo}\n")
        self.assert_branch_removed(target)
        self.assertEqual(self.git("rev-parse", "main"), tip)
        self.assertFalse((self.root / "gh-called").exists())

    def test_delete_merged_branch_after_git_removes_its_worktree(self):
        remote = self.remote()
        for delete_remote, branch in ((False, "issue/local"), (True, "issue/remote")):
            with self.subTest(delete_remote=delete_remote):
                target = self.create(branch)
                (target / "file").write_text(f"Work for {branch}\n")
                self.git("commit", "-qam", "Branch work", cwd=target)
                tip = self.git("rev-parse", branch)
                self.git("push", "-qu", "origin", branch, cwd=target)
                self.git("merge", "--ff-only", branch)
                self.git("worktree", "remove", str(target))

                flags = ["--delete-branch"]
                expected = f"Deleted branch: {branch}\n"
                if delete_remote:
                    flags.append("--delete-remote")
                    expected += f"Deleted remote branch: origin/{branch}\n"
                result = subprocess.run([str(self.package / "quill"), "worktree", "remove", branch, *flags],
                                        cwd=self.repo, env=self.env, capture_output=True, timeout=20)

                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected.encode(), b""))
                self.assert_branch_removed(target, branch)
                self.assertEqual(self.git("rev-parse", "main"), tip)
                self.assertEqual(self.git("for-each-ref", "--format=%(objectname)", f"refs/heads/{branch}", cwd=remote),
                                 "" if delete_remote else tip)

    def test_delete_unmerged_branch_without_a_worktree_is_blocked(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("worktree", "remove", str(target))
        self.fake_merged_prs(self.git("rev-parse", "main"))

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: feature is not merged into main.\n")
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_without_a_worktree_requires_a_recorded_base(self):
        self.git("branch", "feature")
        tip = self.git("rev-parse", "feature")

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: no base recorded for feature.\n")
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_with_no_commits_after_git_removes_its_worktree(self):
        target = self.create()
        self.git("worktree", "remove", str(target))
        (self.repo / ".git/info/exclude").write_text("*.cache\n")
        ignored = self.repo / "private.cache"
        ignored.touch()

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", "--discard-ignored"),
                         "Deleted branch: feature (no commits)\n")
        self.assert_branch_removed(target)
        self.assertTrue(ignored.exists())

    def test_delete_branch_without_a_worktree_rejects_a_name_with_only_a_tag(self):
        self.git("tag", "feature")

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Specify the exact path of one registered linked worktree.\n")

    def test_delete_branch_without_a_worktree_reports_ref_read_failure(self):
        self.git("branch", "feature")
        tip = self.git("rev-parse", "feature")
        self.fail_git('"for-each-ref" in sys.argv and sys.argv[-1] == "refs/heads/feature"',
                      "Simulated ref read failure\n", 47)

        result = self.run_quill_process("remove", "feature", "--delete-branch")

        self.assertEqual((result.returncode, result.stdout, result.stderr),
                         (1, "", "Removal blocked: Git could not read branch refs. Check the repository.\n"))
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_keeps_ambiguous_worktree_matches(self):
        first = self.create("issue/shared")
        second = self.create("feature/shared")
        self.git("branch", "shared")
        tip = self.git("rev-parse", "shared")

        self.assertEqual(self.run_quill("remove", "shared", "--delete-branch", ok=False),
                         "Specify the exact path of one registered linked worktree.\n")
        self.assertTrue(first.exists())
        self.assertTrue(second.exists())
        self.assertEqual(self.git("rev-parse", "shared"), tip)

    def test_plain_remove_of_an_unregistered_branch_keeps_exact_error_and_status(self):
        target = self.create()
        self.git("worktree", "remove", str(target))
        tip = self.git("rev-parse", "feature")

        result = subprocess.run([str(self.package / "quill"), "worktree", "remove", "feature"],
                                cwd=self.repo, env=self.env, capture_output=True, timeout=20)

        self.assertEqual((result.returncode, result.stdout, result.stderr),
                         (1, b"", b"Specify the exact path of one registered linked worktree.\n"))
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_still_blocks_a_registered_worktree_with_a_missing_directory(self):
        target = self.create()
        tip = self.git("rev-parse", "feature")
        shutil.rmtree(target)

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal requires an available worktree attached to a local branch. Detached worktrees are not removed.\n")
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_merged_into_fetched_base(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-q", "origin", "feature:main")
        self.git("update-ref", "refs/remotes/origin/main", self.git("rev-parse", "main"))
        self.fake_merged_prs()
        self.run_quill("remove", "feature", "--delete-branch")
        self.assert_branch_removed(target)
        self.assertNotEqual(self.git("rev-parse", "main"), tip)
        self.assertEqual(self.git("rev-parse", "main", cwd=remote), tip)
        self.assertFalse((self.root / "gh-called").exists())

    def test_delete_branch_ignores_inherited_sweep_git_dir(self):
        target = self.create()
        self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        sweep_git = self.root / "empty-sweep.git"
        self.git("init", "--quiet", "--bare", str(sweep_git), cwd=self.root)
        self.env["WT_SWEEP_GIT_DIR"] = str(sweep_git)

        result = self.run_quill_process("remove", "feature", "--delete-branch")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout, f"Removed worktree: {target}\nDeleted branch: feature\nMain worktree: {self.repo}\n")
        self.assertEqual(result.stderr, "")
        self.assert_branch_removed(target)

    def test_delete_squash_merged_branch_requires_a_pr_for_its_current_tip(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squashed branch")
        self.fake_merged_prs(self.git("rev-parse", "main^"))
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: feature is not merged into main.\n")
        self.assertTrue(target.exists())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.fake_merged_prs(tip)
        self.run_quill("remove", "feature", "--delete-branch")
        self.assert_branch_removed(target)

    def test_delete_legacy_branch_requires_merged_pr_even_with_ancestry(self):
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        self.git("config", "--remove-section", "branch.feature")
        self.git("config", "branch.feature.drive-base", "main")
        self.fake_merged_prs()
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: feature is not merged into main.\n")
        self.assertTrue(target.exists())
        self.fake_merged_prs(tip)
        self.run_quill("remove", "feature", "--delete-branch")
        self.assert_branch_removed(target)

    def test_delete_branch_does_not_guess_a_missing_base(self):
        self.remote()
        target = self.create()
        self.git("config", "branch.feature.quill-base", "gone")
        self.git("config", "branch.feature.drive-base", "main")
        self.fake_merged_prs(self.commit_worktree_change(target), base="gone")
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: base gone not found.\n")
        self.assertFalse((self.root / "gh-called").exists())
        self.assertTrue(target.exists())

    def test_delete_branch_requires_a_recorded_base(self):
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("config", "--unset", "branch.feature.quill-base")

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: no base recorded for feature.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_without_gh_keeps_unmerged_work(self):
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.use_path_without_gh()
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Note: gh not found; squash merges are not detected.\n"
                         "Removal blocked: feature is not merged into main.\n")
        self.assertTrue(target.exists())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_without_a_github_remote_keeps_unmerged_work(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.script(self.bin / "gh", "(root / 'gh-called').touch()\nsys.exit(1)\n")

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Note: no GitHub remote; squash merges are not detected.\n"
                         "Removal blocked: feature is not merged into main.\n")
        self.assertFalse((self.root / "gh-called").exists())
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.git("merge", "--ff-only", "feature")
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch"),
                         f"Removed worktree: {target}\nDeleted branch: feature\nMain worktree: {self.repo}\n")
        self.assert_branch_removed(target)

    def test_land_reports_unauthenticated_gh_without_accepting_pr_proof(self):
        self.remote()
        self.git("remote", "set-url", "origin", "https://code.example.com/team/project.git")
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        self.git("config", "--unset", "branch.feature.quill-start")
        self.script(self.bin / "gh", f'''
if sys.argv[1:] == ["repo", "set-default", "--view"]:
    sys.exit(4)
(root / "pr-called").touch()
print({tip!r})
''')

        self.assert_land_blocked("Land blocked: feature is not proven merged into main.", "feature",
                                 stdout="Note: gh not authenticated; squash merges are not detected.\n")
        self.assertFalse((self.root / "pr-called").exists())
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_land_queries_the_bases_remote_for_the_exact_tip(self):
        self.remote()
        self.git("remote", "rename", "origin", "central")
        self.git("remote", "set-url", "central", "https://github.com/base-owner/base-repo.git")
        self.git("remote", "add", "upstream", "https://github.com/third-owner/third-repo.git")
        self.git("remote", "add", "origin", "https://github.com/other-owner/other-repo.git")
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squashed branch")
        self.script(self.bin / "gh", f'''
if sys.argv[1:] == ["repo", "set-default", "--view"]:
    print("github.com/other-owner/other-repo")
    sys.exit(0)
assert sys.argv[1:3] == ["pr", "list"]
if "-R" in sys.argv and sys.argv[sys.argv.index("-R") + 1] == "github.com/base-owner/base-repo":
    print({tip!r})
''')

        before = self.base_state()
        result = self.run_land("feature", "--verify", "exit 7")
        self.assertIn("Already merged: feature\n", result.stdout)
        self.assertEqual(self.base_state(), before)
        self.assert_branch_removed(target)

    def test_delete_branch_does_not_use_an_unrelated_github_remote_as_proof(self):
        self.remote()
        self.github_remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squashed branch")
        self.script(self.bin / "gh", f'''
(root / "pr-called").touch()
print({tip!r})
''')

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Note: no GitHub remote; squash merges are not detected.\n"
                         "Removal blocked: feature is not merged into main.\n")
        self.assertFalse((self.root / "pr-called").exists())
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_stops_on_gh_failure(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs()
        self.script(self.bin / "gh", "sys.exit(4)\n")

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", ok=False),
                         "Removal blocked: gh pr list exited 4. Verify GitHub CLI access.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_stops_when_git_cannot_list_remote_urls(self):
        self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.fake_merged_prs(tip)
        self.fail_verbose_remote_listing()

        result = subprocess.run([str(self.package / "quill"), "worktree", "remove", "feature", "--delete-branch"],
                                cwd=self.repo, env=self.env, text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Removal blocked: Git could not list remotes. Check the repository Git config.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_delete_branch_with_no_commits_reports_that_exception(self):
        target = self.create()
        self.fake_merged_prs()
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch"),
                         f"Removed worktree: {target}\nDeleted branch: feature (no commits)\nMain worktree: {self.repo}\n")
        self.assert_branch_removed(target)
        self.assertFalse((self.root / "gh-called").exists())

    def test_delete_remote_requires_delete_branch(self):
        target = self.create()
        self.assertEqual(self.run_quill("remove", "feature", "--delete-remote", ok=False),
                         "Removal blocked: --delete-remote requires --delete-branch. Pass both flags.\n")
        self.assertTrue(target.exists())

    def test_delete_remote_removes_the_proven_branch(self):
        remote = self.remote()
        target = self.create()
        self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", "--delete-remote"),
                         f"Removed worktree: {target}\nDeleted branch: feature\n"
                         f"Deleted remote branch: origin/feature\nMain worktree: {self.repo}\n")
        self.assert_branch_removed(target)
        self.assertEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")

    def test_delete_remote_preserves_everything_when_branch_tip_read_fails(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.fail_git('sys.argv[-4:] == ["show-ref", "--verify", "--hash", "refs/heads/feature"]',
                      "fake tip read failure", 128)

        result = self.run_quill_process("remove", "feature", "--delete-branch", "--delete-remote")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Removal blocked: the branch changed before deletion. Check its state.\n")
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertEqual(self.git("rev-parse", "feature", cwd=remote), tip)

    def test_delete_remote_preserves_local_state_when_tip_read_fails_after_push(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.script(self.repo / ".git/hooks/pre-push", "(root / 'pushing').touch()\n")
        self.fail_git('sys.argv[-4:] == ["show-ref", "--verify", "--hash", "refs/heads/feature"] and (root / "pushing").exists()',
                      "fake tip read failure", 128)

        result = self.run_quill_process("remove", "feature", "--delete-branch", "--delete-remote")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Removal blocked: the branch changed before deletion. Check its state.\n", result.stderr)
        self.assertIn("Deleted remote branch: origin/feature\n", result.stdout)
        self.assertTrue(target.is_dir())
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")

    def test_delete_remote_can_retry_after_the_server_rejects_deletion(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.git("config", "receive.denyDeletes", "true", cwd=remote)

        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", "--delete-remote", ok=False),
                         "Removal blocked: Git could not delete origin/feature. Check the remote branch.\n")
        self.assertEqual(self.git("rev-parse", "refs/heads/feature"), tip)
        self.assertEqual(self.git("rev-parse", "refs/heads/feature", cwd=remote), tip)
        self.assertIn(str(target), self.git("worktree", "list", "--porcelain"))

        self.git("config", "receive.denyDeletes", "false", cwd=remote)
        self.run_quill("remove", "feature", "--delete-branch", "--delete-remote")
        self.assert_branch_removed(target)
        self.assertEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")

    def test_delete_remote_rechecks_the_worktree_after_the_push(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.script(self.repo / ".git/hooks/pre-push",
                    f"(Path({str(target)!r}) / 'file').write_text('concurrent edit')\n")

        output = self.run_quill("remove", "feature", "--delete-branch", "--delete-remote", ok=False)
        self.assertIn("Removal blocked: staged, unstaged, or untracked changes exist.", output)
        self.assertIn("Deleted remote branch: origin/feature\n", output)
        self.assertEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")
        self.assertEqual(self.git("rev-parse", "refs/heads/feature"), tip)
        self.assertEqual((target / "file").read_text(), "concurrent edit")

    def test_delete_remote_preserves_the_worktree_if_git_fails_its_post_push_ignore_check(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.script(self.repo / ".git/hooks/pre-push", "(root / 'pushing').touch()\n")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "ls-files" in sys.argv and "--ignored" in sys.argv and (root / "pushing").exists():
    print("fake git ignore check failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        output = self.run_quill("remove", "feature", "--delete-branch", "--delete-remote", ok=False)
        self.assertIn("Removal blocked: Git could not list ignored files. Check the worktree.\n", output)
        self.assertEqual(self.git("branch", "--list", "feature", cwd=remote), "")
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertTrue(target.is_dir())

    def test_delete_remote_does_nothing_when_the_remote_branch_is_already_gone(self):
        self.remote()
        target = self.create()
        self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        self.assertEqual(self.run_quill("remove", "--delete-branch", "--delete-remote", cwd=target),
                         f"Removed worktree: {target}\nDeleted branch: feature\nMain worktree: {self.repo}\n")
        self.assert_branch_removed(target)

    def test_delete_remote_uses_the_same_push_destination_from_a_linked_worktree(self):
        remote = self.remote()
        target = self.create()
        self.commit_worktree_change(target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("merge", "--ff-only", "feature")
        self.git("remote", "set-url", "--push", "origin", "../remote.git")
        self.assertIn("Deleted remote branch: origin/feature\n",
                      self.run_quill("remove", "--delete-branch", "--delete-remote", cwd=target))
        self.assert_branch_removed(target)
        self.assertEqual(self.git("for-each-ref", "refs/heads/feature", cwd=remote), "")

    def test_delete_remote_preserves_a_remote_tip_with_extra_work(self):
        remote = self.remote()
        target = self.create()
        tip = self.commit_worktree_change(target)
        self.git("merge", "--ff-only", "feature")
        (target / "file").write_text("additional remote work\n")
        self.git("commit", "-qam", "Additional remote work", cwd=target)
        self.git("push", "-qu", "origin", "feature", cwd=target)
        remote_tip = self.git("rev-parse", "feature", cwd=remote)
        self.git("reset", "--hard", tip, cwd=target)
        self.fake_merged_prs(tip)
        self.assertEqual(self.run_quill("remove", "feature", "--delete-branch", "--delete-remote", ok=False),
                         "Removal blocked: origin/feature is not merged into main.\n")
        self.assertEqual(self.git("rev-parse", "feature", cwd=remote), remote_tip)
        self.assertEqual(self.git("rev-parse", "feature"), tip)
        self.assertTrue(target.exists())

    def test_discard_ignored_prints_summary_and_preserves_the_branch(self):
        target = self.create()
        (self.repo / ".git/info/exclude").write_text("*.cache\n")
        (target / "-first\nline.cache").touch()
        (target / "second file").mkdir()
        (target / "second file/one.cache").touch()
        (target / "second file/two.cache").touch()
        self.assertEqual(self.run_quill("remove", "feature", "--discard-ignored"),
                         "Discarding ignored: 3 files in -first\\nline.cache, second file/\n"
                         f"Removed worktree: {target}\nPreserved local branch: feature\nMain worktree: {self.repo}\n")
        self.assertFalse(target.exists())
        self.assertTrue(self.git("rev-parse", "feature"))

    def test_discard_ignored_still_blocks_other_work_and_git_operations(self):
        target = self.create()
        ignored = target / "private.cache"
        ignored.write_text("keep")
        (self.repo / ".git/info/exclude").write_text("*.cache\n")
        for mode in ("unstaged", "staged", "untracked", "operation"):
            with self.subTest(mode=mode):
                if mode in ("unstaged", "staged"):
                    (target / "file").write_text("pending")
                    if mode == "staged":
                        self.git("add", "file", cwd=target)
                elif mode == "untracked":
                    (target / "untracked").touch()
                else:
                    marker = Path(self.git("rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD", cwd=target))
                    marker.write_text(self.git("rev-parse", "HEAD", cwd=target) + "\n")
                output = self.run_quill("remove", "feature", "--discard-ignored", ok=False)
                self.assertIn("Git operation is in progress" if mode == "operation" else "changes exist", output)
                self.assertEqual(ignored.read_text(), "keep")
                self.git("restore", "--staged", "--worktree", "file", cwd=target)
                (target / "untracked").unlink(missing_ok=True)

    def test_strict_removal_blocks_when_git_cannot_read_operation_state(self):
        target = self.create_land_worktree()
        tip = self.commit_worktree_change(target)
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "--git-path" in sys.argv and sys.argv[-1] == "MERGE_HEAD":
    print("fake git failure", file=sys.stderr)
    sys.exit(128)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        for command in (("remove", "feature", "--delete-branch"),
                        ("remove", "feature", "--discard-ignored"), ("land", "feature")):
            with self.subTest(command=command):
                result = subprocess.run([str(self.package / "quill"), "worktree", *command],
                                        cwd=self.repo, env=self.env, text=True, capture_output=True, timeout=20)
                prefix = "Land" if command[0] == "land" else "Removal"
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr,
                                 f"{prefix} blocked: Git could not check for an operation in progress. Check the worktree.\n")
                self.assertTrue(target.is_dir())
                self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_strict_removal_preserves_git_warnings_on_success(self):
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "--git-path" in sys.argv and sys.argv[-1] == "MERGE_HEAD":
    print("warning: Git read succeeded", file=sys.stderr, flush=True)
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')
        for flag in ("--delete-branch", "--discard-ignored"):
            with self.subTest(flag=flag):
                branch = flag.removeprefix("--")
                target = self.create(branch)
                result = subprocess.run([str(self.package / "quill"), "worktree", "remove", branch, flag],
                                        cwd=self.repo, env=self.env, text=True, capture_output=True, timeout=20)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stderr, "warning: Git read succeeded\n" * 2)
                disposition = (f"Deleted branch: {branch} (no commits)" if flag == "--delete-branch"
                               else f"Preserved local branch: {branch}")
                self.assertEqual(result.stdout,
                                 f"Removed worktree: {target}\n{disposition}\nMain worktree: {self.repo}\n")

    def test_main_unknown_and_detached_removal_are_refused(self):
        self.run_quill("remove", str(self.repo), ok=False)
        self.run_quill("remove", str(self.root), ok=False)
        detached = self.root / "detached"
        self.git("worktree", "add", "-q", "--detach", str(detached))
        self.run_quill("remove", str(detached), ok=False)
        self.assertTrue(detached.exists())

    def test_pending_changes_and_ignored_files_block_removal(self):
        target = self.create()
        for mode in ("unstaged", "staged", "untracked", "ignored"):
            with self.subTest(mode=mode):
                if mode in ("unstaged", "staged"):
                    (target / "file").write_text("changed")
                    if mode == "staged": self.git("add", "file", cwd=target)
                elif mode == "untracked": (target / "untracked").touch()
                else:
                    (self.repo / ".git/info/exclude").write_text("secret.env\n")
                    (target / "secret.env").write_text("private")
                self.run_quill("remove", "feature", ok=False)
                self.assertTrue(target.exists())
                self.git("restore", "--staged", "--worktree", "file", cwd=target)
                for name in ("untracked", "secret.env"):
                    (target / name).unlink(missing_ok=True)

    def test_locked_worktree_is_preserved(self):
        target = self.create()
        self.git("worktree", "lock", str(target))
        self.run_quill("remove", "feature", ok=False)
        self.assertTrue(target.exists())

    def test_remote_removal_requires_upstream_and_pushed_commits(self):
        self.remote()
        target = self.create()
        self.assertIn("upstream", self.run_quill("remove", "feature", ok=False))
        self.git("push", "-qu", "origin", "feature", cwd=target)
        (target / "file").write_text("unpushed")
        self.git("commit", "-qam", "Unpushed", cwd=target)
        self.assertIn("unpushed commits", self.run_quill("remove", "feature", ok=False))
        self.git("push", "-q", cwd=target)
        self.run_quill("remove", "feature")
        self.assertFalse(target.exists())
        self.assertTrue(self.git("rev-parse", "feature"))

    def test_plain_remove_accepts_local_squash_landed_tree_and_preserves_branch(self):
        self.remote()
        self.run_quill("create", "--branch", "feature", "--from", "main", "--no-preview")
        target = self.repo / ".worktrees/feature"
        tip = self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squash branch")
        self.assertNotEqual(tip, self.git("rev-parse", "main"))
        self.assertEqual(self.git("rev-parse", "feature^{tree}"), self.git("rev-parse", "main^{tree}"))

        result = self.run_quill("remove", "feature")

        self.assertEqual(result, f"Removed worktree: {target}\nPreserved local branch: feature\nMain worktree: {self.repo}\n")
        self.assertFalse(target.exists())
        self.assertEqual(self.git("rev-parse", "feature"), tip)

    def test_plain_remove_keeps_unproven_or_configured_upstream_branches(self):
        self.remote()
        for scenario in ("different-tree", "fresh", "missing-start", "missing-base", "self-base",
                         "partial-upstream", "local-upstream", "missing-remote", "worktree-upstream"):
            with self.subTest(scenario=scenario):
                branch = "feature-" + scenario
                self.run_quill("create", "--branch", branch, "--from", "main", "--no-preview")
                target = self.repo / ".worktrees" / branch
                if scenario != "fresh":
                    (target / "file").write_text(branch + "\n")
                    self.git("commit", "-qam", "Branch work", cwd=target)
                    if scenario != "different-tree":
                        self.git("merge", "--squash", branch)
                        self.git("commit", "-qm", "Squash branch")
                if scenario == "missing-start": self.git("config", "--unset", f"branch.{branch}.quill-start")
                if scenario == "missing-base": self.git("config", f"branch.{branch}.quill-base", "absent")
                if scenario == "self-base": self.git("config", f"branch.{branch}.quill-base", branch)
                if scenario == "partial-upstream": self.git("config", f"branch.{branch}.remote", "origin")
                if scenario == "local-upstream":
                    self.git("config", f"branch.{branch}.remote", ".")
                    self.git("config", f"branch.{branch}.merge", "refs/heads/main")
                if scenario == "worktree-upstream":
                    self.git("config", "extensions.worktreeConfig", "true")
                    self.git("config", "--worktree", f"branch.{branch}.remote", "", cwd=target)
                if scenario == "missing-remote":
                    self.git("config", f"branch.{branch}.remote", "absent")
                    self.git("config", f"branch.{branch}.merge", "refs/heads/branch")
                result = self.run_quill_process("remove", branch)
                self.assertEqual(result.returncode, 1, scenario)
                self.assertEqual(result.stderr, "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n")
                self.assertTrue(target.exists(), scenario)
                self.git("worktree", "remove", str(target))
                self.git("branch", "-D", branch)

    def test_plain_remove_does_not_use_replacement_objects_to_prove_trees(self):
        self.remote()
        self.run_quill("create", "--branch", "feature", "--from", "main", "--no-preview")
        target = self.repo / ".worktrees/feature"
        self.commit_worktree_change(target)
        self.git("replace", "main", "feature")

        result = self.run_quill_process("remove", "feature")

        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n")
        self.assertTrue(target.exists())

    def test_plain_remove_does_not_prove_landing_when_upstream_config_read_fails(self):
        self.remote()
        self.run_quill("create", "--branch", "feature", "--from", "main", "--no-preview")
        target = self.repo / ".worktrees/feature"
        self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squash branch")
        self.fail_git('"--get-all" in sys.argv and sys.argv[-1] == "branch.feature.remote"', "config error", 128)

        result = self.run_quill_process("remove", "feature")

        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n")
        self.assertTrue(target.exists())

    def test_plain_remove_rechecks_the_base_before_removal(self):
        self.remote()
        self.run_quill("create", "--branch", "feature", "--from", "main", "--no-preview")
        target = self.repo / ".worktrees/feature"
        self.commit_worktree_change(target)
        self.git("merge", "--squash", "feature")
        self.git("commit", "-qm", "Squash branch")
        original_base = self.git("rev-parse", "main^")
        real_git = shutil.which("git")
        self.script(self.bin / "git", f'''
if "show-ref" in sys.argv and sys.argv[-1] == "refs/heads/main":
    marker = root / "base-checked"
    if marker.exists():
        subprocess = __import__("subprocess")
        subprocess.check_call([{real_git!r}, "-C", {str(self.repo)!r}, "update-ref", "refs/heads/main", {original_base!r}])
    marker.touch()
os.execv({real_git!r}, [{real_git!r}, *sys.argv[1:]])
''')

        result = self.run_quill_process("remove", "feature")

        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n")
        self.assertTrue(target.exists())

    def test_missing_remote_branch_or_fetch_failure_blocks_removal(self):
        remote = self.remote()
        target = self.create()
        self.git("push", "-qu", "origin", "feature", cwd=target)
        self.git("push", "-q", "origin", "--delete", "feature")
        self.run_quill("remove", "feature", ok=False)
        self.assertTrue(target.exists())
        self.git("remote", "set-url", "origin", str(self.root / "unavailable"))
        self.run_quill("remove", "feature", ok=False)
        self.assertTrue(target.exists())

    def test_list_works_without_provider_or_tui(self):
        self.create()
        (self.bin / "codex").unlink()
        (self.package / ".deps/fzf/fzf").unlink()
        self.env["PATH"] = os.defpath
        output = self.run_quill("list")
        self.assertIn("[main]", output)
        self.assertIn("[linked] feature", output)
        self.assertIn("no remote", output)

    def test_protected_worktree_commands_reject_config_before_sourcing_it(self):
        config = self.root / "external.config"
        marker = self.root / "external-config-ran"
        config.write_text(f"touch {shlex.quote(str(marker))}\n")
        command_args = (
            ("create", "--config", str(config), "--branch", "feature/reject-create-leading", "--from", "HEAD", "--no-preview"),
            ("create", "--branch", "feature/reject-create-trailing", "--from", "HEAD", "--no-preview", "--config", str(config)),
            ("create", "--help", "--config", str(config)),
            ("remove", "--config", str(config), "feature"),
            ("remove", "feature", "--config", str(config)),
            ("remove", "--version", "--config", str(config)),
            ("land", "--config", str(config), "feature"),
            ("land", "feature", "--config", str(config)),
            ("sweep", "--config", str(config), "--dry-run"),
            ("sweep", "--dry-run", "--config", str(config)),
        )

        for args in command_args:
            with self.subTest(args=args):
                marker.unlink(missing_ok=True)
                result = self.run_quill_process(*args)
                self.assertFalse(marker.exists())
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertIn("--config", result.stderr)
                self.assertIn("available only with quill worktree list", result.stderr)

    def test_worktree_help_and_version_do_not_source_personal_config(self):
        marker = self.root / "personal-config-ran"
        config = Path(self.env["XDG_CONFIG_HOME"]) / "quillmit/quill.config"
        config.parent.mkdir(parents=True)
        config.write_text(f"touch {shlex.quote(str(marker))}\n")

        for args, expected in (
            (("create", "--help"), "Usage:"),
            (("remove", "--version"), "quill "),
        ):
            with self.subTest(args=args):
                marker.unlink(missing_ok=True)
                result = self.run_quill_process(*args)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertTrue(result.stdout.startswith(expected), result.stdout)
                self.assertEqual(result.stderr, "")
                self.assertFalse(marker.exists())

    def test_worktree_help_treats_verify_value_as_data(self):
        result = self.run_quill_process("land", "--verify", "--config", "--help")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(result.stdout.startswith("Usage:"), result.stdout)
        self.assertEqual(result.stderr, "")

    def test_worktree_help_explains_config_scope(self):
        result = self.run_quill_process("--help")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("quill worktree list [--config file] [--repo path]", result.stdout)
        self.assertIn("--config is supported only by list", result.stdout)
        self.assertIn("personal quill.config", result.stdout)

    def test_list_rejects_unknown_provider_and_invalid_model(self):
        for args, error in (
            (("--provider", "bogus"), "Unknown provider: bogus"),
            (("--model", "bogus model"), "Settings commands cannot be combined with execution commands or a repository."),
        ):
            with self.subTest(args=args):
                output = self.run_quill("list", *args, ok=False)
                self.assertEqual(output.strip(), error)

    def test_list_and_remove_validate_provider_settings_without_using_the_cli(self):
        target = self.create()
        config = self.root / "invalid.config"
        config.write_text("DEFAULT_PROVIDER=codex\nCODEX_MAX_PROMPT_BYTES=invalid\n")
        output = self.run_quill("list", "--config", str(config), ok=False)
        self.assertIn("Invalid CODEX_MAX_PROMPT_BYTES: invalid", output)
        self.assertFalse((self.root / "prompt").exists())
        self.assertTrue(target.is_dir())

        personal_config = Path(self.env["XDG_CONFIG_HOME"]) / "quillmit/quill.config"
        personal_config.parent.mkdir(parents=True)
        personal_config.write_text(config.read_text())
        for args in (("list",), ("remove", "feature")):
            with self.subTest(args=args):
                output = self.run_quill(*args, ok=False)
                self.assertIn("Invalid CODEX_MAX_PROMPT_BYTES: invalid", output)
                self.assertFalse((self.root / "prompt").exists())
                self.assertTrue(target.is_dir())

    def test_list_and_remove_reject_topic(self):
        target = self.create()
        for args in (("list",), ("remove", "feature")):
            with self.subTest(args=args):
                output = self.run_quill(*args, "--topic", "retry", ok=False)
                self.assertEqual(output.strip(), "Worktree command blocked: --kind, --prefix and --topic apply only to create. Use quill worktree create.")
                self.assertTrue(target.is_dir())

    def test_empty_repo_cannot_create_a_worktree(self):
        empty = self.root / "empty"
        self.git("init", "-q", str(empty))
        self.run_quill("create", "--branch", "feature", "--from", "HEAD", "--no-preview", cwd=empty, ok=False)
        self.assertFalse((empty / ".worktrees").exists())

    def test_non_repository_and_invalid_options_are_rejected(self):
        self.run_quill("create", "--branch", "one", "--from", "HEAD", "--no-preview", cwd=self.root, ok=False)
        for args in (("remove", "main", "--no-preview"), ("list", "--branch", "one"), ("create", "--from"), ("create", "--bogus")):
            with self.subTest(args=args):
                self.run_quill(*args, ok=False)
        self.assertFalse((self.repo / ".gitignore").exists())

    def test_tracked_worktree_directory_is_refused(self):
        directory = self.repo / ".worktrees"
        directory.mkdir()
        (directory / "keep").write_text("tracked")
        self.git("add", ".worktrees/keep")
        self.run_quill("create", "--branch", "one", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual((directory / "keep").read_text(), "tracked")

    def test_foreign_registered_worktree_is_not_removed(self):
        other = self.root / "other-repo"
        self.git("clone", "-q", str(self.repo), str(other))
        foreign = self.root / "foreign-worktree"
        self.git("worktree", "add", "-q", "-b", "foreign", str(foreign), cwd=other)
        self.run_quill("remove", str(foreign), ok=False)
        self.assertTrue(foreign.exists())

    def test_ignored_contents_are_not_sent_to_provider(self):
        (self.repo / ".git/info/exclude").write_text("secret.env\n")
        (self.repo / "secret.env").write_text("private-token-marker")
        self.run_quill("create", "a task", "--from", "HEAD", "--no-preview")
        self.assertNotIn("private-token-marker", (self.root / "prompt").read_text())

    def test_explicit_name_requires_no_provider(self):
        (self.bin / "codex").unlink()
        # Prove this also works when no host codex can be resolved.
        (self.package / "quill.config").write_text("DEFAULT_PROVIDER=claude\n")
        self.create("explicit")
        self.assertFalse((self.root / "prompt").exists())

    def test_existing_effective_ignore_rule_is_not_duplicated(self):
        original = "cache/\n.worktrees/\n"
        (self.repo / ".gitignore").write_text(original)
        self.create()
        self.assertEqual((self.repo / ".gitignore").read_text(), original)

    def test_overridden_ignore_rule_is_repaired(self):
        (self.repo / ".gitignore").write_text("/.worktrees/\n!/.worktrees/\n")
        self.create()
        self.git("check-ignore", ".worktrees/feature/file")

    def test_changes_during_fetch_block_removal(self):
        self.remote()
        target = self.create()
        self.git("push", "-qu", "origin", "feature", cwd=target)
        real_git = shutil.which("git")
        for mode in ("file", "commit"):
            with self.subTest(mode=mode):
                self.script(self.bin / "git", "import subprocess\nreal=" + repr(real_git) + "\n" +
                    "result=subprocess.run([real, *sys.argv[1:]])\n" +
                    "if 'fetch' in sys.argv and result.returncode == 0:\n" +
                    "    target=Path(" + repr(str(target)) + ")\n" +
                    "    (target/'file').write_text(" + repr(mode) + ")\n" +
                    ("    subprocess.run([real,'-C',str(target),'commit','-qam','Concurrent commit'],check=True)\n" if mode == "commit" else "") +
                    "sys.exit(result.returncode)\n")
                self.run_quill("remove", "feature", ok=False)
                self.assertTrue(target.exists())
                self.assertEqual((target / "file").read_text(), mode)
                (self.bin / "git").unlink()
                if mode == "file": self.git("restore", "file", cwd=target)

    def test_diverged_history_blocks_removal(self):
        remote = self.remote()
        target = self.create()
        self.git("push", "-qu", "origin", "feature", cwd=target)
        other = self.root / "other"
        self.git("clone", "-q", str(remote), str(other))
        self.git("switch", "-q", "feature", cwd=other)
        self.git("config", "user.name", "Remote Test", cwd=other)
        self.git("config", "user.email", "test@example.com", cwd=other)
        (other / "remote-file").write_text("remote")
        self.git("add", "remote-file", cwd=other)
        self.git("commit", "-qm", "Remote commit", cwd=other)
        self.git("push", "-q", cwd=other)
        (target / "file").write_text("local")
        self.git("commit", "-qam", "Local commit", cwd=target)
        self.assertIn("unpushed commits", self.run_quill("remove", "feature", ok=False))
        self.assertTrue(target.exists())

    def test_git_operations_block_removal_even_with_clean_files(self):
        target = self.create()
        for operation in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"):
            with self.subTest(operation=operation):
                marker = Path(self.git("rev-parse", "--path-format=absolute", "--git-path", operation, cwd=target))
                if operation.startswith("rebase"):
                    marker.mkdir()
                else: marker.write_text(self.git("rev-parse", "HEAD", cwd=target) + "\n")
                self.run_quill("remove", "feature", ok=False)
                self.assertTrue(target.exists())
                if marker.is_dir(): marker.rmdir()
                else: marker.unlink()

    def test_git_setup_failure_preserves_existing_work(self):
        real_git = shutil.which("git")
        before = self.git("rev-parse", "HEAD")
        self.script(self.bin / "git", "\nif 'worktree' in sys.argv and 'add' in sys.argv:\n    print('Simulated setup failure',file=sys.stderr)\n    sys.exit(1)\nos.execv(" + repr(real_git) + ", [" + repr(real_git) + ", *sys.argv[1:]])")
        self.run_quill("create", "--branch", "blocked", "--from", "HEAD", "--no-preview", ok=False)
        self.assertEqual(self.git("rev-parse", "HEAD"), before)
        self.assertEqual((self.repo / "file").read_text(), "initial\n")
        self.assertEqual(self.git("for-each-ref", "--format=%(refname)", "refs/heads/blocked"), "")
        self.assertIn("/.worktrees/", (self.repo / ".gitignore").read_text())


if __name__ == "__main__":
    unittest.main()
