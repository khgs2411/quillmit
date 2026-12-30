/** Worktree contracts: real Git, private fake UI, and fake AI; no network services. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Fixture } from "./test_tui_fixtures";
import { writeFixtureExecutable, writeFixtureShellScript } from "./test_fixtures/executable";

const read = (path: string) => readFileSync(path, "utf8");
function splitLines(value: string) {
  if (!value) return [];
  const lines = value.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";
function shellScript(path: string, body: string) {
  writeFixtureShellScript(path, body);
}
function realGitPath() {
  const path = Bun.which("git", { PATH: process.env.PATH });
  assert(path, "git not found in PATH");
  return path;
}
const quotedGitPath = () => shellQuote(realGitPath());
function wrapGit(f: WorktreeFixture, body: string) {
  shellScript(join(f.bin, "git"), `${body}\nexec ${quotedGitPath()} "$@"\n`);
}
export class CaseSkipped extends Error {}
let seed: Fixture | undefined;
export function cleanupSeed() { seed?.cleanup(); seed = undefined; }
process.on("exit", cleanupSeed);

class WorktreeFixture {
  root = realpathSync(mkdtempSync(join(tmpdir(), "quill-worktree-")));
  repo = join(this.root, "project with spaces");
  package = join(this.root, "package");
  bin = join(this.root, "bin");
  env: NodeJS.ProcessEnv;

  constructor() {
    if (!seed) {
      seed = new Fixture("worktree");
      const fzf = join(seed.package, ".deps/fzf/fzf");
      writeFixtureExecutable(
        fzf,
        '#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$WT_FAKE_SCRIPT" --fake-fzf "$@"\n',
      );
    }
    try {
      const executables = ["package/quill", "package/.deps/fzf/fzf", "bin/codex"];
      cpSync(seed.root, this.root, {
        recursive: true,
        filter: path => !executables.includes(relative(seed!.root, path)),
      });
      // The seed is private to this worker. Fixture writers unlink before replacing these files.
      for (const name of executables) linkSync(join(seed.root, name), join(this.root, name));
    } catch (error) {
      this.cleanup();
      throw error;
    }
    this.env = {
      ...seed.env,
      FLOW_ROOT: this.root,
      WT_TEST_ROOT: this.root,
      PATH: `${this.bin}:${process.env.PATH}`,
      XDG_CACHE_HOME: join(this.root, "cache"),
      XDG_CONFIG_HOME: join(this.root, "config"),
      FZF_DEFAULT_OPTS: "--filter=Create",
      WT_FAKE_SCRIPT: import.meta.path,
    };
  }
  git(args: string[], cwd = this.repo): string {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  process(
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
  ) {
    const result = spawnSync(
      join(this.package, "quill"),
      ["worktree", ...args],
      {
        cwd: options.cwd ?? this.repo,
        env: options.env ?? this.env,
        encoding: "utf8",
        timeout: 20000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (result.error) throw result.error;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
  run(args: string[], options: { ok?: boolean; cwd?: string } = {}): string {
    const result = this.process(args, options);
    assert.equal(
      result.status === 0,
      options.ok ?? true,
      result.stdout + result.stderr,
    );
    return result.stdout + result.stderr;
  }
  create(name = "feature", cwd = this.repo) {
    this.run(["create", "--branch", name, "--from", "HEAD", "--no-preview"], {
      cwd,
    });
    return join(this.repo, ".worktrees", name);
  }
  remote() {
    const remote = join(this.root, "remote.git");
    this.git(["init", "-q", "--bare", "-b", "main", remote]);
    this.git(["remote", "add", "origin", remote]);
    this.git(["push", "-qu", "origin", "main"]);
    return remote;
  }
  remoteBase() {
    this.remote();
    this.git(["switch", "-qc", "staging/next"]);
    writeFileSync(join(this.repo, ".gitignore"), "/.worktrees/\n");
    this.git(["add", ".gitignore"]);
    this.git(["commit", "-qm", "Remote base update"]);
    this.git(["push", "-q", "origin", "staging/next"]);
    this.git(["switch", "-q", "main"]);
    this.git(["branch", "-D", "staging/next"]);
  }
  nestedClone(target: string, relative = "deps/deep/clone with spaces") {
    const nested = join(target, relative);
    this.git(["clone", "-q", this.repo, nested]);
    this.git(["config", "user.name", "Test"], nested);
    this.git(["config", "user.email", "test@example.com"], nested);
    return nested;
  }
  usePathWithoutGh() {
    const bin = join(this.root, "offline-bin");
    mkdirSync(bin);
    for (const tool of [
      "awk",
      "dirname",
      "git",
      "mkdir",
      "mktemp",
      "rm",
      "tr",
    ]) {
      const path = Bun.which(tool, { PATH: process.env.PATH });
      assert(path, `${tool} not found in PATH`);
      symlinkSync(path, join(bin, tool));
    }
    this.env.PATH = bin;
  }
  fakeMergedPrs(tips: string[] = [], base = "main", branch = "feature") {
    const remotes = this.git(["remote"]).split("\n").filter(Boolean);
    const configured = spawnSync(
      "git",
      ["config", "--get", `branch.${base}.remote`],
      { cwd: this.repo, encoding: "utf8" },
    );
    let selected =
      configured.status === 0
        ? configured.stdout.trim()
        : remotes.includes("origin")
          ? "origin"
          : remotes.length === 1
            ? remotes[0]
            : "";
    if (!selected) {
      selected = "github";
      if (!remotes.includes("github"))
        this.git([
          "remote",
          "add",
          "github",
          "git@github.com:quill-tests/example.git",
        ]);
    } else {
      const url = this.git(["remote", "get-url", selected]);
      if (!url.startsWith("git@github.com:")) {
        this.git([
          "remote",
          "set-url",
          selected,
          "git@github.com:quill-tests/example.git",
        ]);
        writeFileSync(join(this.root, "ssh-url"), url);
        this.launcher(join(this.bin, "ssh"), "ssh");
      }
    }
    writeFileSync(
      join(this.root, "merged-prs"),
      JSON.stringify({ tips, base, branch }),
    );
    this.launcher(join(this.bin, "gh"), "gh");
  }
  launcher(path: string, mode: string) {
    writeFixtureExecutable(
      path,
      `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$WT_FAKE_SCRIPT" --fake-${mode} "$@"\n`,
    );
  }
  runLand(args: string[], status = 0) {
    if (!existsSync(join(this.bin, "gh"))) this.fakeMergedPrs();
    const result = this.process(["land", ...args]);
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result;
  }
  runSweep(args: string[] = [], status = 0, cwd = this.repo) {
    const result = this.process(["sweep", ...args], { cwd });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result;
  }
  createLandWorktree(name = "feature", cwd = this.repo) {
    appendFileSync(join(this.repo, ".gitignore"), "/.worktrees/\n");
    this.git(["add", ".gitignore"]);
    this.git(["commit", "-qm", "Ignore worktrees"]);
    return this.create(name, cwd);
  }
  commitWorktreeChange(target: string) {
    writeFileSync(join(target, "file"), "branch work\n");
    this.git(["commit", "-qam", "Branch work"], target);
    return this.git(["rev-parse", "HEAD"], target);
  }
  assertBranchRemoved(target: string, branch = "feature") {
    assert(!existsSync(target));
    assert(
      !this.git(["for-each-ref", "--format=%(refname)", "refs/heads"])
        .split("\n")
        .includes(`refs/heads/${branch}`),
    );
  }
  baseState(base = this.repo) {
    return [
      this.git(["rev-parse", "HEAD"], base),
      this.git(["ls-files", "--stage"], base),
      this.git(["status", "--porcelain"], base),
      readFileSync(join(base, "file")),
    ] as const;
  }
  assertLandBlocked(
    message: string,
    args: string[],
    base = this.repo,
    stdout = "",
  ) {
    const before = this.baseState(base);
    const result = this.runLand(args, 1);
    assert.equal(result.stderr, message + "\n");
    assert.equal(result.stdout, stdout);
    assert.deepEqual(this.baseState(base), before);
  }
  async preview(actions: string[], args: string[], edit?: string) {
    writeFileSync(join(this.root, "actions"), actions.join("\n"));
    let output = "";
    const process = Bun.spawn(
      [join(this.package, "quill"), "worktree", "create", ...args],
      {
        cwd: this.repo,
        env: this.env,
        terminal: {
          cols: 120,
          rows: 40,
          data: (terminal, data) => {
            output += Buffer.from(data).toString();
            if (edit !== undefined && output.includes("Task description")) {
              terminal.write(edit + "\n");
              edit = undefined;
            }
          },
        },
      },
    );
    try {
      const deadline = performance.now() + 20000;
      while (process.exitCode === null) {
        assert(performance.now() < deadline, output);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(process.exitCode, 0, output);
    } finally {
      if (process.exitCode === null) process.kill("SIGKILL");
      await process.exited;
      process.terminal!.close();
    }
  }
  cleanup() {
    rmSync(this.root, { recursive: true, force: true });
  }
}

function worktree(run: (fixture: WorktreeFixture) => void) {
  const fixture = new WorktreeFixture();
  try {
    run(fixture);
  } finally {
    fixture.cleanup();
  }
}
async function worktreeAsync(run: (fixture: WorktreeFixture) => Promise<void>) {
  const fixture = new WorktreeFixture();
  try {
    await run(fixture);
  } finally {
    fixture.cleanup();
  }
}

// Uses WorktreeFixture, child_process.spawn/spawnSync, fs.chmodSync, and timers.
const landBlocked = (
  f: WorktreeFixture,
  message: string,
  args: string[],
  stdout = "",
) => f.assertLandBlocked(message, args, undefined, stdout);
function landSquashProof(f: WorktreeFixture, target: string, tip: string) {
  f.git(["merge", "--squash", "feature"]);
  f.git(["commit", "-qm", "Squashed branch"]);
  f.fakeMergedPrs([f.git(["rev-parse", "main^"])]);
  f.assertLandBlocked("Land blocked: verify failed (exit 7).", [
    "feature",
    "--verify",
    "exit 7",
  ]);
  assert(statSync(target).isDirectory());
  f.fakeMergedPrs([tip]);
  const before = f.baseState(),
    result = f.runLand(["feature", "--verify", "exit 7"]);
  assert.equal(
    result.stdout,
    `Already merged: feature\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
  );
  assert.equal(result.stderr, "");
  assert.deepEqual(f.baseState(), before);
  f.assertBranchRemoved(target);
}
function landRestoreIncomplete(f: WorktreeFixture, interrupted: boolean) {
  writeFileSync(join(f.repo, ".gitignore"), "ignored\n");
  const target = f.createLandWorktree();
  writeFileSync(join(target, "file"), "branch change\n");
  writeFileSync(join(target, "new file"), "branch addition\n");
  f.git(["add", "file", "new file"], target);
  f.git(["commit", "-qm", "Change and add files"], target);
  writeFileSync(join(f.repo, "ignored"), "keep this\n");
  const before = f.baseState();
  wrapGit(
    f,
    `if [ "$1" = -C ] && [ "$3" = merge ]; then printf 'partial merge\\n' > "$2/file"; printf 'branch addition\\n' > "$2/new file"; ${interrupted ? 'kill -TERM "$PPID";' : ""} exit 1; fi`,
  );
  const result = f.runLand(["feature"], interrupted ? 143 : 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    interrupted
      ? ""
      : "Land blocked: Git could not merge feature into main. Check the base worktree.\n",
  );
  assert.deepEqual(f.baseState(), before);
  assert(!existsSync(join(f.repo, "new file")));
  assert.equal(read(join(f.repo, "ignored")), "keep this\n");
  assert(!existsSync(join(f.repo, ".git/MERGE_HEAD")));
  assert(statSync(target).isDirectory());
}
function landCapture(child: ReturnType<typeof spawn>) {
  let stdout = "",
    stderr = "";
  child.stdout!.on("data", (chunk) => (stdout += chunk.toString()));
  child.stderr!.on("data", (chunk) => (stderr += chunk.toString()));
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    },
  );
}
async function landWait(
  predicate: () => boolean,
  child: ReturnType<typeof spawn>,
) {
  const deadline = Date.now() + 20_000;
  while (!predicate()) {
    assert.equal(child.exitCode, null, "process exited before ready");
    assert(Date.now() < deadline, "process never became ready");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function withWorktreeLock(
  f: WorktreeFixture,
  shared: boolean,
  run: (release: () => Promise<void>) => Promise<void>,
) {
  const lock = join(f.repo, ".git/quill-worktree.lock");
  const ready = join(f.root, "lock-ready");
  appendFileSync(lock, "");
  const holder = spawn("/bin/zsh", ["-fc", `zmodload zsh/system && zsystem flock ${shared ? "-r" : ""} "$1" && : > "$2" && read -r release`, "lock-holder", lock, ready], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const result = landCapture(holder);
  const release = async () => {
    holder.stdin!.end("release\n");
    const done = await result;
    assert.equal(done.status, 0, done.stderr);
  };
  try {
    await landWait(() => existsSync(ready), holder);
    await run(release);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
    await result;
  }
}

async function landAwaitResult<T>(
  result: Promise<T>,
  timeout: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("process did not exit")),
          timeout,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const unorderedCases: Record<string, () => void | Promise<void>> = {
  "test_worktree.WorktreeContracts.test_land_retires_squash_merged_branch_with_refused_line":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["^forbidden:"]}));
      f.git(["add", "quill.json"]);
      f.git(["commit", "-qm", "Configure refused lines"]);
      const target = f.createLandWorktree();
      f.commitWorktreeChange(target);
      f.git(["commit", "--allow-empty", "-qm", "Bad commit", "-m", "Forbidden: trailer"], target);
      const tip = f.git(["rev-parse", "HEAD"], target);
      f.git(["merge", "--squash", "feature"]);
      f.git(["commit", "-qm", "Squashed branch"]);
      f.fakeMergedPrs([tip]);
      const before = f.baseState();
      assert(f.runLand(["feature"]).stdout.includes("Already merged: feature"));
      assert.deepEqual(f.baseState(), before);
      f.assertBranchRemoved(target);
    }),
  "test_worktree.WorktreeContracts.test_start_records_remote_base_without_default_remote":
    () => worktree((f) => {
      f.remote();
      f.git(["remote", "rename", "origin", "up"]);
      f.git(["branch", "--unset-upstream", "main"]);
      f.git(["remote", "add", "fork", join(f.root, "remote.git")]);
      f.git(["fetch", "fork"]);
      const clone = join(f.root, "clone");
      f.git(["clone", join(f.root, "remote.git"), clone]);
      f.git(["config", "user.name", "Test"], clone);
      f.git(["config", "user.email", "test@example.com"], clone);
      f.git(["commit", "--allow-empty", "-qm", "Remote ahead"], clone);
      f.git(["push"], clone);
      f.git(["fetch", "up"]);
      const target = join(f.root, "host");
      f.git(["worktree", "add", "--detach", target, "up/main"]);
      f.run(["start", "--branch", "issue/new", "--from", "main"], { cwd: target });
      assert.equal(f.git(["config", "branch.issue/new.quill-start"]), f.git(["rev-parse", "up/main"]));
      f.git(["merge", "--ff-only", "up/main"]);
      assert(f.runSweep(["--dry-run"]).stdout.includes("kept issue/new: no commits yet"));
    }),
  "test_worktree.WorktreeContracts.test_start_records_differently_named_upstream":
    () => worktree((f) => {
      const remote = f.remote();
      f.git(["branch", "-m", "main", "trunk"]);
      const clone = join(f.root, "clone");
      f.git(["clone", remote, clone]);
      f.git(["config", "user.name", "Test"], clone);
      f.git(["config", "user.email", "test@example.com"], clone);
      f.git(["commit", "--allow-empty", "-qm", "Remote ahead"], clone);
      f.git(["push"], clone);
      f.git(["fetch", "origin"]);
      const target = join(f.root, "host");
      f.git(["worktree", "add", "--detach", target, "origin/main"]);
      f.run(["start", "--branch", "issue/new", "--from", "trunk"], { cwd: target });
      assert.equal(f.git(["config", "branch.issue/new.quill-start"]), f.git(["rev-parse", "origin/main"]));
      f.git(["merge", "--ff-only", "origin/main"]);
      assert(f.runSweep(["--dry-run"]).stdout.includes("kept issue/new: no commits yet"));
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_adopting_base_without_name":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "base", target, "main"]);
      const config = f.git(["config", "--local", "--list"]);
      const result = f.process(["start", "--from", "base"], { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: this worktree holds the base branch base. Detach it, or start from the main checkout.\n");
      assert.equal(f.git(["config", "--local", "--list"]), config);
    }),
  "test_worktree.WorktreeContracts.test_start_completes_adoption_when_post_checkout_hook_fails":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "--detach", target, "main"]);
      const ran = join(f.root, "hook-ran");
      shellScript(join(f.repo, ".git/hooks/post-checkout"), `touch ${shellQuote(ran)}\nexit 7\n`);
      writeFileSync(join(target, "file"), "staged");
      f.git(["add", "file"], target);
      writeFileSync(join(target, "file"), "unstaged");
      const before = f.baseState(target);
      assert.equal(f.run(["start", "--branch", "issue/new", "--from", "main"], { cwd: target }),
        `Adopted worktree: ${target}\nBranch: issue/new\nBase: main\n`);
      assert.equal(f.git(["branch", "--show-current"], target), "issue/new");
      assert.equal(f.git(["config", "branch.issue/new.quill-start"]), before[0]);
      assert.deepEqual(f.baseState(target), before);
      assert(existsSync(ran));
    }),
  "test_worktree.WorktreeContracts.test_create_refuses_invalid_setup":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"branch-names": ["["]}));
      const result = f.process(["create", "--branch", "issue/new", "--from", "main"]);
      assert.equal(result.status, 1);
      assert(result.stderr.includes('Invalid expression in branch-names: "["'));
      assert(!existsSync(join(f.repo, ".worktrees")));
      assert(!existsSync(join(f.repo, ".gitignore")));
    }),
  "test_worktree.WorktreeContracts.test_land_refuses_invalid_setup_even_when_merged":
    () => worktree((f) => {
      const target = f.createLandWorktree();
      f.commitWorktreeChange(target);
      f.git(["merge", "--no-ff", "feature"]);
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["["]}));
      f.git(["add", "quill.json"]);
      f.git(["commit", "-qm", "Invalid setup"]);
      const before = f.baseState();
      const result = f.runLand(["feature"], 1);
      assert(result.stderr.includes('Invalid expression in refused-lines: "["'));
      assert.deepEqual(f.baseState(), before);
      assert(existsSync(target));
    }),
  "test_worktree.WorktreeContracts.test_land_refused_lines_use_base_setup_and_leave_base_unmoved":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["^forbidden:"]}));
      f.git(["add", "quill.json"]);
      f.git(["commit", "-qm", "Configure refused lines"]);
      const target = f.createLandWorktree();
      f.git(["rm", "quill.json"], target);
      f.git(["commit", "-qm", "Remove rules"], target);
      f.git(["commit", "--allow-empty", "-qm", "Bad commit", "-m", "FORBIDDEN: one"], target);
      const before = f.baseState();
      const result = f.runLand(["feature"], 1);
      assert(result.stderr.includes("Land blocked: quill.json refuses these lines. Reword the commits, then retry:"));
      assert(result.stderr.includes("Bad commit\n    FORBIDDEN: one"));
      assert.deepEqual(f.baseState(), before);
      assert(existsSync(target));
    }),
  "test_worktree.WorktreeContracts.test_land_ignores_refused_lines_already_on_base":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["^forbidden:"]}));
      f.git(["add", "quill.json"]);
      f.git(["commit", "-qm", "Configure refused lines"]);
      const target = f.createLandWorktree();
      f.git(["commit", "--allow-empty", "-qm", "Base commit", "-m", "Forbidden: on base"]);
      f.commitWorktreeChange(target);
      f.git(["merge", "--no-edit", "main"], target);
      f.runLand(["feature", "--keep"]);
      assert.equal(f.git(["rev-parse", "HEAD^2"]), f.git(["rev-parse", "HEAD"], target));
    }),
  "test_worktree.WorktreeContracts.test_branch_names_checked_before_create_or_adopt":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"branch-names": ["issue/[a-z]+"]}));
      const result = f.process(["create", "--branch", "prefix/issue/test", "--from", "main"]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Branch name blocked: prefix/issue/test matches none of quill.json's branch-names:\nissue/[a-z]+\nRename it, or pass --any-name if the user chose this name.\n");
      assert(!existsSync(join(f.repo, ".worktrees")));
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "main"]);
      writeFileSync(join(target, "quill.json"), JSON.stringify({"branch-names": ["issue/[a-z]+"]}));
      assert.equal(f.process(["start", "--from", "main"], { cwd: target }).status, 1);
      assert.equal(f.git(["branch", "--show-current"], target), "host");
      f.run(["start", "--from", "main", "--any-name"], { cwd: target });
      assert(f.run(["start"], { cwd: target }).startsWith("Found worktree:"));
      f.run(["start", "--branch", "other", "--from", "main", "--any-name"]);
    }),
  "test_worktree.WorktreeContracts.test_branch_names_refuse_ai_proposal":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"branch-names": ["feature/.+"]}));
      const before = f.git(["for-each-ref", "--format=%(refname) %(objectname)"]);
      const result = f.process(["create", "retry failures", "--from", "main", "--no-preview"]);
      assert.equal(result.status, 1);
      assert(result.stderr.includes("Branch name blocked: issue/retries"));
      assert.equal(f.git(["for-each-ref", "--format=%(refname) %(objectname)"]), before);
      assert(!existsSync(join(f.repo, ".worktrees")));
      assert(!existsSync(join(f.repo, ".gitignore")));
    }),
  "test_worktree.WorktreeContracts.test_branch_names_anchor_both_alternatives":
    () => worktree((f) => {
      writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"branch-names": ["feature/[a-z]+|issue/[a-z]+"]}));
      for (const name of ["feature/test/extra", "prefix/issue/test"]) {
        const result = f.process(["create", "--branch", name, "--from", "main"]);
        assert.equal(result.status, 1);
        assert(result.stderr.includes(`Branch name blocked: ${name}`));
      }
      assert(!existsSync(join(f.repo, ".worktrees")));
      for (const name of ["feature/test", "issue/test"]) f.run(["create", "--branch", name, "--from", "main"]);
    }),

  "test_worktree.WorktreeContracts.test_start_renames_host_branch_and_land_uses_recorded_base":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "main"]);
      const tip = f.commitWorktreeChange(target);
      const state = f.baseState(target);
      assert.equal(f.run(["start", "--branch", "issue/host", "--from", "main"], { cwd: target }),
        `Adopted worktree: ${target}\nBranch: issue/host\nBase: main\n`);
      assert.deepEqual(f.baseState(target), state);
      assert.equal(f.git(["branch", "--show-current"], target), "issue/host");
      assert.equal(f.git(["config", "branch.issue/host.quill-base"]), "main");
      f.fakeMergedPrs([], "main", "issue/host");
      f.runLand(["issue/host", "--keep"]);
      assert.equal(f.git(["rev-parse", "HEAD^2"]), tip);
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_missing_name_invalid_base_and_taken_branch":
    () => worktree((f) => {
      f.git(["branch", "taken"]);
      const before = f.git(["for-each-ref", "--format=%(refname) %(objectname)"]);
      const config = f.git(["config", "--local", "--list"]);
      const worktrees = f.git(["worktree", "list", "--porcelain"]);
      for (const [args, message] of [
        [["start", "--from", "main"], "Start blocked: a new branch needs a name. Pass --kind and --topic, or --branch."],
        [["start", "--branch", "new", "--from", "HEAD"], "Start blocked: --from must name a local branch."],
        [["start", "--branch", "taken", "--from", "main"], "Start blocked: branch taken already exists. Choose another topic."],
      ] as const) {
        const result = f.process([...args]);
        assert.equal(result.status, 1);
        assert.equal(result.stderr, message + "\n");
        assert.equal(result.stdout, "");
        assert.equal(f.git(["for-each-ref", "--format=%(refname) %(objectname)"]), before);
        assert.equal(f.git(["config", "--local", "--list"]), config);
        assert.equal(f.git(["worktree", "list", "--porcelain"]), worktrees);
      }
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_renaming_base_and_missing_worktree":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "base", target, "main"]);
      let result = f.process(["start", "--branch", "new", "--from", "base"], { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: this worktree holds the base branch base. Detach it, or start from the main checkout.\n");
      assert.equal(f.git(["branch", "--show-current"], target), "base");
      renameSync(target, join(f.root, "moved"));
      result = f.process(["start", "--branch", "base", "--from", "main"]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: the worktree for base is missing from disk. Run git worktree prune first.\n");
      f.git(["init", "-q", target]);
      result = f.process(["start", "--branch", "base", "--from", "main"]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: the worktree for base is missing from disk. Run git worktree prune first.\n");
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_unrelated_history":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "--detach", target, "main"]);
      f.git(["switch", "--orphan", "unrelated"], target);
      f.git(["commit", "--allow-empty", "-qm", "Orphan"], target);
      const before = f.git(["for-each-ref", "--format=%(refname) %(objectname)"]);
      const result = f.process(["start", "--branch", "new", "--from", "main"], { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: unrelated shares no history with main. Pass --from <branch>.\n");
      assert.equal(f.git(["for-each-ref", "--format=%(refname) %(objectname)"]), before);
    }),
  "test_worktree.WorktreeContracts.test_start_adopts_at_either_base_tip":
    () => worktree((f) => {
      const remote = f.remote();
      const clone = join(f.root, "clone");
      f.git(["clone", remote, clone]);
      f.git(["config", "user.name", "Test"], clone);
      f.git(["config", "user.email", "test@example.com"], clone);
      f.git(["commit", "--allow-empty", "-qm", "Remote ahead"], clone);
      f.git(["push"], clone);
      f.git(["fetch", "origin"]);
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "origin/main"]);
      f.run(["start"], { cwd: target });
      assert.equal(f.git(["config", "branch.host.quill-start"]), f.git(["rev-parse", "HEAD"], target));
      assert(f.runSweep(["--dry-run"]).stdout.includes("no commits yet"));
      f.git(["merge", "--ff-only", "origin/main"]);
      f.git(["commit", "--allow-empty", "-qm", "Local ahead"]);
      const other = join(f.root, "other");
      f.git(["worktree", "add", "-b", "other", other, "main"]);
      f.run(["start", "--from", "main"], { cwd: other });
      assert.equal(f.git(["config", "branch.other.quill-start"]), f.git(["rev-parse", "HEAD"], other));
      assert(f.runSweep(["--dry-run"]).stdout.includes("no commits yet"));
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_bisect_and_remote_branch_rename":
    () => worktree((f) => {
      f.remote();
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "main"]);
      f.git(["push", "origin", "host"], target);
      const rename = ["start", "--branch", "other", "--from", "main"];
      let result = f.process(rename, { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: host has a remote branch, so it can't be renamed. Run start without a name to keep it.\n");
      f.git(["bisect", "start"], target);
      result = f.process(rename, { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: a Git operation is in progress. Finish or abort it first.\n");
      assert.equal(f.git(["branch", "--show-current"], target), "host");
    }),

  "test_worktree.WorktreeContracts.test_start_creates_and_finds_without_fetch":
    () => worktree((f) => {
      const target = join(f.repo, ".worktrees", "issue/retries");
      const created = f.run(["start", "--kind", "issue", "--topic", "retries", "--from", "main"]);
      assert(created.includes(`Created worktree: ${target}\nBranch: issue/retries\n`));
      assert(created.includes("Base: main\n"));
      const found = `Found worktree: ${target}\nBranch: issue/retries\nBase: main\n`;
      assert.equal(f.run(["start", "--branch", "issue/retries"]), found);
      assert.equal(f.run(["start"], { cwd: target }), found);
      assert.equal(f.run(["start", "--branch", "other"], { cwd: target }),
        found + "Note: this worktree holds issue/retries, not other.\n");
    }),
  "test_worktree.WorktreeContracts.test_start_adopts_named_worktree_from_main_and_finds_legacy_record":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "main"]);
      assert.equal(f.run(["start", "--branch", "host", "--from", "main"]),
        `Adopted worktree: ${target}\nBranch: host\nBase: main\n`);
      f.git(["config", "--unset", "branch.host.quill-base"]);
      f.git(["config", "branch.host.drive-base", "main"]);
      assert.equal(f.run(["start"], { cwd: target }),
        `Found worktree: ${target}\nBranch: host\nBase: main\n`);
      f.git(["switch", "--detach"], target);
      const result = f.process(["start", "--from", "main"], { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: a new branch needs a name. Pass --kind and --topic, or --branch.\n");
    }),
  "test_worktree.WorktreeContracts.test_start_blocks_main_on_another_branch":
    () => worktree((f) => {
      f.git(["checkout", "-qb", "elsewhere"]);
      const before = f.baseState();
      const result = f.process(["start", "--branch", "new", "--from", "main"]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: the main checkout is on elsewhere, not main. Switch it back, or use quill worktree create.\n");
      assert.deepEqual(f.baseState(), before);
    }),
  "test_worktree.WorktreeContracts.test_start_default_base_fetch_preserves_refs_when_blocked":
    () => worktree((f) => {
      const remote = f.remote();
      const clone = join(f.root, "clone");
      f.git(["clone", remote, clone]);
      f.git(["config", "user.name", "Test"], clone);
      f.git(["config", "user.email", "test@example.com"], clone);
      f.git(["commit", "--allow-empty", "-qm", "Remote ahead"], clone);
      f.git(["push"], clone);
      f.git(["checkout", "-qb", "elsewhere"]);
      const before = f.git(["for-each-ref", "--format=%(refname) %(objectname)"]);
      const result = f.process(["start", "--branch", "new"]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Start blocked: the main checkout is on elsewhere, not main. Switch it back, or use quill worktree create.\n");
      assert.equal(f.git(["for-each-ref", "--format=%(refname) %(objectname)"]), before);
      f.git(["checkout", "main"]);
      f.run(["start", "--branch", "new"]);
      assert.equal(f.git(["rev-parse", "new"]), f.git(["rev-parse", "HEAD"], clone));
    }),
  "test_worktree.WorktreeContracts.test_start_retries_atomic_base_record":
    () => worktree((f) => {
      const target = join(f.root, "host");
      f.git(["worktree", "add", "-b", "host", target, "main"]);
      const lock = join(f.repo, ".git/config.lock");
      writeFileSync(lock, "");
      const result = f.process(["start", "--from", "main"], { cwd: target });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, `Start blocked: could not write the base record. Kept worktree ${target} on branch host. Run start again to finish adoption.\n`);
      assert(!f.git(["config", "--local", "--list"]).includes("branch.host.quill-"));
      unlinkSync(lock);
      assert.equal(f.run(["start", "--from", "main"], { cwd: target }),
        `Adopted worktree: ${target}\nBranch: host\nBase: main\n`);
    }),

  "test_worktree.WorktreeContracts.test_local_creation_links_to_main_and_preserves_ignore_and_index":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, ".gitignore"), "cache/");
        const index = f.git(["write-tree"]);
        const target = f.create("feature/café");
        assert.equal(
          read(join(f.repo, ".gitignore")),
          "cache/\n/.worktrees/\n",
        );
        assert.equal(f.git(["write-tree"]), index);
        assert.equal(
          f.git(
            ["rev-parse", "--path-format=absolute", "--git-common-dir"],
            target,
          ),
          join(f.repo, ".git"),
        );
        assert.equal(
          f.git(["branch", "--show-current"], target),
          "feature/café",
        );
        f.create("second", target);
        assert(statSync(join(f.repo, ".worktrees/second")).isDirectory());
        assert(!existsSync(join(target, ".worktrees")));
        assert.equal(
          read(join(f.repo, ".gitignore")).split("/.worktrees/").length - 1,
          1,
        );
      }),
  "test_worktree.WorktreeContracts.test_ignore_notice_prints_only_when_create_changes_the_root_ignore":
    () =>
      worktree((f) => {
        const notice = "The root .gitignore update is not staged or committed.";
        const first = f.run([
          "create",
          "--branch",
          "one",
          "--from",
          "HEAD",
          "--no-preview",
        ]);
        assert(first.includes(notice));
        const second = f.run([
          "create",
          "--branch",
          "two",
          "--from",
          "HEAD",
          "--no-preview",
        ]);
        assert(!second.includes(notice));
      }),
  "test_worktree.WorktreeContracts.test_ai_reads_instructions_and_proposes_branch":
    () =>
      worktree((f) => {
        writeFileSync(
          join(f.repo, "AGENTS.md"),
          "Branch names use fix/ for defects.\n",
        );
        f.run(["create", "pr", "--from", "HEAD", "--no-preview"]);
        assert(
          statSync(join(f.repo, ".worktrees/issue/retries")).isDirectory(),
        );
        assert(read(join(f.root, "prompt")).includes("Branch names use fix/"));
        assert(read(join(f.root, "prompt")).includes("Task: pr"));
        assert(
          read(join(f.root, "prompt")).includes(
            "feature, issue, change-request, release",
          ),
        );
      }),
  "test_worktree.WorktreeContracts.test_local_repo_requires_explicit_base":
    () =>
      worktree((f) => {
        const output = f.run(
          ["create", "--branch", "feature", "--no-preview"],
          { ok: false },
        );
        assert(output.includes("--from HEAD"));
        assert(!existsSync(join(f.repo, ".gitignore")));
      }),
  "test_worktree.WorktreeContracts.test_ai_supplies_topic_for_a_selected_kind_or_prefix":
    () =>
      worktree((f) => {
        for (const [flag, namespace] of [
          ["--kind", "issue"],
          ["--prefix", "team/parser"],
        ]) {
          writeFileSync(
            join(f.root, "proposal"),
            "Topic: retries-502\nExisting: -\nReason: Covers retry failures.\n",
          );
          const output = f.run([
            "create",
            flag,
            namespace,
            "retries fail on 502",
            "--from",
            "HEAD",
            "--no-preview",
          ]);
          assert(
            output.split("\n").includes(`Branch: ${namespace}/retries-502`),
          );
          assert(
            statSync(
              join(f.repo, ".worktrees", namespace, "retries-502"),
            ).isDirectory(),
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_local_branch_refs_and_attached_head_record_the_base_and_start":
    () =>
      worktree((f) => {
        f.git(["branch", "selected/base"]);
        const current = join(f.root, "current");
        f.git(["worktree", "add", "-q", "-b", "current/base", current]);
        f.git(["commit", "-qm", "Current work", "--allow-empty"], current);
        for (const [ref, base, branch] of [
          ["selected/base", "selected/base", "feature/short-ref"],
          ["refs/heads/selected/base", "selected/base", "feature/full-ref"],
          ["HEAD", "current/base", "feature/attached-head"],
        ]) {
          const output = f.run(["create", "--branch", branch, "--from", ref], {
            cwd: current,
          });
          const start = f.git(["rev-parse", "refs/heads/" + base]);
          assert(output.split("\n").includes(`Base: ${base}`));
          assert.equal(
            f.git([
              "config",
              "--local",
              "--get",
              `branch.${branch}.quill-base`,
            ]),
            base,
          );
          assert.equal(
            f.git([
              "config",
              "--local",
              "--get",
              `branch.${branch}.quill-start`,
            ]),
            start,
          );
          assert.equal(f.git(["rev-parse", "refs/heads/" + branch]), start);
        }
      }),
  "test_worktree.WorktreeContracts.test_remote_tracking_refs_record_the_base_and_exact_start_without_fetching":
    () =>
      worktree((f) => {
        f.remoteBase();
        const start = f.git(["rev-parse", "refs/remotes/origin/staging/next"]);
        f.git(["branch", "staging/next", "main"]);
        f.git(["remote", "set-url", "origin", join(f.root, "unavailable.git")]);
        for (const [ref, branch] of [
          ["origin/staging/next", "feature/stale-local"],
          ["refs/remotes/origin/staging/next", "feature/full-remote-ref"],
        ]) {
          const output = f.run(["create", "--no-preview", "--branch", branch, "--from", ref, "--repo", f.repo]);
          assert(output.split("\n").includes("Base: staging/next"));
          assert.equal(f.git(["config", "--get", `branch.${branch}.quill-base`]), "staging/next");
          assert.equal(f.git(["config", "--get", `branch.${branch}.quill-start`]), start);
          assert.equal(f.git(["rev-parse", "refs/heads/" + branch]), start);
        }
        f.git(["branch", "-D", "staging/next"]);
        f.git(["remote", "rename", "origin", "team/upstream"]);
        const output = f.run(["create", "--branch", "feature/remote-only", "--from", "team/upstream/staging/next"]);
        assert(output.split("\n").includes("Base: staging/next"));
        assert.equal(f.git(["config", "--get", "branch.feature/remote-only.quill-base"]), "staging/next");
        assert.equal(f.git(["config", "--get", "branch.feature/remote-only.quill-start"]), start);
        assert.equal(f.git(["rev-parse", "refs/heads/feature/remote-only"]), start);
        assert.equal(f.git(["branch", "--list", "staging/next"]), "");
      }),
  "test_worktree.WorktreeContracts.test_exact_local_branch_wins_over_remote_tracking_ref":
    () =>
      worktree((f) => {
        f.remoteBase();
        f.git(["branch", "origin/staging/next", "main"]);
        const output = f.run(["create", "--branch", "feature/local", "--from", "origin/staging/next"]);
        assert(output.split("\n").includes("Base: origin/staging/next"));
        const start = f.git(["rev-parse", "refs/heads/origin/staging/next"]);
        assert.equal(f.git(["config", "--get", "branch.feature/local.quill-base"]), "origin/staging/next");
        assert.equal(f.git(["config", "--get", "branch.feature/local.quill-start"]), start);
        assert.equal(f.git(["rev-parse", "refs/heads/feature/local"]), start);
      }),
  "test_worktree.WorktreeContracts.test_sweep_retires_remote_based_branch_after_merge_into_remote_only_base":
    () =>
      worktree((f) => {
        f.remoteBase();
        f.run(["create", "--branch", "feature", "--from", "origin/staging/next"]);
        const target = join(f.repo, ".worktrees/feature");
        assert(f.runSweep().stdout.includes("kept feature: no commits yet"));
        f.commitWorktreeChange(target);
        assert(f.runSweep().stdout.includes("kept feature: not merged into staging/next"));
        f.git(["push", "-q", "origin", "feature:staging/next"]);
        assert(f.runSweep().stdout.includes("swept feature\n"));
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_reports_missing_local_remote_base_then_lands_into_it_when_available":
    () =>
      worktree((f) => {
        f.remoteBase();
        f.run(["create", "--branch", "feature", "--from", "origin/staging/next"]);
        const target = join(f.repo, ".worktrees/feature");
        const tip = f.commitWorktreeChange(target);
        assert.equal(f.process(["land", "feature"]).stderr, "Land blocked: base staging/next not found. Pass --into <branch>.\n");
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        unlinkSync(join(f.repo, ".gitignore"));
        f.git(["switch", "-qc", "staging/next", "refs/remotes/origin/staging/next"]);
        const result = f.process(["land", "feature"]);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(f.git(["rev-parse", "HEAD^2"]), tip);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_commit_tag_and_detached_head_print_no_base_and_write_no_record":
    () =>
      worktree((f) => {
        const commit = f.git(["rev-parse", "HEAD"]);
        f.git(["tag", "snapshot"]);
        f.git(["switch", "-q", "--detach"]);
        for (const [ref, branch] of [
          [commit, "from-commit"],
          ["snapshot", "from-tag"],
          ["HEAD", "from-detached"],
        ]) {
          const output = f.run(["create", "--branch", branch, "--from", ref]);
          assert(
            output
              .split("\n")
              .includes(`No base recorded: ${ref} is not a branch.`),
          );
          assert(!output.includes("Base:"));
          assert.equal(f.git(["rev-parse", "refs/heads/" + branch]), commit);
          const config = f.git(["config", "--local", "--list"]).split("\n");
          assert(
            !config.some((line) => line.startsWith(`branch.${branch}.quill-`)),
            config.join("\n"),
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_invalid_proposals_and_provider_failure_do_not_mutate_repo":
    () =>
      worktree((f) => {
        for (const response of [
          "",
          "Branch: ../../escape\nExisting: -\nReason: invalid\n",
          "Branch: feature/safe\nExisting: invented\nReason: invalid\n",
        ]) {
          writeFileSync(join(f.root, "proposal"), response);
          f.run(["create", "some task", "--from", "HEAD", "--no-preview"], {
            ok: false,
          });
          assert(!existsSync(join(f.repo, ".worktrees")));
          assert(!existsSync(join(f.repo, ".gitignore")));
        }
        writeFileSync(join(f.root, "fail-provider"), "");
        f.run(["create", "some task", "--from", "HEAD", "--no-preview"], {
          ok: false,
        });
        assert(!existsSync(join(f.repo, ".gitignore")));
      }),
  "test_worktree.WorktreeContracts.test_destination_and_ignore_symlinks_are_refused":
    () =>
      worktree((f) => {
        const outside = join(f.root, "outside");
        mkdirSync(outside);
        symlinkSync(outside, join(f.repo, ".worktrees"));
        f.run(["create", "--branch", "one", "--from", "HEAD", "--no-preview"], {
          ok: false,
        });
        assert.deepEqual(readdirSync(outside), []);
        unlinkSync(join(f.repo, ".worktrees"));
        writeFileSync(join(outside, "ignore"), "keep");
        symlinkSync(join(outside, "ignore"), join(f.repo, ".gitignore"));
        f.run(["create", "--branch", "one", "--from", "HEAD", "--no-preview"], {
          ok: false,
        });
        assert.equal(read(join(outside, "ignore")), "keep");
      }),
  "test_worktree.WorktreeContracts.test_existing_branch_and_destination_are_preserved":
    () =>
      worktree((f) => {
        const target = f.create();
        const head = f.git(["rev-parse", "feature"]);
        f.run(
          ["create", "--branch", "feature", "--from", "HEAD", "--no-preview"],
          { ok: false },
        );
        assert.equal(f.git(["rev-parse", "feature"]), head);
        assert(statSync(target).isDirectory());
        const occupied = join(f.repo, ".worktrees/occupied");
        mkdirSync(occupied);
        writeFileSync(join(occupied, "keep"), "keep");
        f.run(
          ["create", "--branch", "occupied", "--from", "HEAD", "--no-preview"],
          { ok: false },
        );
        assert.equal(read(join(occupied, "keep")), "keep");
      }),
  "test_worktree.WorktreeContracts.test_local_removal_preserves_committed_branch":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(target, "file"), "local work");
        f.git(["commit", "-qam", "Local work"], target);
        const head = f.git(["rev-parse", "HEAD"], target);
        f.run(["remove", target], { cwd: target });
        assert(!existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"]), head);
        assert(!f.git(["worktree", "list", "--porcelain"]).includes(target));
      }),
  "test_worktree.WorktreeContracts.test_plain_removal_keeps_exact_output_and_branch":
    () =>
      worktree((f) => {
        const target = f.create();
        const head = f.git(["rev-parse", "feature"]);
        assert.equal(
          f.run(["remove", "feature"]),
          `Removed worktree: ${target}\nPreserved local branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert(!existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"]), head);
      }),
  "test_worktree.WorktreeContracts.test_main_unknown_and_detached_removal_are_refused":
    () =>
      worktree((f) => {
        f.run(["remove", f.repo], { ok: false });
        f.run(["remove", f.root], { ok: false });
        const detached = join(f.root, "detached");
        f.git(["worktree", "add", "-q", "--detach", detached]);
        f.run(["remove", detached], { ok: false });
        assert(existsSync(detached));
      }),
  "test_worktree.WorktreeContracts.test_pending_changes_and_ignored_files_block_removal":
    () =>
      worktree((f) => {
        const target = f.create();
        for (const mode of ["unstaged", "staged", "untracked", "ignored"]) {
          if (mode === "unstaged" || mode === "staged") {
            writeFileSync(join(target, "file"), "changed");
            if (mode === "staged") f.git(["add", "file"], target);
          } else if (mode === "untracked")
            writeFileSync(join(target, "untracked"), "");
          else {
            writeFileSync(join(f.repo, ".git/info/exclude"), "secret.env\n");
            writeFileSync(join(target, "secret.env"), "private");
          }
          f.run(["remove", "feature"], { ok: false });
          assert(existsSync(target));
          f.git(["restore", "--staged", "--worktree", "file"], target);
          for (const name of ["untracked", "secret.env"])
            rmSync(join(target, name), { force: true });
        }
      }),
  "test_worktree.WorktreeContracts.test_locked_worktree_is_preserved": () =>
    worktree((f) => {
      const target = f.create();
      f.git(["worktree", "lock", target]);
      f.run(["remove", "feature"], { ok: false });
      assert(existsSync(target));
    }),
  "test_worktree.WorktreeContracts.test_empty_repo_cannot_create_a_worktree":
    () =>
      worktree((f) => {
        const empty = join(f.root, "empty");
        f.git(["init", "-q", empty]);
        f.run(
          ["create", "--branch", "feature", "--from", "HEAD", "--no-preview"],
          { cwd: empty, ok: false },
        );
        assert(!existsSync(join(empty, ".worktrees")));
      }),
  "test_worktree.WorktreeContracts.test_non_repository_and_invalid_options_are_rejected":
    () =>
      worktree((f) => {
        f.run(["create", "--branch", "one", "--from", "HEAD", "--no-preview"], {
          cwd: f.root,
          ok: false,
        });
        for (const args of [
          ["remove", "main", "--no-preview"],
          ["list", "--branch", "one"],
          ["create", "--from"],
          ["create", "--bogus"],
        ])
          f.run(args, { ok: false });
        assert(!existsSync(join(f.repo, ".gitignore")));
      }),
  "test_worktree.WorktreeContracts.test_tracked_worktree_directory_is_refused":
    () =>
      worktree((f) => {
        const directory = join(f.repo, ".worktrees");
        mkdirSync(directory);
        writeFileSync(join(directory, "keep"), "tracked");
        f.git(["add", ".worktrees/keep"]);
        f.run(["create", "--branch", "one", "--from", "HEAD", "--no-preview"], {
          ok: false,
        });
        assert.equal(read(join(directory, "keep")), "tracked");
      }),
  "test_worktree.WorktreeContracts.test_foreign_registered_worktree_is_not_removed":
    () =>
      worktree((f) => {
        const other = join(f.root, "other-repo");
        f.git(["clone", "-q", f.repo, other]);
        const foreign = join(f.root, "foreign-worktree");
        f.git(["worktree", "add", "-q", "-b", "foreign", foreign], other);
        f.run(["remove", foreign], { ok: false });
        assert(existsSync(foreign));
      }),
  "test_worktree.WorktreeContracts.test_ignored_contents_are_not_sent_to_provider":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, ".git/info/exclude"), "secret.env\n");
        writeFileSync(join(f.repo, "secret.env"), "private-token-marker");
        f.run(["create", "a task", "--from", "HEAD", "--no-preview"]);
        assert(!read(join(f.root, "prompt")).includes("private-token-marker"));
      }),
  "test_worktree.WorktreeContracts.test_explicit_name_requires_no_provider":
    () =>
      worktree((f) => {
        unlinkSync(join(f.bin, "codex"));
        writeFileSync(
          join(f.package, "quill.config"),
          "DEFAULT_PROVIDER=claude\n",
        );
        f.create("explicit");
        assert(!existsSync(join(f.root, "prompt")));
      }),
  "test_worktree.WorktreeContracts.test_existing_effective_ignore_rule_is_not_duplicated":
    () =>
      worktree((f) => {
        const original = "cache/\n.worktrees/\n";
        writeFileSync(join(f.repo, ".gitignore"), original);
        f.create();
        assert.equal(read(join(f.repo, ".gitignore")), original);
      }),
  "test_worktree.WorktreeContracts.test_overridden_ignore_rule_is_repaired":
    () =>
      worktree((f) => {
        writeFileSync(
          join(f.repo, ".gitignore"),
          "/.worktrees/\n!/.worktrees/\n",
        );
        f.create();
        f.git(["check-ignore", ".worktrees/feature/file"]);
      }),
  "test_worktree.WorktreeContracts.test_cancel_and_existing_suggestion_do_not_create":
    () =>
      worktreeAsync(async (f) => {
        await f.preview(["Cancel"], ["some task", "--from", "HEAD"]);
        assert(!existsSync(join(f.repo, ".worktrees")));
        const existing = f.create("existing");
        writeFileSync(
          join(f.root, "proposal"),
          "Branch: feature/new-task\nExisting: existing\nReason: Related task.\n",
        );
        await f.preview(
          ["Use existing worktree"],
          ["some task", "--from", "HEAD"],
        );
        assert(statSync(existing).isDirectory());
        assert(!existsSync(join(f.repo, ".worktrees/feature/new-task")));
      }),
  "test_worktree.WorktreeContracts.test_preview_edit_and_approval": () =>
    worktreeAsync(async (f) => {
      await f.preview(
        ["esc", "Create worktree"],
        ["first task", "--from", "HEAD"],
        "revised task",
      );
      assert(statSync(join(f.repo, ".worktrees/issue/retries")).isDirectory());
      assert(read(join(f.root, "prompt")).includes("Task: revised task"));
      assert(read(join(f.root, "previews")).includes("Path:"));
    }),
  "test_worktree.WorktreeContracts.test_ai_output_must_use_a_supported_kind_and_kebab_case_topic":
    () =>
      worktree((f) => {
        for (const branch of [
          "fix/retries",
          "feature/Two",
          "release/0.8.0/notes",
        ]) {
          writeFileSync(
            join(f.root, "proposal"),
            `Branch: ${branch}\nExisting: -\nReason: Retry failures.\n`,
          );
          f.run(
            ["create", "retries fail on 502", "--from", "HEAD", "--no-preview"],
            { ok: false },
          );
          assert(!existsSync(join(f.repo, ".worktrees")));
          assert(!existsSync(join(f.repo, ".gitignore")));
        }
      }),
  "test_worktree.WorktreeContracts.test_invalid_naming_options_do_not_change_repository_state":
    () =>
      worktree((f) => {
        f.remote();
        f.git(["update-ref", "-d", "refs/remotes/origin/main"]);
        const config = f.git(["config", "--local", "--list"]),
          refs = f.git(["show-ref"]);
        const cases: [string[], string][] = [
          [["--kind", "other", "--topic", "one"], "--kind"],
          [["--kind", "-feature", "--topic", "one"], "--kind requires a value"],
          [["--kind", "issue", "--prefix", "team"], "--kind"],
          [["--branch", "one", "--kind", "issue"], "--branch"],
          [["--branch", "one", "--prefix", "team"], "--branch"],
          [["--branch", "one", "--topic", "two"], "--branch"],
          [["--topic", "retry-502"], "--topic"],
          [["--prefix", "team/", "--topic", "one"], "branch name"],
          ...[
            "Two",
            "two_words",
            "two/words",
            "two--words",
            "two-",
            "two words",
          ].map((topic): [string[], string] => [
            ["--kind", "issue", "--topic", topic],
            "--topic",
          ]),
        ];
        for (const [args, reason] of cases) {
          const result = f.process(["create", ...args, "--no-preview"]);
          assert.equal(result.status, 1);
          assert.equal(result.stdout, "");
          assert.equal(splitLines(result.stderr).length, 1);
          assert(result.stderr.startsWith("Creation blocked: "), result.stderr);
          assert(result.stderr.includes(reason));
          assert.equal(f.git(["config", "--local", "--list"]), config);
          assert.equal(f.git(["show-ref"]), refs);
          assert(!existsSync(join(f.repo, ".gitignore")));
          assert(!existsSync(join(f.repo, ".worktrees")));
          assert(!existsSync(join(f.root, "prompt")));
        }
      }),
  "test_worktree.WorktreeContracts.test_default_base_is_fetched_remote_head_and_new_branch_has_no_upstream":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          clone = join(f.root, "other");
        f.git(["clone", "-q", remote, clone]);
        f.git(["config", "user.name", "Other"], clone);
        f.git(["config", "user.email", "other@example.com"], clone);
        writeFileSync(join(clone, "new"), "remote update");
        f.git(["add", "new"], clone);
        f.git(["commit", "-qm", "Remote update"], clone);
        f.git(["push", "-q"], clone);
        f.git(["branch", "origin/main"]);
        const output = f.run([
          "create",
          "--branch",
          "new-feature",
          "--no-preview",
        ]);
        const target = join(f.repo, ".worktrees/new-feature"),
          remoteHead = f.git(["rev-parse", "HEAD"], clone);
        assert.equal(f.git(["rev-parse", "HEAD"], target), remoteHead);
        assert.equal(
          f.git([
            "for-each-ref",
            "--format=%(upstream)",
            "refs/heads/new-feature",
          ]),
          "",
        );
        assert(output.split("\n").includes("Base: main"));
        assert.equal(
          f.git([
            "config",
            "--local",
            "--get",
            "branch.new-feature.quill-base",
          ]),
          "main",
        );
        assert.equal(
          f.git([
            "config",
            "--local",
            "--get",
            "branch.new-feature.quill-start",
          ]),
          remoteHead,
        );
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_updates_main_before_retiring_and_runs_hook_from_linked_repo":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        const hook = join(f.repo, ".git/hooks/post-merge");
        writeFileSync(
          hook,
          "#!/bin/sh\ntouch " + join(f.root, "hook-ran") + "\n",
        );
        chmodSync(hook, 0o755);
        const result = f.runSweep(["--pull", "--repo", target], 0, f.root);
        assert.equal(
          result.stdout,
          "Pulled main from origin/main.\nswept feature\n",
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), tip);
        assert.equal(f.git(["rev-parse", "origin/main"]), tip);
        assert(existsSync(join(f.root, "hook-ran")));
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_on_fetch_failure": () =>
    worktree((f) => {
      f.git(["remote", "add", "origin", join(f.root, "unavailable.git")]);
      const target = f.createLandWorktree();
      f.commitWorktreeChange(target);
      f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
      const result = f.runSweep([], 1);
      assert.equal(result.stdout, "");
      assert.equal(
        result.stderr,
        "Sweep blocked: Git could not fetch origin. Check the remote.\n",
      );
      assert(statSync(target).isDirectory());
    }),
  "test_worktree.WorktreeContracts.test_sweep_batches_merged_prs_for_a_base":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a");
      f.commitWorktreeChange(a);
      writeFileSync(join(a, "unique-a"), "a\n");
      f.git(["add", "unique-a"], a);
      f.git(["commit", "-qm", "Unique a"], a);
      const aTip = f.git(["rev-parse", "HEAD"], a);
      const b = f.create("b"), bTip = f.commitWorktreeChange(b);
      const c = f.create("c"), cTip = f.commitWorktreeChange(c);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `echo "$*" >> "$WT_TEST_ROOT/gh-calls"\ncase " $* " in *' --head '*) printf '%s\\n' ${shellQuote(aTip)};; *) printf '%s\\t%s\\t%s\\n' b main ${shellQuote(bTip)} c main ${shellQuote(cTip)};; esac\n`);
      const result = f.runSweep(["--dry-run"]);
      assert.equal(result.stdout, "would sweep a\nwould sweep b\nwould sweep c\n");
      const calls = splitLines(read(join(f.root, "gh-calls")));
      assert.equal(calls.length, 2);
      assert(calls[0].includes("--head a"));
    }),
  "test_worktree.WorktreeContracts.test_sweep_full_pr_list_falls_back_for_unmatched_tip":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a"), aTip = f.commitWorktreeChange(a);
      const b = f.create("b"), bTip = f.commitWorktreeChange(b);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `echo "$*" >> "$WT_TEST_ROOT/gh-calls"\ncase " $* " in *' --head a '*) printf '%s\\n' ${shellQuote(aTip)};; *' --head b '*) printf '%s\\n' ${shellQuote(bTip)};; *) printf '%s\\t%s\\t%s\\n' a main ${shellQuote(aTip)}; i=1; while [ "$i" -lt 100 ]; do printf 'other\\tmain\\twrong\\n'; i=$((i+1)); done;; esac\n`);
      assert.equal(f.runSweep(["--dry-run"]).stdout, "would sweep a\nwould sweep b\n");
      const calls = splitLines(read(join(f.root, "gh-calls")));
      assert.equal(calls.length, 3);
      assert(calls[2].includes("--head b"));
    }),
  "test_worktree.WorktreeContracts.test_sweep_uses_single_query_when_only_one_branch_needs_pr_proof":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a");
      f.commitWorktreeChange(a);
      writeFileSync(join(a, "unique-a"), "a\n");
      f.git(["add", "unique-a"], a);
      f.git(["commit", "-qm", "Unique a"], a);
      const aTip = f.git(["rev-parse", "HEAD"], a);
      const b = f.create("b");
      f.commitWorktreeChange(b);
      writeFileSync(join(b, "unique"), "b\n");
      f.git(["add", "unique"], b);
      f.git(["commit", "-qm", "Unique b"], b);
      f.git(["merge", "--no-ff", "-m", "Merged b", "b"]);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `echo "$*" >> "$WT_TEST_ROOT/gh-calls"\nprintf '%s\\n' ${shellQuote(aTip)}\n`);
      assert.equal(f.runSweep(["--dry-run"]).stdout, "would sweep a\nwould sweep b\n");
      const calls = splitLines(read(join(f.root, "gh-calls")));
      assert.equal(calls.length, 1);
      assert(calls[0].includes("--head a"));
    }),
  "test_worktree.WorktreeContracts.test_sweep_bulk_pr_requires_exact_head_base_and_tip":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a"), aTip = f.commitWorktreeChange(a);
      const b = f.create("b"), bTip = f.commitWorktreeChange(b);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `case " $* " in *' --head '*) :;; *) printf '%s\\t%s\\t%s\\n' other main ${shellQuote(aTip)} b other ${shellQuote(bTip)} a main wrong;; esac\n`);
      assert.equal(f.runSweep(["--dry-run"]).stdout, "kept a: not merged into main\nkept b: not merged into main\nNothing to sweep.\n");
      assert(statSync(a).isDirectory());
      assert(statSync(b).isDirectory());
    }),
  "test_worktree.WorktreeContracts.test_sweep_bulk_lookup_failure_stops_after_prior_output":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a"), aTip = f.commitWorktreeChange(a);
      const b = f.create("b");
      f.commitWorktreeChange(b);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `case " $* " in *' --head a '*) printf '%s\\n' ${shellQuote(aTip)};; *) exit 7;; esac\n`);
      const result = f.runSweep(["--dry-run"], 1);
      assert.equal(result.stdout, "would sweep a\n");
      assert.equal(result.stderr, "Sweep failed: gh pr list exited 7.\n");
      assert(statSync(a).isDirectory());
      assert(statSync(b).isDirectory());
    }),
  "test_worktree.WorktreeContracts.test_sweep_accepts_long_base_ref_names":
    () => worktree((f) => {
      f.remote();
      const base = ["x".repeat(80), "y".repeat(80), "z".repeat(80), "w".repeat(80)].join("/");
      f.git(["branch", base]);
      const a = f.createLandWorktree("a");
      f.commitWorktreeChange(a);
      f.git(["config", "branch.a.quill-base", base]);
      const b = f.create("b");
      f.commitWorktreeChange(b);
      f.git(["config", "branch.b.quill-base", base]);
      f.fakeMergedPrs([], base);
      shellScript(join(f.bin, "gh"), "exit 0\n");
      const result = f.runSweep(["--dry-run"]);
      assert.equal(result.stdout, `kept a: not merged into ${base}\nkept b: not merged into ${base}\nNothing to sweep.\n`);
    }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_case_distinct_base_caches":
    () => worktree((f) => {
      f.remote();
      const a = f.createLandWorktree("a");
      f.commitWorktreeChange(a);
      const b = f.create("b");
      f.commitWorktreeChange(b);
      f.git(["pack-refs", "--all"]);
      f.git(["branch", "MAIN"]);
      f.git(["config", "branch.b.quill-base", "MAIN"]);
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `echo "$*" >> "$WT_TEST_ROOT/gh-calls"\n`);
      f.runSweep(["--dry-run"]);
      const calls = splitLines(read(join(f.root, "gh-calls")));
      assert.equal(calls.length, 2);
      assert(calls[0].includes("--head a"));
      assert(calls[1].includes("--head b"));
    }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_dirty_and_locked_worktrees_then_continues":
    () =>
      worktree((f) => {
        const dirty = f.createLandWorktree("a"),
          locked = f.create("b"),
          clean = f.create("c");
        for (const [branch, target] of [
          ["a", dirty],
          ["b", locked],
          ["c", clean],
        ]) {
          f.git(
            ["commit", "--allow-empty", "-qm", `Work on ${branch}`],
            target,
          );
          f.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
        }
        writeFileSync(join(dirty, "pending"), "keep this");
        f.git(["worktree", "lock", locked]);
        const result = f.runSweep();
        assert.equal(
          result.stdout,
          "kept a: staged, unstaged, or untracked changes exist\nkept b: the worktree is locked\nswept c\n",
        );
        assert.equal(result.stderr, "");
        assert(existsSync(join(dirty, "pending")));
        assert(existsSync(locked));
        f.assertBranchRemoved(clean, "c");
      }),
  "test_worktree.WorktreeContracts.test_parallel_creates_each_record_their_base":
    () =>
      worktreeAsync(async (f) => {
        writeFileSync(join(f.repo, ".gitignore"), "/.worktrees/\n");
        const start = f.git(["rev-parse", "main"]);
        const branches = Array.from({ length: 8 }, (_, i) => `feature/p${i}`);
        const results = await Promise.all(
          branches.map((branch) => landCapture(spawn(
            join(f.package, "quill"),
            ["worktree", "create", "--branch", branch, "--from", "main", "--no-preview"],
            { cwd: f.repo, env: f.env, stdio: ["ignore", "pipe", "pipe"], timeout: 20000 },
          ))),
        );
        for (const [i, branch] of branches.entries()) {
          const { status, stdout, stderr } = results[i];
          assert.equal(status, 0, stdout + stderr);
          assert.equal(
            f.git(["config", "--local", "--get", `branch.${branch}.quill-base`]),
            "main",
          );
          assert.equal(
            f.git(["config", "--local", "--get", `branch.${branch}.quill-start`]),
            start,
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_worktree_commands_wait_for_an_exclusive_lock":
    () => worktreeAsync(async (f) => {
      const linked = f.create("existing");
      await withWorktreeLock(f, false, async (release) => {
        wrapGit(f, `case " $* " in *' rev-parse --show-toplevel '*) touch "$WT_TEST_ROOT/$WT_WAITER-ready";; *' worktree list '*) [ -e "$WT_TEST_ROOT/releasing" ] || exit 99;; esac`);
        const waiters = [
          { name: "create", args: ["create", "--branch", "waiting", "--from", "HEAD"], cwd: linked },
          { name: "list", args: ["list"], cwd: f.repo },
        ].map(({ name, args, cwd }) => {
          const child = spawn(join(f.package, "quill"), ["worktree", ...args], {
            cwd, env: { ...f.env, WT_WAITER: name }, stdio: ["ignore", "pipe", "pipe"], timeout: 20000,
          });
          return { name, child, result: landCapture(child) };
        });
        try {
          for (const { name, child } of waiters) {
            await landWait(() => existsSync(join(f.root, `${name}-ready`)), child);
          }
          await Bun.sleep(300);
          for (const { child } of waiters) assert.equal(child.exitCode, null);
          writeFileSync(join(f.root, "releasing"), "");
          await release();
          for (const { result } of waiters) {
            const done = await result;
            assert.equal(done.status, 0, done.stdout + done.stderr);
          }
          assert(existsSync(join(f.repo, ".worktrees/waiting")));
        } finally {
          for (const { child, result } of waiters) {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            await result;
          }
        }
      });
    }),
  "test_worktree.WorktreeContracts.test_create_lock_timeout_leaves_repository_unchanged":
    () => worktreeAsync(async (f) => {
      const before = f.git(["show-ref"]);
      f.env.QUILL_TEST_WORKTREE_LOCK_TIMEOUT = "0.5";
      await withWorktreeLock(f, true, async () => {
        const result = f.process(["create", "--branch", "blocked", "--from", "HEAD"]);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Creation blocked: could not acquire the worktree lock within 0.5 seconds. Retry after other worktree commands finish; check the repository Git directory if it persists.\n");
        assert.equal(f.git(["show-ref"]), before);
        assert(!existsSync(join(f.repo, ".gitignore")));
        assert(!existsSync(join(f.repo, ".worktrees")));
      });
    }),
  "test_worktree.WorktreeContracts.test_inventory_lock_timeout_blocks_list":
    () => worktreeAsync(async (f) => {
      f.env.QUILL_TEST_WORKTREE_LOCK_TIMEOUT = "0.5";
      await withWorktreeLock(f, false, async () => {
        const result = f.process(["list"]);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Worktree command blocked: could not acquire the worktree lock within 0.5 seconds. Retry after other worktree commands finish; check the repository Git directory if it persists.\n");
      });
    }),
  "test_worktree.WorktreeContracts.test_killed_create_releases_worktree_lock":
    () => worktreeAsync(async (f) => {
      wrapGit(f, `case " $* " in *' worktree add '*blocked*) touch "$WT_TEST_ROOT/ready"; while [ ! -e "$WT_TEST_ROOT/release" ]; do sleep 0.05; done; exit 1;; esac`);
      const child = spawn(join(f.package, "quill"), ["worktree", "create", "--branch", "blocked", "--from", "HEAD"], {
        cwd: f.repo, env: f.env, stdio: ["ignore", "pipe", "pipe"], timeout: 20000,
      });
      const result = landCapture(child);
      try {
        await landWait(() => existsSync(join(f.root, "ready")), child);
        const probe = spawnSync("/bin/zsh", ["-fc", 'zmodload zsh/system && zsystem flock -r -t 0.1 -i 0.05 "$1"', "probe", join(f.repo, ".git/quill-worktree.lock")]);
        assert.equal(probe.status, 2, probe.stderr.toString());
        child.kill("SIGKILL");
        writeFileSync(join(f.root, "release"), "");
        await result;
        f.create("after-kill");
        assert(existsSync(join(f.repo, ".worktrees/after-kill")));
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        writeFileSync(join(f.root, "release"), "");
        await result;
      }
    }),
  "test_worktree.WorktreeContracts.test_base_record_waits_for_a_released_git_config_lock":
    () =>
      worktreeAsync(async (f) => {
        const lock = join(f.repo, ".git/config.lock");
        const ready = join(f.root, "ready");
        const start = f.git(["rev-parse", "main"]);
        writeFileSync(lock, "");
        // Start the release timer when create reaches the config write, even on a busy machine.
        wrapGit(f, `case " $* " in *' rev-parse --path-format=absolute --git-path config '*) touch "$WT_TEST_ROOT/ready";; esac`);
        const child = spawn(
          join(f.package, "quill"),
          ["worktree", "create", "--branch", "feature/waiting", "--from", "main", "--no-preview"],
          { cwd: f.repo, env: f.env, stdio: ["ignore", "pipe", "pipe"], timeout: 20000 },
        );
        const result = landCapture(child);
        try {
          await landWait(() => existsSync(ready), child);
          await Bun.sleep(300);
          unlinkSync(lock);
          const { status, stdout, stderr } = await result;
          assert.equal(status, 0, stdout + stderr);
          assert.equal(
            f.git(["config", "--local", "--get", "branch.feature/waiting.quill-base"]),
            "main",
          );
          assert.equal(
            f.git(["config", "--local", "--get", "branch.feature/waiting.quill-start"]),
            start,
          );
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          await result;
        }
      }),
  "test_worktree.WorktreeContracts.test_base_record_respects_an_existing_git_config_lock":
    () =>
      worktree((f) => {
        const lock = join(f.repo, ".git/config.lock");
        writeFileSync(lock, "");
        const config = join(f.env.XDG_CONFIG_HOME!, "quillmit/quill.config");
        mkdirSync(join(f.env.XDG_CONFIG_HOME!, "quillmit"), {
          recursive: true,
        });
        writeFileSync(config, "setopt clobber_empty\n");
        const output = f.run(
          ["create", "--branch", "feature/locked", "--from", "HEAD"],
          { ok: false },
        );
        assert(output.includes("could not write the base record"));
        assert.deepEqual(readFileSync(lock), Buffer.from(""));
        assert(
          !f
            .git(["config", "--local", "--list"])
            .includes("branch.feature/locked.quill-"),
        );
        assert(
          statSync(join(f.repo, ".worktrees/feature/locked")).isDirectory(),
        );
      }),
  "test_worktree.WorktreeContracts.test_sweep_does_not_remove_an_inherited_temporary_ref":
    () =>
      worktree((f) => {
        const ref = "refs/worktree/quill-pull/unrelated";
        f.git(["update-ref", ref, "HEAD"]);
        f.env.WT_PULL_REF = ref;
        f.runSweep();
        assert.equal(f.git(["rev-parse", ref]), f.git(["rev-parse", "HEAD"]));
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_reports_ahead_and_retires_merged_branch":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        f.git(["push", "origin", "main"]);
        writeFileSync(join(f.repo, "other"), "local\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Local"]);
        const before = f.git(["rev-parse", "main"]);
        const result = f.runSweep(["--pull"]);
        assert.equal(result.stdout, "main is ahead of origin/main.\nswept feature\n");
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), before);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_up_to_date_and_missing_cached_tracking_ref":
    () =>
      worktree((f) => {
        f.remote();
        f.git(["tag", "main"]);
        f.git(["update-ref", "-d", "refs/remotes/origin/main"]);
        const result = f.runSweep(["--pull"]);
        assert.equal(
          result.stdout,
          "main is up to date with origin/main.\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_fetch_failure_preserves_merged_branch":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(), tip = f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        f.git(["push", "origin", "main"]);
        f.git(["config", "branch.main.merge", "refs/heads/missing"]);
        const result = f.runSweep(["--pull"], 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Sweep blocked: Git could not fetch the upstream of main. Check the remote.\n");
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_noncommit_upstream_preserves_merged_branch":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(), tip = f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        f.git(["push", "origin", "main"]);
        f.git(["tag", "tree", "HEAD^{tree}"]);
        f.git(["push", "origin", "refs/tags/tree"]);
        f.git(["config", "branch.main.merge", "refs/tags/tree"]);
        const result = f.runSweep(["--pull"], 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Sweep blocked: the upstream of main is not a commit. Check the upstream.\n");
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_fast_forward_failure_preserves_merged_branch":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(), tip = f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        const merged = f.git(["rev-parse", "main"]);
        writeFileSync(join(f.repo, "remote-file"), "remote\n");
        f.git(["add", "remote-file"]);
        f.git(["commit", "-qm", "Remote"]);
        f.git(["push", "origin", "main"]);
        f.git(["reset", "--hard", merged]);
        writeFileSync(join(f.repo, "local-file"), "local\n");
        f.git(["add", "local-file"]);
        f.git(["commit", "-qm", "Local"]);
        const before = f.git(["rev-parse", "main"]);
        const result = f.runSweep(["--pull"], 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Sweep blocked: main could not fast-forward from its upstream. Check the main worktree.\n");
        assert.equal(f.git(["rev-parse", "main"]), before);
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_refuses_dirty_worktree_without_autostashing":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        f.git(["config", "merge.autostash", "true"]);
        writeFileSync(join(f.repo, "file"), "uncommitted\n");
        const before = f.git(["rev-parse", "main"]);
        const result = f.runSweep(["--pull"], 1);
        assert(result.stderr.includes("Sweep blocked:"));
        assert.equal(f.git(["rev-parse", "main"]), before);
        assert.equal(read(join(f.repo, "file")), "uncommitted\n");
        assert.equal(f.git(["stash", "list"]), "");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_accepts_an_upstream_outside_heads":
    () =>
      worktree((f) => {
        f.remote();
        f.git(["tag", "-a", "upstream", "-m", "Upstream"]);
        f.git(["push", "origin", "refs/tags/upstream"]);
        f.git(["config", "branch.main.merge", "refs/tags/upstream"]);
        const result = f.runSweep(["--pull"]);
        assert.equal(
          result.stdout,
          "main is up to date with origin/refs/tags/upstream.\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_refuses_divergence_even_when_rebase_is_configured":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        writeFileSync(join(f.repo, "other"), "local\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Local"]);
        f.git(["config", "pull.rebase", "true"]);
        const before = f.git(["rev-parse", "main"]),
          result = f.runSweep(["--pull"], 1);
        assert(result.stderr.includes("Sweep blocked:"));
        assert.equal(result.stdout, "");
        assert.equal(f.git(["rev-parse", "main"]), before);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_refuses_fetch_mapping_that_would_overwrite_checked_out_main":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        writeFileSync(join(f.repo, "other"), "local\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Local"]);
        const before = f.git(["rev-parse", "main"]);
        f.git([
          "config",
          "--add",
          "remote.origin.fetch",
          "+refs/heads/main:refs/heads/main",
        ]);
        const result = f.runSweep(["--pull"], 1);
        assert(result.stderr.includes("Sweep blocked:"));
        assert.equal(f.git(["rev-parse", "main"]), before);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_refuses_detached_and_no_upstream_without_sweeping":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        for (const detached of [false, true]) {
          if (detached) f.git(["checkout", "--detach", "-q"]);
          const result = f.runSweep(["--pull"], 1);
          assert(result.stderr.includes("Sweep blocked:"));
          assert.equal(result.stdout, "");
          assert(statSync(target).isDirectory());
        }
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_reports_malformed_upstream_without_git_usage":
    () =>
      worktree((f) => {
        f.remote();
        f.git(["config", "branch.main.merge", "--branch"]);
        const result = f.runSweep(["--pull"], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Sweep blocked: main has no single configured upstream. Configure an upstream before pulling.\n",
        );
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_and_dry_run_refuses_before_any_effects":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        const before = f.git(["rev-parse", "main"]),
          tracking = f.git(["rev-parse", "origin/main"]);
        const result = f.runSweep(["--pull", "--dry-run"], 1);
        assert(result.stderr.includes("Sweep blocked:"));
        assert.equal(result.stdout, "");
        assert.equal(f.git(["rev-parse", "main"]), before);
        assert.equal(f.git(["rev-parse", "origin/main"]), tracking);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_reports_once_when_no_remote_can_be_selected_for_fetch":
    () =>
      worktree((f) => {
        f.git(["remote", "add", "backup", join(f.root, "missing-backup.git")]);
        f.git(["remote", "add", "mirror", join(f.root, "missing-mirror.git")]);
        for (const branch of ["a", "b"]) {
          const target = f.create(branch);
          f.git(
            ["commit", "--allow-empty", "-qm", `Work on ${branch}`],
            target,
          );
          f.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
        }
        const result = f.runSweep(["--dry-run"]);
        assert.equal(
          result.stdout,
          "Note: several remotes and no origin; merge ancestry is checked against local refs only.\nwould sweep a\nwould sweep b\n",
        );
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_on_gh_failure_without_retiring_later_candidates":
    () =>
      worktree((f) => {
        f.remote();
        const unproven = f.createLandWorktree("a");
        f.commitWorktreeChange(unproven);
        const later = f.create("z");
        f.git(["commit", "--allow-empty", "-qm", "Later work"], later);
        f.git(["merge", "--no-ff", "-m", "Merged later", "z"]);
        f.fakeMergedPrs();
        shellScript(join(f.bin, "gh"), "exit 1\n");
        const result = f.runSweep([], 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Sweep failed: gh pr list exited 1.\n");
        assert(statSync(unproven).isDirectory());
        assert(statSync(later).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_deletes_an_older_remote_tip_proven_by_ancestry":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature"], target);
        f.git(["commit", "--allow-empty", "-qm", "Further local work"], target);
        f.git(["merge", "--no-ff", "-m", "Merged both commits", "feature"]);
        shellScript(
          join(f.bin, "gh"),
          `touch ${shellQuote(join(f.root, "gh-called"))}\nexit 1\n`,
        );
        const result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "Deleted remote branch: origin/feature\nswept feature\n",
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["branch", "--list", "feature"], remote), "");
        assert(!existsSync(join(f.root, "gh-called")));
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_processing_after_retiring_the_invocation_worktree":
    () =>
      worktree((f) => {
        const first = f.createLandWorktree("a"),
          second = f.create("b");
        for (const [branch, target] of [
          ["a", first],
          ["b", second],
        ]) {
          f.git(
            ["commit", "--allow-empty", "-qm", `Work on ${branch}`],
            target,
          );
          f.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
        }
        const result = f.runSweep([], 0, first);
        assert.equal(result.stdout, "swept a\nswept b\n");
        assert.equal(result.stderr, "");
        f.assertBranchRemoved(first, "a");
        f.assertBranchRemoved(second, "b");
      }),
  "test_worktree.WorktreeContracts.test_sweep_does_not_use_origin_as_proof_for_a_base_tracking_another_remote":
    () =>
      worktree((f) => {
        f.remote();
        const backup = join(f.root, "backup.git");
        f.git(["init", "-q", "--bare", backup]);
        f.git(["remote", "add", "backup", backup]);
        f.git(["push", "-u", "backup", "main"]);
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"], target);
        f.fakeMergedPrs();
        const result = f.runSweep();
        assert.equal(
          result.stdout,
          "kept feature: not merged into main\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_a_branch_when_remote_deletion_has_multiple_push_destinations":
    () =>
      worktree((f) => {
        const remote = f.remote();
        f.git(["config", "--add", "remote.origin.pushurl", remote]);
        f.git([
          "config",
          "--add",
          "remote.origin.pushurl",
          join(f.root, "other.git"),
        ]);
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        const result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "kept feature: no unambiguous remote for branch deletion\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_scripted_names_create_without_a_provider_a_preview_or_a_tty":
    () =>
      worktree((f) => {
        shellScript(
          join(f.bin, "codex"),
          `touch ${shellQuote(join(f.root, "ai-called"))}\nexit 1\n`,
        );
        shellScript(
          join(f.package, ".deps/fzf/fzf"),
          `touch ${shellQuote(join(f.root, "fzf-called"))}\nexit 1\n`,
        );
        for (const [args, branch] of [
          [
            ["--kind", "feature", "--topic", "parser-retries"],
            "feature/parser-retries",
          ],
          [
            ["--prefix", "mst-ctrl", "--topic", "battle-choice"],
            "mst-ctrl/battle-choice",
          ],
          [
            ["--prefix", "release/0.8.0", "--topic", "notes"],
            "release/0.8.0/notes",
          ],
          [["--kind", "release", "--topic", "notes-2"], "release/notes-2"],
          [["--branch", "fix/retries"], "fix/retries"],
        ] as [string[], string][]) {
          const output = f.run(["create", ...args, "--from", "HEAD"]);
          assert(output.split("\n").includes(`Branch: ${branch}`));
          assert.equal(
            f.git(
              ["branch", "--show-current"],
              join(f.repo, ".worktrees", branch),
            ),
            branch,
          );
        }
        assert(!existsSync(join(f.root, "ai-called")));
        assert(!existsSync(join(f.root, "fzf-called")));
      }),
  "test_worktree.WorktreeContracts.test_sweep_retires_merged_worktree_and_branch_only_then_has_nothing_to_sweep":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["branch", "branch.only", "feature"]);
        f.git(["config", "branch.branch.only.quill-base", "main"]);
        f.git([
          "config",
          "branch.branch.only.quill-start",
          f.git(["rev-parse", "main"]),
        ]);
        f.git(["branch", "unrecorded", "feature"]);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        shellScript(
          join(f.bin, "codex"),
          `touch ${shellQuote(join(f.root, "ai-called"))}\nexit 1\n`,
        );
        shellScript(
          join(f.package, ".deps/fzf/fzf"),
          `touch ${shellQuote(join(f.root, "fzf-called"))}\nexit 1\n`,
        );
        const result = f.runSweep();
        assert.equal(result.stdout, "swept branch.only\nswept feature\n");
        assert.equal(result.stderr, "");
        f.assertBranchRemoved(target);
        assert.equal(
          f.git(["branch", "--list", "branch.only", "unrecorded"]),
          "unrecorded",
        );
        assert.equal(f.runSweep().stdout, "Nothing to sweep.\n");
        assert(!existsSync(join(f.root, "ai-called")));
        assert(!existsSync(join(f.root, "fzf-called")));
      }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_fresh_legacy_and_missing_base_branches":
    () =>
      worktree((f) => {
        f.remote();
        const fresh = f.createLandWorktree("fresh"),
          legacy = f.create("legacy"),
          tip = f.commitWorktreeChange(legacy);
        f.git(["merge", "--no-ff", "-m", "Merged legacy locally", "legacy"]);
        f.git(["config", "--unset", "branch.legacy.quill-base"]);
        f.git(["config", "--unset", "branch.legacy.quill-start"]);
        f.git(["config", "branch.legacy.drive-base", "main"]);
        const missing = f.create("missing");
        f.git(["commit", "--allow-empty", "-qm", "Missing base work"], missing);
        f.git(["config", "branch.missing.quill-base", "gone"]);
        f.fakeMergedPrs([f.git(["rev-parse", "main^"])], "main", "legacy");
        let result = f.runSweep();
        assert.equal(
          result.stdout,
          "kept fresh: no commits yet\nkept legacy: no start recorded; merge unconfirmed\nkept missing: base gone not found\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert(
          [fresh, legacy, missing].every((path) =>
            statSync(path).isDirectory(),
          ),
        );
        assert.equal(f.git(["rev-parse", "refs/heads/legacy"]), tip);
        assert(existsSync(join(f.root, "gh-called")));
        f.fakeMergedPrs([tip], "main", "legacy");
        result = f.runSweep();
        assert(result.stdout.includes("swept legacy\n"));
        f.assertBranchRemoved(legacy, "legacy");
      }),
  "test_worktree.WorktreeContracts.test_sweep_without_a_github_remote_notes_once_and_uses_ancestry":
    () =>
      worktree((f) => {
        f.remote();
        let target = "";
        for (const branch of ["a", "b", "legacy", "merged"]) {
          target = f.create(branch);
          f.git(
            ["commit", "--allow-empty", "-qm", `Work on ${branch}`],
            target,
          );
        }
        f.git(["config", "--unset", "branch.legacy.quill-start"]);
        f.git(["merge", "--ff-only", "merged"]);
        shellScript(
          join(f.bin, "gh"),
          `touch ${shellQuote(join(f.root, "gh-called"))}\nexit 1\n`,
        );
        const result = f.runSweep();
        assert.equal(
          result.stdout,
          "Note: no GitHub remote; squash merges are not detected.\nkept a: not merged into main\nkept b: not merged into main\nkept legacy: no start recorded; merge unconfirmed\nswept merged\n",
        );
        assert.equal(result.stderr, "");
        assert(!existsSync(join(f.root, "gh-called")));
        for (const branch of ["a", "b", "legacy"])
          assert(statSync(join(f.repo, ".worktrees", branch)).isDirectory());
        f.assertBranchRemoved(target, "merged");
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_without_a_worktree_requires_a_recorded_base":
    () =>
      worktree((f) => {
        f.git(["branch", "feature"]);
        const tip = f.git(["rev-parse", "feature"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: no base recorded for feature.\n",
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_with_no_commits_after_git_removes_its_worktree":
    () =>
      worktree((f) => {
        const target = f.create();
        f.git(["worktree", "remove", target]);
        writeFileSync(join(f.repo, ".git/info/exclude"), "*.cache\n");
        const ignored = join(f.repo, "private.cache");
        writeFileSync(ignored, "");
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--discard-ignored"]),
          "Deleted branch: feature (no commits)\n",
        );
        f.assertBranchRemoved(target);
        assert(existsSync(ignored));
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_without_a_worktree_rejects_a_name_with_only_a_tag":
    () =>
      worktree((f) => {
        f.git(["tag", "feature"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Specify the exact path of one registered linked worktree.\n",
        );
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_keeps_ambiguous_worktree_matches":
    () =>
      worktree((f) => {
        const first = f.create("issue/shared"),
          second = f.create("feature/shared");
        f.git(["branch", "shared"]);
        const tip = f.git(["rev-parse", "shared"]);
        assert.equal(
          f.run(["remove", "shared", "--delete-branch"], { ok: false }),
          "Specify the exact path of one registered linked worktree.\n",
        );
        assert(existsSync(first));
        assert(existsSync(second));
        assert.equal(f.git(["rev-parse", "shared"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_of_an_unregistered_branch_keeps_exact_error_and_status":
    () =>
      worktree((f) => {
        const target = f.create();
        f.git(["worktree", "remove", target]);
        const tip = f.git(["rev-parse", "feature"]);
        const result = f.process(["remove", "feature"]);
        assert.deepEqual(
          [result.status, result.stdout, result.stderr],
          [
            1,
            "",
            "Specify the exact path of one registered linked worktree.\n",
          ],
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_still_blocks_a_registered_worktree_with_a_missing_directory":
    () =>
      worktree((f) => {
        const target = f.create(),
          tip = f.git(["rev-parse", "feature"]);
        rmSync(target, { recursive: true });
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal requires an available worktree attached to a local branch. Detached worktrees are not removed.\n",
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_ignores_inherited_sweep_git_dir":
    () =>
      worktree((f) => {
        const target = f.create();
        f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        const sweep = join(f.root, "empty-sweep.git");
        f.git(["init", "--quiet", "--bare", sweep], f.root);
        f.env.WT_SWEEP_GIT_DIR = sweep;
        const result = f.process(["remove", "feature", "--delete-branch"]);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(
          result.stdout,
          `Removed worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_requires_a_recorded_base":
    () =>
      worktree((f) => {
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["config", "--unset", "branch.feature.quill-base"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: no base recorded for feature.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_requires_delete_branch":
    () =>
      worktree((f) => {
        const target = f.create();
        assert.equal(
          f.run(["remove", "feature", "--delete-remote"], { ok: false }),
          "Removal blocked: --delete-remote requires --delete-branch. Pass both flags.\n",
        );
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_removes_the_proven_branch":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create();
        f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--delete-remote"]),
          `Removed worktree: ${target}\nDeleted branch: feature\nDeleted remote branch: origin/feature\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
        assert.equal(f.git(["for-each-ref", "refs/heads/feature"], remote), "");
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_can_retry_after_the_server_rejects_deletion":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["config", "receive.denyDeletes", "true"], remote);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--delete-remote"], {
            ok: false,
          }),
          "Removal blocked: Git could not delete origin/feature. Check the remote branch.\n",
        );
        assert.equal(f.git(["rev-parse", "refs/heads/feature"]), tip);
        assert.equal(f.git(["rev-parse", "refs/heads/feature"], remote), tip);
        assert(f.git(["worktree", "list", "--porcelain"]).includes(target));
        f.git(["config", "receive.denyDeletes", "false"], remote);
        f.run(["remove", "feature", "--delete-branch", "--delete-remote"]);
        f.assertBranchRemoved(target);
        assert.equal(f.git(["for-each-ref", "refs/heads/feature"], remote), "");
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_does_nothing_when_the_remote_branch_is_already_gone":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create();
        f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        assert.equal(
          f.run(["remove", "--delete-branch", "--delete-remote"], {
            cwd: target,
          }),
          `Removed worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_remove_from_inside_cleans_temp_with_shell_rm":
    () =>
      worktree((f) => {
        const temp = join(f.root, "temporary files");
        mkdirSync(temp);
        shellScript(join(f.bin, "rm"), 'pwd -P >/dev/null || exit 1\nexec /bin/rm "$@"\n');
        for (const relativeTemp of [false, true]) {
          const target = f.create();
          const result = f.process(["remove"], {
            cwd: target,
            env: { ...f.env, TMPDIR: relativeTemp ? relative(target, temp) : temp },
          });
          assert.equal(result.status, 0, result.stderr);
          assert.equal(
            result.stdout,
            `Removed worktree: ${target}\nPreserved local branch: feature\nMain worktree: ${f.repo}\n`,
          );
          assert.equal(result.stderr, "");
          assert(!existsSync(target));
          assert.deepEqual(readdirSync(temp), []);
          f.git(["branch", "-d", "feature"]);
        }
      }),
  "test_worktree.WorktreeContracts.test_removal_error_cleans_relative_temp":
    () =>
      worktree((f) => {
        const target = f.create();
        const temp = join(f.root, "temporary files");
        mkdirSync(temp);
        writeFileSync(join(target, "file"), "pending\n");
        const result = f.process(["remove"], {
          cwd: target,
          env: { ...f.env, TMPDIR: relative(target, temp) },
        });
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "Removal blocked: staged, unstaged, or untracked changes exist. Commit or preserve them first.\n");
        assert.equal(read(join(target, "file")), "pending\n");
        assert.deepEqual(readdirSync(temp), []);
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_uses_the_same_push_destination_from_a_linked_worktree":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create();
        f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["remote", "set-url", "--push", "origin", "../remote.git"]);
        assert(
          f
            .run(["remove", "--delete-branch", "--delete-remote"], {
              cwd: target,
            })
            .includes("Deleted remote branch: origin/feature\n"),
        );
        f.assertBranchRemoved(target);
        assert.equal(f.git(["for-each-ref", "refs/heads/feature"], remote), "");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_prints_summary_and_preserves_the_branch":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "*.cache\n");
        writeFileSync(join(target, "-first\nline.cache"), "");
        mkdirSync(join(target, "second file"));
        writeFileSync(join(target, "second file/one.cache"), "");
        writeFileSync(join(target, "second file/two.cache"), "");
        assert.equal(
          f.run(["remove", "feature", "--discard-ignored"]),
          `Discarding ignored: 3 files in -first\\nline.cache, second file/\nRemoved worktree: ${target}\nPreserved local branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert(!existsSync(target));
        assert(f.git(["rev-parse", "feature"]));
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_deletes_nested_repositories":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = join(target, "deps/repo");
        mkdirSync(nested, { recursive: true });
        f.git(["init", "-q"], nested);
        f.git(
          ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "Unpushed"],
          nested,
        );
        f.git(["update-ref", "refs/remotes/origin/main", "HEAD"], nested);
        f.git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "After fake remote tip"], nested);
        assert.equal(f.git(["remote"], nested), "");
        assert(
          f.run(["remove", "feature"], { ok: false }).includes("ignored"),
        );
        assert(existsSync(join(nested, ".git")));
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--discard-ignored"]),
          `Discarding ignored: 1 files in deps/\nRemoved worktree: ${target}\nDeleted branch: feature (no commits)\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_keeps_an_unpushed_nested_clone":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n*.cache\n");
        const ignored = join(target, "first.cache");
        writeFileSync(ignored, "preserve");
        // The outer scratch repository hides the deeper clone from ls-files.
        const scratch = join(target, "deps/scratch");
        f.git(["init", "-q", scratch]);
        const nested = f.nestedClone(target, "deps/scratch/deep/clone with spaces");
        f.git(["checkout", "-q", "--detach"], nested);
        const tip = f.commitWorktreeChange(nested);
        const result = f.process(["remove", "feature", "--discard-ignored"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          `Removal blocked: a nested repository has unpushed or uncommitted work: ${nested}. Push or preserve the work first.\n`,
        );
        assert.equal(f.git(["rev-parse", "HEAD"], nested), tip);
        assert.equal(read(ignored), "preserve");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_keeps_a_dirty_nested_clone":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n*.cache\n");
        const nested = f.nestedClone(target);
        const untracked = join(nested, "untracked");
        const ignored = join(target, "first.cache");
        writeFileSync(ignored, "preserve");
        writeFileSync(untracked, "new work");
        for (const state of ["untracked", "staged", "unstaged"]) {
          if (state === "staged") f.git(["add", "untracked"], nested);
          if (state === "unstaged") {
            f.git(["reset", "--hard", "HEAD"], nested);
            writeFileSync(join(nested, "file"), "edited work");
          }
          const result = f.process(["remove", "feature", "--discard-ignored"]);
          assert.equal(result.status, 1, state);
          assert.equal(result.stdout, "");
          assert.equal(
            result.stderr,
            `Removal blocked: a nested repository has unpushed or uncommitted work: ${nested}. Push or preserve the work first.\n`,
          );
          assert(existsSync(join(nested, ".git")));
          assert.equal(read(ignored), "preserve");
        }
        assert.equal(read(join(nested, "file")), "edited work");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_deletes_a_fully_pushed_nested_clone":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = f.nestedClone(target);
        f.commitWorktreeChange(nested);
        f.git(["reset", "--hard", "origin/HEAD"], nested);
        writeFileSync(join(nested, ".git/info/exclude"), "local.cache\n");
        writeFileSync(join(nested, "local.cache"), "ignored inside clone");
        assert.equal(
          f.run(["remove", "feature", "--discard-ignored"]),
          `Discarding ignored: 1 files in deps/\nRemoved worktree: ${target}\nPreserved local branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert(!existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_does_not_run_nested_git_filters":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = f.nestedClone(target);
        const invocation = join(f.root, "filter-invoked");
        const filter = join(f.bin, "record-filter");
        shellScript(filter, `printf 'called\\n' >> ${shellQuote(invocation)}\ncat\n`);
        const config = join(f.root, "filters.conf");
        f.git(["config", "--file", config, "filter.fixture.clean", shellQuote(filter)], nested);
        f.git(["config", "filter.fixture.required", "true"], nested);
        f.git(["config", "include.path", config], nested);
        writeFileSync(join(nested, ".git/info/attributes"), "file filter=fixture\n");
        utimesSync(join(nested, "file"), 100, 100);

        const result = f.process(["remove", "feature", "--discard-ignored"]);
        assert(!existsSync(invocation), "Git ran a filter from the nested repository");
        assert.equal(result.status, 0, result.stderr);
        assert(!existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_checks_nested_submodules_without_running_filters":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = f.nestedClone(target);
        f.git(["-c", "protocol.file.allow=always", "submodule", "add", "-q", f.repo, "module"], nested);
        f.git(["commit", "-qm", "Track submodule"], nested);
        f.git(["update-ref", "refs/remotes/origin/main", "HEAD"], nested);
        const submodule = join(nested, "module");
        f.git(["remote", "remove", "origin"], submodule);

        const invocation = join(f.root, "filter-invoked");
        const filter = join(f.bin, "record-filter");
        shellScript(filter, `printf 'called\\n' >> ${shellQuote(invocation)}\ncat\n`);
        f.git(["config", "filter.fixture.clean", shellQuote(filter)], submodule);
        const gitDir = f.git(["rev-parse", "--absolute-git-dir"], submodule);
        writeFileSync(join(gitDir, "info/attributes"), "file filter=fixture\n");
        writeFileSync(join(submodule, "file"), "modified\n");

        const result = f.process(["remove", "feature", "--discard-ignored"]);
        assert(!existsSync(invocation), "Git ran a filter from the nested submodule");
        assert.equal(result.status, 1, result.stderr);
        assert.equal(
          result.stderr,
          `Removal blocked: a nested repository has unpushed or uncommitted work: ${nested}. Push or preserve the work first.\n`,
        );
        assert.equal(read(join(submodule, "file")), "modified\n");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_checks_other_branches_and_older_stashes":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = f.nestedClone(target);
        f.git(["checkout", "-qb", "local-only"], nested);
        f.commitWorktreeChange(nested);
        f.git(["checkout", "-q", "-"], nested);
        const args = ["remove", "feature", "--discard-ignored"];
        const blocked = {
          status: 1,
          stdout: "",
          stderr: `Removal blocked: a nested repository has unpushed or uncommitted work: ${nested}. Push or preserve the work first.\n`,
        };
        assert.deepEqual(f.process(args), blocked);
        f.git(["branch", "-D", "local-only"], nested);
        writeFileSync(join(nested, "file"), "older stash");
        f.git(["stash", "push", "-qm", "Older stash"], nested);
        writeFileSync(join(nested, "file"), "newer stash");
        f.git(["stash", "push", "-qm", "Newer stash"], nested);
        // Only the older stash has no remote-tracking ref.
        f.git(["update-ref", "refs/remotes/origin/newer-stash", "refs/stash"], nested);
        assert.deepEqual(f.process(args), blocked);
        assert.equal(f.git(["show", "stash@{1}:file"], nested), "older stash");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_keeps_the_clone_when_landing_or_sweeping":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        const tip = f.commitWorktreeChange(target);
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        const nested = f.nestedClone(target);
        const nestedTip = f.commitWorktreeChange(nested);
        const reason = `a nested repository has unpushed or uncommitted work: ${nested}`;

        const land = f.process(["land", "feature", "--discard-ignored"]);
        assert.equal(land.status, 1);
        assert.equal(land.stderr, `Removal blocked: ${reason}. Push or preserve the work first.\n`);
        assert.equal(f.git(["rev-parse", "main^2"]), tip);

        const sweep = f.runSweep(["--discard-ignored"]);
        assert.equal(sweep.stdout, `kept feature: ${reason}\nNothing to sweep.\n`);
        assert.equal(sweep.stderr, "");
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert.equal(f.git(["rev-parse", "HEAD"], nested), nestedTip);
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_keeps_a_registered_worktree_inside_the_target":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n*.cache\n");
        writeFileSync(join(target, "first.cache"), "");
        const inner = join(target, "deps/inner");
        f.git(["worktree", "add", "-qb", "inner", inner], target);
        writeFileSync(join(inner, "uncommitted"), "work");
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--discard-ignored"], { ok: false }),
          `Removal blocked: a linked worktree is inside this worktree: ${inner}. Remove or move it first.\n`,
        );
        assert(existsSync(join(target, "first.cache")));
        assert.equal(read(join(inner, "uncommitted")), "work");
        assert(f.git(["rev-parse", "feature"]));
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_batches_git_clean":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        mkdirSync(join(target, "deps"));
        for (let i = 0; i < 200; i++)
          writeFileSync(join(target, "deps", `file-${i}.cache`), "");
        wrapGit(f, `case " $* " in *" clean "*) echo clean >> "$WT_TEST_ROOT/clean-calls";; esac`);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--discard-ignored"]),
          `Discarding ignored: 200 files in deps/\nRemoved worktree: ${target}\nDeleted branch: feature (no commits)\nMain worktree: ${f.repo}\n`,
        );
        assert(splitLines(read(join(f.root, "clean-calls"))).length < 200);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_stops_after_a_failed_batch":
    () =>
      worktree((f) => {
        const target = f.create();
        writeFileSync(join(f.repo, ".git/info/exclude"), "deps/\n");
        mkdirSync(join(target, "deps"));
        for (let i = 0; i < 6000; i++)
          writeFileSync(join(target, "deps", `${i}-${"x".repeat(200)}`), "");
        wrapGit(f, `case " $* " in *" clean "*) echo clean >> "$WT_TEST_ROOT/clean-calls"; exit 1;; esac`);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--discard-ignored"], { ok: false }),
          "Discarding ignored: 6000 files in deps/\nRemoval blocked: ignored files could not be discarded. Preserve or remove them explicitly.\n",
        );
        assert.equal(splitLines(read(join(f.root, "clean-calls"))).length, 1);
        assert(existsSync(target));
        assert(f.git(["rev-parse", "feature"]));
      }),
  "test_worktree.WorktreeContracts.test_remote_removal_requires_upstream_and_pushed_commits":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create();
        assert(
          f.run(["remove", "feature"], { ok: false }).includes("upstream"),
        );
        f.git(["push", "-qu", "origin", "feature"], target);
        writeFileSync(join(target, "file"), "unpushed");
        f.git(["commit", "-qam", "Unpushed"], target);
        assert(
          f
            .run(["remove", "feature"], { ok: false })
            .includes("unpushed commits"),
        );
        f.git(["push", "-q"], target);
        f.run(["remove", "feature"]);
        assert(!existsSync(target));
        assert(f.git(["rev-parse", "feature"]));
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_accepts_local_squash_landed_tree_and_preserves_branch":
    () =>
      worktree((f) => {
        f.remote();
        f.run([
          "create",
          "--branch",
          "feature",
          "--from",
          "main",
          "--no-preview",
        ]);
        const target = join(f.repo, ".worktrees/feature"),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squash branch"]);
        assert.notEqual(tip, f.git(["rev-parse", "main"]));
        assert.equal(
          f.git(["rev-parse", "feature^{tree}"]),
          f.git(["rev-parse", "main^{tree}"]),
        );
        assert.equal(
          f.run(["remove", "feature"]),
          `Removed worktree: ${target}\nPreserved local branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert(!existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_does_not_use_replacement_objects_to_prove_trees":
    () =>
      worktree((f) => {
        f.remote();
        f.run([
          "create",
          "--branch",
          "feature",
          "--from",
          "main",
          "--no-preview",
        ]);
        const target = join(f.repo, ".worktrees/feature");
        f.commitWorktreeChange(target);
        f.git(["replace", "main", "feature"]);
        const result = f.process(["remove", "feature"]);
        assert.equal(result.status, 1);
        assert.equal(
          result.stderr,
          "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n",
        );
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_missing_remote_branch_or_fetch_failure_blocks_removal":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create();
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["push", "-q", "origin", "--delete", "feature"]);
        f.run(["remove", "feature"], { ok: false });
        assert(existsSync(target));
        f.git(["remote", "set-url", "origin", join(f.root, "unavailable")]);
        f.run(["remove", "feature"], { ok: false });
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_list_works_without_provider_or_tui":
    () =>
      worktree((f) => {
        f.create();
        unlinkSync(join(f.bin, "codex"));
        unlinkSync(join(f.package, ".deps/fzf/fzf"));
        f.env.PATH = "/bin:/usr/bin";
        const output = f.run(["list"]);
        assert(output.includes("[main]"));
        assert(output.includes("[linked] feature"));
        assert(output.includes("no remote"));
      }),
  "test_worktree.WorktreeContracts.test_protected_worktree_commands_reject_config_before_sourcing_it":
    () =>
      worktree((f) => {
        const config = join(f.root, "external.config"),
          marker = join(f.root, "external-config-ran");
        writeFileSync(config, `touch '${marker.replaceAll("'", "'\\''")}'\n`);
        for (const args of [
          [
            "create",
            "--config",
            config,
            "--branch",
            "feature/reject-create-leading",
            "--from",
            "HEAD",
            "--no-preview",
          ],
          [
            "create",
            "--branch",
            "feature/reject-create-trailing",
            "--from",
            "HEAD",
            "--no-preview",
            "--config",
            config,
          ],
          ["create", "--help", "--config", config],
          ["remove", "--config", config, "feature"],
          ["remove", "feature", "--config", config],
          ["remove", "--version", "--config", config],
          ["land", "--config", config, "feature"],
          ["land", "feature", "--config", config],
          ["sweep", "--config", config, "--dry-run"],
          ["sweep", "--dry-run", "--config", config],
        ]) {
          rmSync(marker, { force: true });
          const result = f.process(args);
          assert(!existsSync(marker));
          assert.equal(result.status, 1, result.stdout + result.stderr);
          assert.equal(result.stdout, "");
          assert(result.stderr.includes("--config"));
          assert(
            result.stderr.includes("available only with quill worktree list"),
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_worktree_help_and_version_do_not_source_personal_config":
    () =>
      worktree((f) => {
        const marker = join(f.root, "personal-config-ran"),
          config = join(f.env.XDG_CONFIG_HOME!, "quillmit/quill.config");
        mkdirSync(join(f.env.XDG_CONFIG_HOME!, "quillmit"), {
          recursive: true,
        });
        writeFileSync(config, `touch '${marker.replaceAll("'", "'\\''")}'\n`);
        for (const [args, expected] of [
          [["create", "--help"], "Usage:"],
          [["remove", "--version"], "quill "],
        ] as const) {
          rmSync(marker, { force: true });
          const result = f.process([...args]);
          assert.equal(result.status, 0, result.stdout + result.stderr);
          assert(result.stdout.startsWith(expected), result.stdout);
          assert.equal(result.stderr, "");
          assert(!existsSync(marker));
        }
      }),
  "test_worktree.WorktreeContracts.test_worktree_help_treats_verify_value_as_data":
    () =>
      worktree((f) => {
        const result = f.process(["land", "--verify", "--config", "--help"]);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert(result.stdout.startsWith("Usage:"), result.stdout);
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_worktree_help_exits_cleanly":
    () =>
      worktree((f) => {
        const result = f.process(["--help"]);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_list_rejects_unknown_provider_and_invalid_model":
    () =>
      worktree((f) => {
        for (const [args, error] of [
          [["--provider", "bogus"], "Unknown provider: bogus"],
          [
            ["--model", "bogus model"],
            "Settings commands cannot be combined with execution commands or a repository.",
          ],
        ] as const)
          assert.equal(f.run(["list", ...args], { ok: false }).trim(), error);
      }),
  "test_worktree.WorktreeContracts.test_list_and_remove_validate_provider_settings_without_using_the_cli":
    () =>
      worktree((f) => {
        const target = f.create(),
          config = join(f.root, "invalid.config");
        writeFileSync(
          config,
          "DEFAULT_PROVIDER=codex\nCODEX_MAX_PROMPT_BYTES=invalid\n",
        );
        let output = f.run(["list", "--config", config], { ok: false });
        assert(output.includes("Invalid CODEX_MAX_PROMPT_BYTES: invalid"));
        assert(!existsSync(join(f.root, "prompt")));
        assert(statSync(target).isDirectory());
        const personal = join(f.env.XDG_CONFIG_HOME!, "quillmit/quill.config");
        mkdirSync(join(f.env.XDG_CONFIG_HOME!, "quillmit"), {
          recursive: true,
        });
        writeFileSync(personal, read(config));
        for (const args of [["list"], ["remove", "feature"]]) {
          output = f.run(args, { ok: false });
          assert(output.includes("Invalid CODEX_MAX_PROMPT_BYTES: invalid"));
          assert(!existsSync(join(f.root, "prompt")));
          assert(statSync(target).isDirectory());
        }
      }),
  "test_worktree.WorktreeContracts.test_list_and_remove_reject_topic": () =>
    worktree((f) => {
      const target = f.create();
      for (const args of [["list"], ["remove", "feature"]]) {
        const output = f.run([...args, "--topic", "retry"], { ok: false });
        assert.equal(
          output.trim(),
          "Worktree command blocked: --kind, --prefix and --topic apply only to create. Use quill worktree create.",
        );
        assert(statSync(target).isDirectory());
      }
    }),
  "test_worktree.WorktreeContracts.test_diverged_history_blocks_removal": () =>
    worktree((f) => {
      const remote = f.remote(),
        target = f.create();
      f.git(["push", "-qu", "origin", "feature"], target);
      const other = join(f.root, "other");
      f.git(["clone", "-q", remote, other]);
      f.git(["switch", "-q", "feature"], other);
      f.git(["config", "user.name", "Remote Test"], other);
      f.git(["config", "user.email", "test@example.com"], other);
      writeFileSync(join(other, "remote-file"), "remote");
      f.git(["add", "remote-file"], other);
      f.git(["commit", "-qm", "Remote commit"], other);
      f.git(["push", "-q"], other);
      writeFileSync(join(target, "file"), "local");
      f.git(["commit", "-qam", "Local commit"], target);
      assert(
        f
          .run(["remove", "feature"], { ok: false })
          .includes("unpushed commits"),
      );
      assert(existsSync(target));
    }),
  "test_worktree.WorktreeContracts.test_git_operations_block_removal_even_with_clean_files":
    () =>
      worktree((f) => {
        const target = f.create();
        for (const operation of [
          "MERGE_HEAD",
          "CHERRY_PICK_HEAD",
          "REVERT_HEAD",
          "rebase-merge",
          "rebase-apply",
        ]) {
          const marker = f.git(
            ["rev-parse", "--path-format=absolute", "--git-path", operation],
            target,
          );
          if (operation.startsWith("rebase")) mkdirSync(marker);
          else
            writeFileSync(marker, f.git(["rev-parse", "HEAD"], target) + "\n");
          f.run(["remove", "feature"], { ok: false });
          assert(existsSync(target));
          rmSync(marker, { recursive: true });
        }
      }),
  "test_worktree.WorktreeContracts.test_delete_merged_branch_after_git_removes_its_worktree":
    () =>
      worktree((f) => {
        const remote = f.remote();
        for (const [deleteRemote, branch] of [
          [false, "issue/local"],
          [true, "issue/remote"],
        ] as const) {
          const target = f.create(branch);
          writeFileSync(join(target, "file"), `Work for ${branch}\n`);
          f.git(["commit", "-qam", "Branch work"], target);
          const tip = f.git(["rev-parse", branch]);
          f.git(["push", "-qu", "origin", branch], target);
          f.git(["merge", "--ff-only", branch]);
          f.git(["worktree", "remove", target]);
          const flags = ["--delete-branch"];
          let expected = `Deleted branch: ${branch}\n`;
          if (deleteRemote) {
            flags.push("--delete-remote");
            expected += `Deleted remote branch: origin/${branch}\n`;
          }
          const result = f.process(["remove", branch, ...flags]);
          assert.deepEqual(
            [result.status, result.stdout, result.stderr],
            [0, expected, ""],
          );
          f.assertBranchRemoved(target, branch);
          assert.equal(f.git(["rev-parse", "main"]), tip);
          assert.equal(
            f.git(
              [
                "for-each-ref",
                "--format=%(objectname)",
                `refs/heads/${branch}`,
              ],
              remote,
            ),
            deleteRemote ? "" : tip,
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_without_a_github_remote_keeps_unmerged_work":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        shellScript(
          join(f.bin, "gh"),
          `touch ${shellQuote(join(f.root, "gh-called"))}\nexit 1\n`,
        );
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Note: no GitHub remote; squash merges are not detected.\nRemoval blocked: feature is not merged into main.\n",
        );
        assert(!existsSync(join(f.root, "gh-called")));
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        f.git(["merge", "--ff-only", "feature"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"]),
          `Removed worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_with_no_commits_reports_that_exception":
    () =>
      worktree((f) => {
        const target = f.create();
        f.fakeMergedPrs();
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"]),
          `Removed worktree: ${target}\nDeleted branch: feature (no commits)\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
        assert(!existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_rechecks_the_worktree_after_the_push":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        shellScript(
          join(f.repo, ".git/hooks/pre-push"),
          `printf %s 'concurrent edit' > ${shellQuote(join(target, "file"))}\n`,
        );
        const output = f.run(
          ["remove", "feature", "--delete-branch", "--delete-remote"],
          { ok: false },
        );
        assert(
          output.includes(
            "Removal blocked: staged, unstaged, or untracked changes exist.",
          ),
        );
        assert(output.includes("Deleted remote branch: origin/feature\n"));
        assert.equal(f.git(["for-each-ref", "refs/heads/feature"], remote), "");
        assert.equal(f.git(["rev-parse", "refs/heads/feature"]), tip);
        assert.equal(read(join(target, "file")), "concurrent edit");
      }),
  "test_worktree.WorktreeContracts.test_discard_ignored_still_blocks_other_work_and_git_operations":
    () =>
      worktree((f) => {
        const target = f.create(),
          ignored = join(target, "private.cache");
        writeFileSync(ignored, "keep");
        writeFileSync(join(f.repo, ".git/info/exclude"), "*.cache\n");
        for (const mode of ["unstaged", "staged", "untracked", "operation"]) {
          if (mode === "unstaged" || mode === "staged") {
            writeFileSync(join(target, "file"), "pending");
            if (mode === "staged") f.git(["add", "file"], target);
          } else if (mode === "untracked")
            writeFileSync(join(target, "untracked"), "");
          else {
            const marker = f.git(
              [
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "MERGE_HEAD",
              ],
              target,
            );
            writeFileSync(marker, f.git(["rev-parse", "HEAD"], target) + "\n");
          }
          const output = f.run(["remove", "feature", "--discard-ignored"], {
            ok: false,
          });
          assert(
            output.includes(
              mode === "operation"
                ? "Git operation is in progress"
                : "changes exist",
            ),
          );
          assert.equal(read(ignored), "keep");
          f.git(["restore", "--staged", "--worktree", "file"], target);
          rmSync(join(target, "untracked"), { force: true });
        }
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_keeps_unproven_or_configured_upstream_branches":
    () =>
      worktree((f) => {
        f.remote();
        for (const scenario of [
          "different-tree",
          "fresh",
          "missing-start",
          "missing-base",
          "self-base",
          "partial-upstream",
          "local-upstream",
          "missing-remote",
          "worktree-upstream",
        ]) {
          const branch = "feature-" + scenario;
          f.run([
            "create",
            "--branch",
            branch,
            "--from",
            "main",
            "--no-preview",
          ]);
          const target = join(f.repo, ".worktrees", branch);
          if (scenario !== "fresh") {
            writeFileSync(join(target, "file"), branch + "\n");
            f.git(["commit", "-qam", "Branch work"], target);
            if (scenario !== "different-tree") {
              f.git(["merge", "--squash", branch]);
              f.git(["commit", "-qm", "Squash branch"]);
            }
          }
          if (scenario === "missing-start")
            f.git(["config", "--unset", `branch.${branch}.quill-start`]);
          if (scenario === "missing-base")
            f.git(["config", `branch.${branch}.quill-base`, "absent"]);
          if (scenario === "self-base")
            f.git(["config", `branch.${branch}.quill-base`, branch]);
          if (scenario === "partial-upstream")
            f.git(["config", `branch.${branch}.remote`, "origin"]);
          if (scenario === "local-upstream") {
            f.git(["config", `branch.${branch}.remote`, "."]);
            f.git(["config", `branch.${branch}.merge`, "refs/heads/main"]);
          }
          if (scenario === "worktree-upstream") {
            f.git(["config", "extensions.worktreeConfig", "true"]);
            f.git(
              ["config", "--worktree", `branch.${branch}.remote`, ""],
              target,
            );
          }
          if (scenario === "missing-remote") {
            f.git(["config", `branch.${branch}.remote`, "absent"]);
            f.git(["config", `branch.${branch}.merge`, "refs/heads/branch"]);
          }
          const result = f.process(["remove", branch]);
          assert.equal(result.status, 1, scenario);
          assert.equal(
            result.stderr,
            "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n",
          );
          assert(existsSync(target), scenario);
          f.git(["worktree", "remove", target]);
          f.git(["branch", "-D", branch]);
        }
      }),
  "test_worktree.WorktreeContracts.test_delete_unmerged_branch_without_a_worktree_is_blocked":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["worktree", "remove", target]);
        f.fakeMergedPrs([f.git(["rev-parse", "main"])]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: feature is not merged into main.\n",
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_merged_into_fetched_base":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "-q", "origin", "feature:main"]);
        f.git([
          "update-ref",
          "refs/remotes/origin/main",
          f.git(["rev-parse", "main"]),
        ]);
        f.fakeMergedPrs();
        f.run(["remove", "feature", "--delete-branch"]);
        f.assertBranchRemoved(target);
        assert.notEqual(f.git(["rev-parse", "main"]), tip);
        assert.equal(f.git(["rev-parse", "main"], remote), tip);
        assert(!existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_delete_squash_merged_branch_requires_a_pr_for_its_current_tip":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squashed branch"]);
        f.fakeMergedPrs([f.git(["rev-parse", "main^"])]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: feature is not merged into main.\n",
        );
        assert(existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        f.fakeMergedPrs([tip]);
        f.run(["remove", "feature", "--delete-branch"]);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_delete_legacy_branch_requires_merged_pr_even_with_ancestry":
    () =>
      worktree((f) => {
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["config", "--remove-section", "branch.feature"]);
        f.git(["config", "branch.feature.drive-base", "main"]);
        f.fakeMergedPrs();
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: feature is not merged into main.\n",
        );
        assert(existsSync(target));
        f.fakeMergedPrs([tip]);
        f.run(["remove", "feature", "--delete-branch"]);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_does_not_guess_a_missing_base":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create();
        f.git(["config", "branch.feature.quill-base", "gone"]);
        f.git(["config", "branch.feature.drive-base", "main"]);
        f.fakeMergedPrs([f.commitWorktreeChange(target)], "gone");
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: base gone not found.\n",
        );
        assert(!existsSync(join(f.root, "gh-called")));
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_stops_on_gh_failure":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs();
        shellScript(join(f.bin, "gh"), "exit 4\n");
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: gh pr list exited 4. Verify GitHub CLI access.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_preserves_a_remote_tip_with_extra_work":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        writeFileSync(join(target, "file"), "additional remote work\n");
        f.git(["commit", "-qam", "Additional remote work"], target);
        f.git(["push", "-qu", "origin", "feature"], target);
        const remoteTip = f.git(["rev-parse", "feature"], remote);
        f.git(["reset", "--hard", tip], target);
        f.fakeMergedPrs([tip]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch", "--delete-remote"], {
            ok: false,
          }),
          "Removal blocked: origin/feature is not merged into main.\n",
        );
        assert.equal(f.git(["rev-parse", "feature"], remote), remoteTip);
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_does_not_use_an_unrelated_github_remote_as_proof":
    () =>
      worktree((f) => {
        f.remote();
        f.git([
          "remote",
          "add",
          "github",
          "git@github.com:quill-tests/example.git",
        ]);
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squashed branch"]);
        shellScript(
          join(f.bin, "gh"),
          `touch ${shellQuote(join(f.root, "pr-called"))}\nprintf '%s\\n' ${shellQuote(tip)}\n`,
        );
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Note: no GitHub remote; squash merges are not detected.\nRemoval blocked: feature is not merged into main.\n",
        );
        assert(!existsSync(join(f.root, "pr-called")));
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_without_a_worktree_reports_ref_read_failure":
    () =>
      worktree((f) => {
        f.git(["branch", "feature"]);
        const tip = f.git(["rev-parse", "feature"]);
        wrapGit(
          f,
          `case " $* " in *' for-each-ref '*' refs/heads/feature ') echo 'Simulated ref read failure' >&2; exit 47;; esac`,
        );
        const result = f.process(["remove", "feature", "--delete-branch"]);
        assert.deepEqual(
          [result.status, result.stdout, result.stderr],
          [
            1,
            "",
            "Removal blocked: Git could not read branch refs. Check the repository.\n",
          ],
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_stops_when_git_cannot_list_remote_urls":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs([tip]);
        wrapGit(
          f,
          `case " $*" in *' remote -v') echo 'fake git failure' >&2; exit 128;; esac`,
        );
        const result = f.process(["remove", "feature", "--delete-branch"]);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Removal blocked: Git could not list remotes. Check the repository Git config.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_preserves_everything_when_branch_tip_read_fails":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        wrapGit(
          f,
          `case " $*" in *' show-ref --verify --hash refs/heads/feature') echo 'fake tip read failure' >&2; exit 128;; esac`,
        );
        const result = f.process([
          "remove",
          "feature",
          "--delete-branch",
          "--delete-remote",
        ]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Removal blocked: the branch changed before deletion. Check its state.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert.equal(f.git(["rev-parse", "feature"], remote), tip);
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_preserves_local_state_when_tip_read_fails_after_push":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target),
          marker = join(f.root, "pushing");
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        shellScript(
          join(f.repo, ".git/hooks/pre-push"),
          `touch ${shellQuote(marker)}\n`,
        );
        wrapGit(
          f,
          `case " $*" in *' show-ref --verify --hash refs/heads/feature') if [ -e ${shellQuote(marker)} ]; then echo 'fake tip read failure' >&2; exit 128; fi;; esac`,
        );
        const result = f.process([
          "remove",
          "feature",
          "--delete-branch",
          "--delete-remote",
        ]);
        assert.equal(result.status, 1);
        assert(
          result.stderr.includes(
            "Removal blocked: the branch changed before deletion. Check its state.\n",
          ),
        );
        assert(
          result.stdout.includes("Deleted remote branch: origin/feature\n"),
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert.equal(f.git(["for-each-ref", "refs/heads/feature"], remote), "");
      }),
  "test_worktree.WorktreeContracts.test_delete_remote_preserves_the_worktree_if_git_fails_its_post_push_ignore_check":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.create(),
          tip = f.commitWorktreeChange(target),
          marker = join(f.root, "pushing");
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        shellScript(
          join(f.repo, ".git/hooks/pre-push"),
          `touch ${shellQuote(marker)}\n`,
        );
        wrapGit(
          f,
          `case " $* " in *' ls-files '*' --ignored '*) if [ -e ${shellQuote(marker)} ]; then echo 'fake git ignore check failure' >&2; exit 128; fi;; esac`,
        );
        const output = f.run(
          ["remove", "feature", "--delete-branch", "--delete-remote"],
          { ok: false },
        );
        assert(
          output.includes(
            "Removal blocked: Git could not list ignored files. Check the worktree.\n",
          ),
        );
        assert.equal(f.git(["branch", "--list", "feature"], remote), "");
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_does_not_prove_landing_when_upstream_config_read_fails":
    () =>
      worktree((f) => {
        f.remote();
        f.run([
          "create",
          "--branch",
          "feature",
          "--from",
          "main",
          "--no-preview",
        ]);
        const target = join(f.repo, ".worktrees/feature");
        f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squash branch"]);
        wrapGit(
          f,
          `case " $* " in *' --get-all '*) case " $*" in *' branch.feature.remote') echo 'config error' >&2; exit 128;; esac;; esac`,
        );
        const result = f.process(["remove", "feature"]);
        assert.equal(result.status, 1);
        assert.equal(
          result.stderr,
          "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n",
        );
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_git_setup_failure_preserves_existing_work":
    () =>
      worktree((f) => {
        const before = f.git(["rev-parse", "HEAD"]);
        wrapGit(
          f,
          `case " $* " in *' worktree '*) case " $* " in *' add '*) echo 'Simulated setup failure' >&2; exit 1;; esac;; esac`,
        );
        f.run(
          ["create", "--branch", "blocked", "--from", "HEAD", "--no-preview"],
          { ok: false },
        );
        assert.equal(f.git(["rev-parse", "HEAD"]), before);
        assert.equal(read(join(f.repo, "file")), "initial\n");
        assert.equal(
          f.git(["for-each-ref", "--format=%(refname)", "refs/heads/blocked"]),
          "",
        );
        assert(read(join(f.repo, ".gitignore")).includes("/.worktrees/"));
      }),
  "test_worktree.WorktreeContracts.test_delete_branch_without_gh_keeps_unmerged_work":
    () =>
      worktree((f) => {
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.usePathWithoutGh();
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Note: gh not found; squash merges are not detected.\nRemoval blocked: feature is not merged into main.\n",
        );
        assert(existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_reports_unauthenticated_gh_without_accepting_pr_proof":
    () =>
      worktree((f) => {
        f.remote();
        f.git([
          "remote",
          "set-url",
          "origin",
          "https://code.example.com/team/project.git",
        ]);
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["config", "--unset", "branch.feature.quill-start"]);
        shellScript(
          join(f.bin, "gh"),
          `if [ "$*" = 'repo set-default --view' ]; then exit 4; fi\ntouch ${shellQuote(join(f.root, "pr-called"))}\nprintf '%s\\n' ${shellQuote(tip)}\n`,
        );
        const before = f.baseState(),
          result = f.runLand(["feature"], 1);
        assert.equal(
          result.stderr,
          "Land blocked: feature is not proven merged into main.\n",
        );
        assert.equal(
          result.stdout,
          "Note: gh not authenticated; squash merges are not detected.\n",
        );
        assert.deepEqual(f.baseState(), before);
        assert(!existsSync(join(f.root, "pr-called")));
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_queries_the_bases_remote_for_the_exact_tip":
    () =>
      worktree((f) => {
        f.remote();
        f.git(["remote", "rename", "origin", "central"]);
        f.git([
          "remote",
          "set-url",
          "central",
          "https://github.com/base-owner/base-repo.git",
        ]);
        f.git([
          "remote",
          "add",
          "upstream",
          "https://github.com/third-owner/third-repo.git",
        ]);
        f.git([
          "remote",
          "add",
          "origin",
          "https://github.com/other-owner/other-repo.git",
        ]);
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squashed branch"]);
        shellScript(
          join(f.bin, "gh"),
          `if [ "$*" = 'repo set-default --view' ]; then echo github.com/other-owner/other-repo; exit 0; fi\n[ "$1" = pr ] && [ "$2" = list ] || exit 1\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -R ] && [ "$2" = github.com/base-owner/base-repo ]; then printf '%s\\n' ${shellQuote(tip)}; fi; shift; done\n`,
        );
        const before = f.baseState(),
          result = f.runLand(["feature", "--verify", "exit 7"]);
        assert(result.stdout.includes("Already merged: feature\n"));
        assert.deepEqual(f.baseState(), before);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_strict_removal_blocks_when_git_cannot_read_operation_state":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        wrapGit(
          f,
          `case " $*" in *' --git-path MERGE_HEAD'*) echo 'fake git failure' >&2; exit 128;; esac`,
        );
        for (const command of [
          ["remove", "feature", "--delete-branch"],
          ["remove", "feature", "--discard-ignored"],
          ["land", "feature"],
        ]) {
          const result = f.process(command),
            prefix = command[0] === "land" ? "Land" : "Removal";
          assert.equal(result.status, 1);
          assert.equal(result.stdout, "");
          assert.equal(
            result.stderr,
            `${prefix} blocked: Git could not check for an operation in progress. Check the worktree.\n`,
          );
          assert(statSync(target).isDirectory());
          assert.equal(f.git(["rev-parse", "feature"]), tip);
        }
      }),
  "test_worktree.WorktreeContracts.test_remove_checks_operation_paths_in_one_git_call":
    () => worktree((f) => {
      const target = f.create("feature");
      wrapGit(f, `case " $*" in *' --git-path '*) echo call >> "$WT_TEST_ROOT/operation-calls";; esac`);
      const result = f.process(["remove", "feature", "--discard-ignored"]);
      assert.equal(result.status, 0, result.stderr);
      assert(!existsSync(target));
      assert.equal(read(join(f.root, "operation-calls")), "call\ncall\n");
    }),
  "test_worktree.WorktreeContracts.test_remove_detects_operation_in_newline_path":
    () => worktree((f) => {
      const renamedRepo = join(f.root, "project\nline");
      renameSync(f.repo, renamedRepo);
      f.repo = renamedRepo;
      const target = f.create("feature");
      const gitDir = f.git(["rev-parse", "--absolute-git-dir"], target);
      writeFileSync(join(gitDir, "REVERT_HEAD"), "operation\n");
      const result = f.process(["remove", "feature", "--discard-ignored"]);
      assert.equal(result.status, 1);
      assert(result.stderr.includes("a Git operation is in progress"));
      assert(statSync(target).isDirectory());
    }),
  "test_worktree.WorktreeContracts.test_strict_removal_preserves_git_warnings_on_success":
    () =>
      worktree((f) => {
        wrapGit(
          f,
          `case " $*" in *' --git-path MERGE_HEAD'*) echo 'warning: Git read succeeded' >&2;; esac`,
        );
        for (const flag of ["--delete-branch", "--discard-ignored"]) {
          const branch = flag.slice(2),
            target = f.create(branch),
            result = f.process(["remove", branch, flag]);
          assert.equal(result.status, 0, result.stderr);
          assert.equal(
            result.stderr,
            "warning: Git read succeeded\n".repeat(2),
          );
          const disposition =
            flag === "--delete-branch"
              ? `Deleted branch: ${branch} (no commits)`
              : `Preserved local branch: ${branch}`;
          assert.equal(
            result.stdout,
            `Removed worktree: ${target}\n${disposition}\nMain worktree: ${f.repo}\n`,
          );
        }
      }),
  "test_worktree.WorktreeContracts.test_plain_remove_rechecks_the_base_before_removal":
    () =>
      worktree((f) => {
        f.remote();
        f.run([
          "create",
          "--branch",
          "feature",
          "--from",
          "main",
          "--no-preview",
        ]);
        const target = join(f.repo, ".worktrees/feature");
        f.commitWorktreeChange(target);
        f.git(["merge", "--squash", "feature"]);
        f.git(["commit", "-qm", "Squash branch"]);
        const originalBase = f.git(["rev-parse", "main^"]),
          realGit = realGitPath(),
          marker = join(f.root, "base-checked");
        wrapGit(
          f,
          `case " $*" in *' show-ref '*' refs/heads/main') if [ -e ${shellQuote(marker)} ]; then ${shellQuote(realGit)} -C ${shellQuote(f.repo)} update-ref refs/heads/main ${shellQuote(originalBase)}; fi; touch ${shellQuote(marker)};; esac`,
        );
        const result = f.process(["remove", "feature"]);
        assert.equal(result.status, 1);
        assert.equal(
          result.stderr,
          "Removal blocked: no remote upstream is configured. Push the branch with an upstream first.\n",
        );
        assert(existsSync(target));
      }),
  "test_worktree.WorktreeContracts.test_changes_during_fetch_block_removal":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create();
        f.git(["push", "-qu", "origin", "feature"], target);
        const realGit = realGitPath();
        for (const mode of ["file", "commit"]) {
          shellScript(
            join(f.bin, "git"),
            `${shellQuote(realGit)} "$@"\nstatus=$?\ncase " $* " in *' fetch '*) if [ "$status" = 0 ]; then printf %s ${shellQuote(mode)} > ${shellQuote(join(target, "file"))}; ${mode === "commit" ? `${shellQuote(realGit)} -C ${shellQuote(target)} commit -qam 'Concurrent commit'` : ":"}; fi;; esac\nexit "$status"\n`,
          );
          f.run(["remove", "feature"], { ok: false });
          assert(existsSync(target));
          assert.equal(read(join(target, "file")), mode);
          unlinkSync(join(f.bin, "git"));
          if (mode === "file") f.git(["restore", "file"], target);
        }
      }),
  "test_worktree.WorktreeContracts.test_land_requires_a_base_and_into_overrides_missing_metadata":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["config", "--unset", "branch.feature.quill-base"]);
        landBlocked(
          f,
          "Land blocked: no base recorded for feature. Pass --into <branch>.",
          ["feature"],
        );
        f.git(["config", "branch.feature.quill-base", "gone"]);
        landBlocked(
          f,
          "Land blocked: base gone not found. Pass --into <branch>.",
          ["feature"],
        );
        f.runLand(["feature", "--into", "main"]);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_without_a_github_remote_merges_locally":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        shellScript(
          join(f.bin, "gh"),
          `touch "$WT_TEST_ROOT/gh-called"\nexit 1\n`,
        );
        const result = f.runLand(["feature"]),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(
          result.stdout,
          `Note: no GitHub remote; squash merges are not detected.\nMerged: feature into main (${short})\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        assert(!existsSync(join(f.root, "gh-called")));
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_stops_on_gh_failure_before_merging":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs();
        shellScript(join(f.bin, "gh"), "exit 4\n");
        landBlocked(
          f,
          "Land blocked: gh pr list exited 4. Verify GitHub CLI access.",
          ["feature"],
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_accepts_second_parent_proof_from_a_merge_reachable_through_another_merge":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["config", "--unset", "branch.feature.quill-start"]);
        f.git(["switch", "-qc", "integration"]);
        f.git(["merge", "--no-ff", "-m", "Merge into integration", "feature"]);
        assert.equal(f.git(["rev-parse", "integration^2"]), tip);
        f.git(["switch", "-q", "main"]);
        f.git(["merge", "--no-ff", "-m", "Merge integration", "integration"]);
        const head = f.git(["rev-parse", "main"]),
          result = f.runLand(["feature", "--verify", "exit 7"]);
        assert.equal(
          result.stdout,
          `Already merged: feature\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), head);
        f.assertBranchRemoved(target);
        assert(!existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_land_does_not_retire_a_fresh_legacy_branch_by_ancestry_alone":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.git(["config", "--unset", "branch.feature.quill-start"]);
        f.fakeMergedPrs();
        landBlocked(
          f,
          "Land blocked: feature is not proven merged into main.",
          ["feature"],
        );
        assert(statSync(target).isDirectory());
        assert(existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_land_rejects_unchecked_out_base_and_a_branch_without_commits":
    () =>
      worktree((f) => {
        f.createLandWorktree();
        f.git(["branch", "offline"]);
        landBlocked(
          f,
          "Land blocked: offline is not checked out in any worktree.",
          ["feature", "--into", "offline"],
        );
        landBlocked(f, "Land blocked: feature has no commits.", ["feature"]);
      }),
  "test_worktree.WorktreeContracts.test_land_rejects_a_dirty_base_and_a_dirty_branch":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        writeFileSync(join(f.repo, "file"), "pending base\n");
        landBlocked(f, "Land blocked: main's worktree has pending changes.", [
          "feature",
        ]);
        f.git(["restore", "file"]);
        const operation = join(f.repo, ".git/rebase-merge");
        mkdirSync(operation);
        landBlocked(f, "Land blocked: main's worktree has pending changes.", [
          "feature",
        ]);
        assert(statSync(operation).isDirectory());
        rmSync(operation, { recursive: true });
        writeFileSync(join(target, "file"), "pending branch\n");
        landBlocked(f, "Land blocked: feature has uncommitted changes.", [
          "feature",
        ]);
        assert.equal(read(join(target, "file")), "pending branch\n");
      }),
  "test_worktree.WorktreeContracts.test_land_matches_branch_names_with_shell_pattern_characters":
    () =>
      worktree((f) => {
        const branch = "feature/retry(review)",
          target = f.createLandWorktree(branch),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs([], "main", branch);
        f.runLand([branch]);
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        f.assertBranchRemoved(target, branch);
      }),
  "test_worktree.WorktreeContracts.test_land_aborts_conflicts_and_failed_verification":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        writeFileSync(join(f.repo, "file"), "conflicting base\n");
        f.git(["commit", "-qam", "Base work"]);
        landBlocked(f, "Land blocked: feature conflicts with main.", [
          "feature",
        ]);
        assert(!existsSync(join(f.repo, ".git/MERGE_HEAD")));
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_distinguishes_a_merge_refused_before_it_starts":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tree = f.git(["rev-parse", "HEAD^{tree}"], target),
          unrelated = f.git(
            ["commit-tree", tree, "-m", "Unrelated history"],
            target,
          );
        f.git(["reset", "--hard", unrelated], target);
        landBlocked(
          f,
          "Land blocked: Git could not merge feature into main. Check the base worktree.",
          ["feature"],
        );
        assert(!existsSync(join(f.repo, ".git/MERGE_HEAD")));
        assert.equal(f.git(["rev-parse", "feature"]), unrelated);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_replaces_a_tracked_file_with_a_directory":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "foo"), "base file\n");
        f.git(["add", "foo"]);
        f.git(["commit", "-qm", "Add file"]);
        const target = f.createLandWorktree();
        unlinkSync(join(target, "foo"));
        mkdirSync(join(target, "foo"));
        writeFileSync(join(target, "foo/bar"), "branch file\n");
        f.git(["add", "-A"], target);
        f.git(["commit", "-qm", "Replace file with directory"], target);
        f.runLand(["feature"]);
        assert.equal(read(join(f.repo, "foo/bar")), "branch file\n");
      }),
  "test_worktree.WorktreeContracts.test_land_replaces_a_tracked_directory_with_a_file":
    () =>
      worktree((f) => {
        mkdirSync(join(f.repo, "foo"));
        writeFileSync(join(f.repo, "foo/x"), "base file\n");
        f.git(["add", "foo/x"]);
        f.git(["commit", "-qm", "Add directory"]);
        const target = f.createLandWorktree();
        unlinkSync(join(target, "foo/x"));
        rmSync(join(target, "foo"), { recursive: true });
        writeFileSync(join(target, "foo"), "branch file\n");
        f.git(["add", "-A"], target);
        f.git(["commit", "-qm", "Replace directory with file"], target);
        f.runLand(["feature"]);
        assert.equal(read(join(f.repo, "foo")), "branch file\n");
      }),
  "test_worktree.WorktreeContracts.test_land_accepts_a_case_only_rename": () =>
    worktree((f) => {
      writeFileSync(join(f.repo, "Foo"), "base file\n");
      if (!existsSync(join(f.repo, "foo")))
        throw new CaseSkipped("fixture filesystem is case-sensitive");
      f.git(["add", "Foo"]);
      f.git(["commit", "-qm", "Add file"]);
      const target = f.createLandWorktree();
      f.git(["mv", "Foo", "temporary-name"], target);
      f.git(["mv", "temporary-name", "foo"], target);
      f.git(["commit", "-qm", "Rename file"], target);
      f.runLand(["feature"]);
      assert.equal(read(join(f.repo, "foo")), "base file\n");
      assert(
        f.git(["ls-tree", "--name-only", "main"]).split("\n").includes("foo"),
      );
    }),
  "test_worktree.WorktreeContracts.test_land_blocks_an_ignored_case_variant":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, ".gitignore"), ".ENV\n");
        writeFileSync(join(f.repo, ".ENV"), "local secret\n");
        if (!existsSync(join(f.repo, ".env")))
          throw new CaseSkipped("fixture filesystem is case-sensitive");
        const target = f.createLandWorktree();
        writeFileSync(join(target, ".env"), "branch secret\n");
        f.git(["add", "-f", ".env"], target);
        f.git(["commit", "-qm", "Add secret"], target);
        const result = f.runLand(["feature"], 1);
        assert(result.stderr.includes("In the way: .env\n"));
        assert.equal(read(join(f.repo, ".ENV")), "local secret\n");
      }),
  "test_worktree.WorktreeContracts.test_land_blocks_held_index_lock": () =>
    worktree((f) => {
      const target = f.createLandWorktree();
      f.commitWorktreeChange(target);
      const lock = join(f.repo, ".git/index.lock");
      writeFileSync(lock, "");
      const result = f.runLand(["feature"], 1);
      assert.equal(
        result.stderr,
        "Land blocked: main's worktree has pending changes.\n",
      );
      assert(existsSync(lock));
    }),
  "test_worktree.WorktreeContracts.test_land_preserves_a_commit_created_by_the_verifier":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target),
          base = f.git(["rev-parse", "main"]);
        const result = f.runLand(
          ["feature", "--verify", "git commit -qm 'Verifier merge'; exit 7"],
          1,
        );
        assert.equal(
          result.stderr,
          "Land blocked: the base worktree changed during verification. Check its state.\n",
        );
        assert.equal(
          f.git(["show", "-s", "--format=%P", "main"]),
          `${base} ${tip}`,
        );
        assert.equal(f.git(["log", "-1", "--format=%s"]), "Verifier merge");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_stops_if_the_verifier_switches_branches":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        const base = f.git(["rev-parse", "main"]);
        f.git(["branch", "other"]);
        const result = f.runLand(
          [
            "feature",
            "--verify",
            "git merge --abort && git switch -q other && print kept > verifier-output",
          ],
          1,
        );
        assert.equal(
          result.stderr,
          "Land blocked: the base worktree changed during verification. Check its state.\n",
        );
        assert.equal(f.git(["branch", "--show-current"]), "other");
        assert.equal(f.git(["rev-parse", "main"]), base);
        assert.equal(read(join(f.repo, "verifier-output")), "kept\n");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_does_not_reset_a_merge_started_by_the_verifier":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["switch", "-qc", "other"]);
        f.git(["commit", "--allow-empty", "-qm", "Other work"]);
        const tip = f.git(["rev-parse", "HEAD"]);
        f.git(["switch", "-q", "main"]);
        const result = f.runLand(
          [
            "feature",
            "--verify",
            "git merge --abort && git merge --no-ff --no-commit other; exit 7",
          ],
          1,
        );
        assert.equal(
          result.stderr,
          "Land blocked: the base worktree changed during verification. Check its state.\n",
        );
        assert.equal(f.git(["rev-parse", "MERGE_HEAD"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_restores_tracked_edits_and_lists_untracked_verifier_files":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target),
          [head, index, , original] = f.baseState();
        const result = f.runLand(
          [
            "feature",
            "--verify",
            "print changed > file; print staged > staged; git add staged; print output > 'verify output'; print details >&2; exit 7",
          ],
          1,
        );
        assert.equal(result.stdout, "details\nLeft untracked: verify output\n");
        assert.equal(result.stderr, "Land blocked: verify failed (exit 7).\n");
        assert.deepEqual(f.baseState(), [
          head,
          index,
          '?? "verify output"',
          original,
        ]);
        assert.equal(read(join(f.repo, "verify output")), "output\n");
        assert(!existsSync(join(f.repo, ".git/MERGE_HEAD")));
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_untracked_files_that_obstruct_the_reset":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        const before = f.baseState();
        const result = f.runLand(
          [
            "feature",
            "--verify",
            "rm file; mkdir file; print output > file/artifact; exit 7",
          ],
          1,
        );
        assert.equal(result.stderr, "Land blocked: verify failed (exit 7).\n");
        assert(result.stdout.startsWith("Left untracked: "), result.stdout);
        const lines = splitLines(
          result.stdout.slice("Left untracked: ".length),
        );
        assert.equal(lines.length, 1);
        assert.equal(read(join(f.repo, lines[0])), "output\n");
        const [head, index, , original] = f.baseState();
        assert.deepEqual(
          [head, index, original],
          [before[0], before[1], before[3]],
        );
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_a_verifier_file_at_a_path_deleted_by_the_merge":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.git(["rm", "file"], target);
        f.git(["commit", "-qm", "Remove file"], target);
        const before = f.baseState();
        const result = f.runLand(
          ["feature", "--verify", "print output > file; exit 7"],
          1,
        );
        assert.equal(result.stderr, "Land blocked: verify failed (exit 7).\n");
        assert(result.stdout.startsWith("Left untracked: "), result.stdout);
        const lines = splitLines(
          result.stdout.slice("Left untracked: ".length),
        );
        assert.equal(lines.length, 1);
        assert.equal(read(join(f.repo, lines[0])), "output\n");
        const [head, index, , original] = f.baseState();
        assert.deepEqual(
          [head, index, original],
          [before[0], before[1], before[3]],
        );
      }),
  "test_worktree.WorktreeContracts.test_land_retries_cleanup_without_another_merge_or_verify":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, ".gitignore"), "cache/\n");
        f.git(["add", ".gitignore"]);
        f.git(["commit", "-qm", "Ignore cache"]);
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        mkdirSync(join(target, "cache"));
        writeFileSync(join(target, "cache/data"), "ignored data\n");
        let result = f.runLand(["feature"], 1);
        const short = f.git(["rev-parse", "--short", "main"]),
          merged = f.git(["rev-parse", "main"]);
        assert.equal(result.stdout, `Merged: feature into main (${short})\n`);
        assert.equal(
          result.stderr,
          "Removal blocked: ignored files exist. Preserve or remove them explicitly:\n  cache/data\n",
        );
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        assert(statSync(join(target, "cache/data")).isFile());
        result = f.runLand([
          "feature",
          "--discard-ignored",
          "--verify",
          "exit 7",
        ]);
        assert.equal(
          result.stdout,
          `Already merged: feature\nDiscarding ignored: 1 files in cache/\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), merged);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_retires_a_local_branch_without_a_worktree":
    () =>
      worktree((f) => {
        f.git(["switch", "-qc", "feature"]);
        const tip = f.commitWorktreeChange(f.repo);
        f.git(["switch", "-q", "main"]);
        f.fakeMergedPrs();
        const result = f.runLand(["feature", "--into", "main"]),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(
          result.stdout,
          `Merged: feature into main (${short})\nDeleted branch: feature\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        assert.equal(
          f.git(["for-each-ref", "--format=%(refname)", "refs/heads/feature"]),
          "",
        );
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_a_branch_with_an_unavailable_registered_worktree":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        renameSync(target, join(f.root, "moved"));
        f.assertLandBlocked(
          "Land blocked: feature is not checked out in any worktree.",
          ["feature"],
        );
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_deletes_only_the_proven_remote_branch_when_requested":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        const original = f.git(["rev-parse", "main"], remote);
        f.runLand(["feature", "--keep", "--delete-remote"]);
        assert(statSync(target).isDirectory());
        assert.notEqual(
          f.git(["for-each-ref", "refs/heads/feature"], remote),
          "",
        );
        const result = f.runLand(["feature", "--delete-remote"]);
        assert.equal(
          result.stdout,
          `Already merged: feature\nRemoved worktree: ${target}\nDeleted branch: feature\nDeleted remote branch: origin/feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        f.assertBranchRemoved(target);
        assert.equal(
          f.git(["show-ref"], remote),
          `${original} refs/heads/main`,
        );
      }),
  "test_worktree.WorktreeContracts.test_land_delete_remote_preserves_an_unproven_remote_tip":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree(),
          local = f.commitWorktreeChange(target);
        f.git(["commit", "--allow-empty", "-qm", "Remote-only work"], target);
        const tip = f.git(["rev-parse", "HEAD"], target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["reset", "--hard", local], target);
        f.fakeMergedPrs();
        const result = f.runLand(["feature", "--delete-remote"], 1),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(result.stdout, `Merged: feature into main (${short})\n`);
        assert.equal(
          result.stderr,
          "Removal blocked: origin/feature is not merged into main.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"], remote), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_deletes_a_proven_remote_branch_without_a_worktree":
    () =>
      worktree((f) => {
        const remote = f.remote();
        f.git(["switch", "-qc", "feature"]);
        f.commitWorktreeChange(f.repo);
        f.git(["push", "-qu", "origin", "feature"]);
        f.git(["switch", "-q", "main"]);
        f.fakeMergedPrs();
        const original = f.git(["rev-parse", "main"], remote),
          result = f.runLand(["feature", "--into", "main", "--delete-remote"]),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(
          result.stdout,
          `Merged: feature into main (${short})\nDeleted branch: feature\nDeleted remote branch: origin/feature\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(
          f.git(["show-ref"], remote),
          `${original} refs/heads/main`,
        );
      }),
  "test_worktree.WorktreeContracts.test_delete_merged_branch_even_when_its_remote_branch_is_gone":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.create(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "-qu", "origin", "feature"], target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["push", "-q", "origin", "--delete", "feature"]);
        f.fakeMergedPrs();
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"]),
          `Removed worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        f.assertBranchRemoved(target);
        assert.equal(f.git(["rev-parse", "main"]), tip);
        assert(!existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_land_uses_legacy_base_and_keep_preserves_the_branch_and_worktree":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["config", "--remove-section", "branch.feature"]);
        f.git(["config", "branch.feature.drive-base", "main"]);
        f.fakeMergedPrs();
        const result = f.runLand(["feature", "--keep"]),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(result.stdout, `Merged: feature into main (${short})\n`);
        assert.equal(result.stderr, "");
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: feature is not merged into main.\n",
        );
        unlinkSync(join(f.root, "gh-called"));
        f.git(["commit", "--allow-empty", "-qm", "Later base commit"]);
        const head = f.git(["rev-parse", "main"]);
        const cleanup = f.runLand(["feature", "--verify", "exit 7"]);
        assert.equal(
          cleanup.stdout,
          `Already merged: feature\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(cleanup.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), head);
        f.assertBranchRemoved(target);
        assert(!existsSync(join(f.root, "gh-called")));
      }),
  "test_worktree.WorktreeContracts.test_land_accepts_squash_merge_proof_for_the_exact_legacy_tip":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["config", "--unset", "branch.feature.quill-start"]);
        landSquashProof(f, target, tip);
      }),
  "test_worktree.WorktreeContracts.test_land_reports_missing_gh_and_merges_locally":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.usePathWithoutGh();
        const result = f.runLand(["feature"]),
          short = f.git(["rev-parse", "--short", "main"]);
        assert.equal(
          result.stdout,
          `Note: gh not found; squash merges are not detected.\nMerged: feature into main (${short})\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_blocks_ignored_files_in_the_way_of_the_merge":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, ".gitignore"), ".env\nfolder\nnode/\n");
        const target = f.createLandWorktree();
        writeFileSync(join(target, ".env"), "branch secret\n");
        mkdirSync(join(target, "folder"));
        writeFileSync(join(target, "folder/child"), "branch child\n");
        writeFileSync(join(target, "node"), "branch file\n");
        f.git(["add", "-f", ".env", "folder/child", "node"], target);
        f.git(["commit", "-qm", "Add paths"], target);
        writeFileSync(join(f.repo, ".env"), "local secret\n");
        writeFileSync(join(f.repo, "folder"), "local file\n");
        mkdirSync(join(f.repo, "node"));
        writeFileSync(join(f.repo, "node/child"), "local child\n");
        const before = f.baseState(),
          result = f.runLand(["feature"], 1),
          lines = splitLines(result.stderr),
          blocked = lines.pop();
        assert.deepEqual(
          lines.sort(),
          [
            "In the way: .env",
            "In the way: folder",
            "In the way: node/child",
          ].sort(),
        );
        assert.equal(
          blocked,
          "Land blocked: merging feature would overwrite ignored files in main's worktree.",
        );
        assert.equal(result.stdout, "");
        assert.deepEqual(f.baseState(), before);
        assert.equal(read(join(f.repo, ".env")), "local secret\n");
        assert.equal(read(join(f.repo, "folder")), "local file\n");
        assert.equal(read(join(f.repo, "node/child")), "local child\n");
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_stops_when_git_cannot_list_remote_urls":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs([tip]);
        wrapGit(
          f,
          `case "$*" in *'remote -v') echo 'fake git failure' >&2; exit 128;; esac`,
        );
        f.assertLandBlocked(
          "Land blocked: Git could not list remotes. Check the repository Git config.",
          ["feature"],
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_blocks_cleanup_when_git_cannot_recheck_the_pr_base":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs([tip]);
        wrapGit(
          f,
          `case "$*" in *'show-ref --verify --quiet refs/heads/main') echo 'fake git ref failure' >&2; exit 128;; esac`,
        );
        f.assertLandBlocked(
          "Removal blocked: Git could not read branch refs. Check the repository.",
          ["feature"],
          undefined,
          "Already merged: feature\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_replays_git_warning_when_rechecking_the_pr_base":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs([tip]);
        wrapGit(
          f,
          `case "$*" in *'show-ref --verify --quiet refs/heads/main') echo 'fake git ref warning' >&2;; esac`,
        );
        const result = f.runLand(["feature"]);
        assert.equal(
          result.stdout,
          `Already merged: feature\nRemoved worktree: ${target}\nDeleted branch: feature\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "fake git ref warning\n");
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_blocks_old_git_before_preview_without_changing_state":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target),
          before = f.baseState();
        wrapGit(
          f,
          `if [ "$*" = version ]; then echo 'git version 2.37.0'; exit 0; fi\ncase " $* " in *' merge-tree '*) touch "$WT_TEST_ROOT/merge-tree-called";; esac`,
        );
        f.assertLandBlocked(
          "Land blocked: Git could not preview the merge of feature into main. Git 2.38 or later is required.",
          ["feature"],
        );
        assert(!existsSync(join(f.root, "merge-tree-called")));
        assert.deepEqual(f.baseState(), before);
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_accepts_supported_source_build_git_version":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        wrapGit(
          f,
          `if [ "$*" = version ]; then echo 'git version 2.38.0.3.g1234567'; exit 0; fi`,
        );
        f.runLand(["feature"]);
        assert.equal(f.git(["rev-parse", "main^2"]), tip);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_rechecks_base_after_preview": () =>
    worktree((f) => {
      const target = f.createLandWorktree();
      f.commitWorktreeChange(target);
      wrapGit(
        f,
        `case " $* " in *' merge-tree '*) ${quotedGitPath()} "$@" > "$WT_TEST_ROOT/preview-output"; status=$?; printf 'concurrent edit\\n' > "$2/file"; cat "$WT_TEST_ROOT/preview-output"; exit "$status";; esac`,
      );
      const result = f.runLand(["feature"], 1);
      assert.equal(
        result.stderr,
        "Land blocked: main's worktree has pending changes.\n",
      );
      assert.equal(read(join(f.repo, "file")), "concurrent edit\n");
    }),
  "test_worktree.WorktreeContracts.test_land_uses_ghs_configured_enterprise_remote_without_gh_host":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git([
          "remote",
          "add",
          "origin",
          "ssh://git@code.example.com:2222/quill-tests/example.git",
        ]);
        delete f.env.GH_HOST;
        shellScript(
          join(f.bin, "gh"),
          `if [ "$*" = 'repo set-default --view' ] || [ "$*" = 'config get oauth_token --host code.example.com' ]; then exit 0; fi\n[ "$1 $2" = 'pr list' ] || exit 2\ncase " $* " in *' -R code.example.com/quill-tests/example '*) exit 4;; *) exit 2;; esac\n`,
        );
        f.assertLandBlocked(
          "Land blocked: gh pr list exited 4. Verify GitHub CLI access.",
          ["feature"],
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_staged_edit_outside_preview_when_merge_refuses":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "other"), "original\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Add other"]);
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$3" = merge ]; then printf 'concurrent edit\\n' > "$2/other"; ${quotedGitPath()} -C "$2" add other; fi`,
        );
        const result = f.runLand(["feature"], 1);
        assert.equal(
          result.stderr,
          "Land blocked: Git could not merge feature into main. Check the base worktree.\n",
        );
        assert.equal(read(join(f.repo, "other")), "concurrent edit\n");
        assert.equal(f.git(["diff", "--cached", "--name-only"]), "other");
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_outside_edit_after_partial_merge_signal":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "other"), "original\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Add other"]);
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$3" = merge ]; then printf 'partial merge\\n' > "$2/file"; printf 'concurrent edit\\n' > "$2/other"; kill -TERM "$PPID"; exit 1; fi`,
        );
        const result = f.runLand(["feature"], 143);
        assert.equal(
          result.stderr,
          "Land blocked: Git could not merge feature into main. Check the base worktree.\n",
        );
        assert.equal(read(join(f.repo, "file")), "partial merge\n");
        assert.equal(read(join(f.repo, "other")), "concurrent edit\n");
      }),
  "test_worktree.WorktreeContracts.test_land_preserves_cancelled_index_and_worktree_changes":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "other"), "original\n");
        f.git(["add", "other"]);
        f.git(["commit", "-qm", "Add other"]);
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$3" = merge ]; then printf 'staged\\n' > "$2/other"; ${quotedGitPath()} -C "$2" add other; printf 'original\\n' > "$2/other"; exit 1; fi`,
        );
        f.runLand(["feature"], 1);
        assert.equal(read(join(f.repo, "other")), "original\n");
        assert.equal(f.git(["show", ":other"]), "staged");
      }),
  "test_worktree.WorktreeContracts.test_land_does_not_move_recovery_files_when_index_is_locked":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "foo"), "base\n");
        f.git(["add", "foo"]);
        f.git(["commit", "-qm", "Add file"]);
        const target = f.createLandWorktree();
        unlinkSync(join(target, "foo"));
        mkdirSync(join(target, "foo"));
        writeFileSync(join(target, "foo/bar"), "branch\n");
        f.git(["add", "-A"], target);
        f.git(["commit", "-qm", "Replace file"], target);
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$3" = merge ]; then rm "$2/foo"; mkdir "$2/foo"; printf 'keep\\n' > "$2/foo/local"; touch "$2/.git/index.lock"; exit 1; fi`,
        );
        f.runLand(["feature"], 1);
        assert.equal(read(join(f.repo, "foo/local")), "keep\n");
        assert.deepEqual(
          readdirSync(f.repo).filter((x) =>
            x.startsWith("quill-verify-untracked."),
          ),
          [],
        );
      }),
  "test_worktree.WorktreeContracts.test_land_restores_file_after_partial_merge_replaces_it_with_directory":
    () =>
      worktree((f) => {
        writeFileSync(join(f.repo, "foo"), "base file\n");
        f.git(["add", "foo"]);
        f.git(["commit", "-qm", "Add file"]);
        const target = f.createLandWorktree();
        unlinkSync(join(target, "foo"));
        mkdirSync(join(target, "foo"));
        writeFileSync(join(target, "foo/bar"), "branch file\n");
        f.git(["add", "-A"], target);
        f.git(["commit", "-qm", "Replace file with directory"], target);
        const before = f.baseState();
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$3" = merge ]; then rm "$2/foo"; mkdir "$2/foo"; printf 'branch file\\n' > "$2/foo/bar"; exit 1; fi`,
        );
        const result = f.runLand(["feature"], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Land blocked: Git could not merge feature into main. Check the base worktree.\n",
        );
        assert.deepEqual(f.baseState(), before);
        assert.equal(read(join(f.repo, "foo")), "base file\n");
        assert.deepEqual(
          readdirSync(f.repo).filter((x) =>
            x.startsWith("quill-verify-untracked."),
          ),
          [],
        );
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_land_restores_incomplete_merge_when_git_fails":
    () => worktree((f) => landRestoreIncomplete(f, false)),
  "test_worktree.WorktreeContracts.test_land_restores_incomplete_merge_when_signalled":
    () => worktree((f) => landRestoreIncomplete(f, true)),
  "test_worktree.WorktreeContracts.test_land_retries_branch_deletion_after_the_worktree_was_removed":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["config", "--unset", "branch.feature.quill-start"]);
        f.fakeMergedPrs();
        wrapGit(
          f,
          `if [ "$3" = branch ] && [ "$4" = -D ] && [ ! -e "$WT_TEST_ROOT/deletion-attempted" ]; then touch "$WT_TEST_ROOT/deletion-attempted"; exit 1; fi`,
        );
        const result = f.runLand(["feature"], 1);
        assert.equal(
          result.stderr,
          "Removal blocked: Git could not delete the local branch. Check its state.\n",
        );
        assert(!existsSync(target));
        const merged = f.git(["rev-parse", "main"]);
        assert.equal(
          f.run(["remove", "feature", "--delete-branch"], { ok: false }),
          "Removal blocked: feature is not merged into main.\n",
        );
        const retry = f.runLand(["feature", "--verify", "exit 7"]);
        assert.equal(
          retry.stdout,
          "Already merged: feature\nDeleted branch: feature\n",
        );
        assert.equal(retry.stderr, "");
        assert.equal(f.git(["rev-parse", "main"]), merged);
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_land_verifies_in_base_worktree_and_merges_without_ai_fzf_or_push":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          base = join(f.root, "base worktree");
        f.git(["worktree", "add", "-qb", "working", base]);
        const target = f.createLandWorktree("feature/retries", base),
          tip = f.commitWorktreeChange(target),
          before = f.git(["rev-parse", "working"]),
          remoteBefore = f.git(["rev-parse", "main"], remote);
        f.fakeMergedPrs([], "working", "feature/retries");
        shellScript(
          join(f.bin, "codex"),
          `touch "$WT_TEST_ROOT/ai-called"; exit 1`,
        );
        shellScript(
          join(f.package, ".deps/fzf/fzf"),
          `touch "$WT_TEST_ROOT/fzf-called"; exit 1`,
        );
        shellScript(
          join(f.bin, "-verify"),
          `[ "$PWD" = ${shellQuote(base)} ] || exit 1\n[ "$#" = 1 ] && [ "$1" = 'two words' ] || exit 1\nprintf 'branch work\\n' | cmp - file || exit 1\n[ "$(git rev-parse HEAD)" = ${shellQuote(before)} ] || exit 1\n[ "$(git rev-parse MERGE_HEAD)" = ${shellQuote(tip)} ] || exit 1\ntouch "$WT_TEST_ROOT/verified"`,
        );
        const result = f.runLand([
            "feature/retries",
            "--verify",
            "-verify 'two words'",
          ]),
          short = f.git(["rev-parse", "--short", "working"]);
        assert.equal(
          result.stdout,
          `Merged: feature/retries into working (${short})\nRemoved worktree: ${target}\nDeleted branch: feature/retries\nMain worktree: ${f.repo}\n`,
        );
        assert.equal(result.stderr, "");
        assert.equal(
          f.git(["log", "-1", "--format=%B", "working"]),
          "Merge branch 'feature/retries' into working",
        );
        assert.equal(
          f.git(["show", "-s", "--format=%P", "working"]),
          `${before} ${tip}`,
        );
        f.assertBranchRemoved(target, "feature/retries");
        assert(existsSync(join(f.root, "verified")));
        for (const tool of ["ai", "fzf"])
          assert(!existsSync(join(f.root, `${tool}-called`)));
        assert.equal(
          f.git(["show-ref"], remote),
          `${remoteBefore} refs/heads/main`,
        );
      }),
  "test_worktree.WorktreeContracts.test_land_signal_before_recheck_cannot_rollback_an_open_merge":
    () =>
      worktreeAsync(async (f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        wrapGit(
          f,
          `case " $* " in *' merge-tree '*) ${quotedGitPath()} "$@" > "$WT_TEST_ROOT/preview-output"; status=$?; touch "$WT_TEST_ROOT/previewed"; cat "$WT_TEST_ROOT/preview-output"; exit "$status";; esac\ncase " $* " in *' status '*) if [ -e "$WT_TEST_ROOT/previewed" ]; then printf 'external edit\\n' > "$2/file"; printf '%s\\n' ${shellQuote(tip)} > "$2/.git/MERGE_HEAD"; touch "$WT_TEST_ROOT/ready"; sleep 1; exit 1; fi;; esac`,
        );
        f.fakeMergedPrs();
        const child = spawn(
          join(f.package, "quill"),
          ["worktree", "land", "feature"],
          { cwd: f.repo, env: f.env, stdio: ["ignore", "pipe", "pipe"] },
        );
        const result = landCapture(child);
        try {
          await landWait(() => existsSync(join(f.root, "ready")), child);
          child.kill("SIGTERM");
          const done = await landAwaitResult(result, 20_000);
          assert.equal(done.status, 143);
          assert.equal(done.stdout, "");
          assert.equal(
            done.stderr,
            "Land blocked: Git could not merge feature into main. Check the base worktree.\n",
          );
          assert.equal(read(join(f.repo, "file")), "external edit\n");
          assert(existsSync(join(f.repo, ".git/MERGE_HEAD")));
        } finally {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
        }
      }),
  "test_worktree.WorktreeContracts.test_land_rolls_back_when_signalled_during_verification":
    () =>
      worktreeAsync(async (f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.fakeMergedPrs();
        const [head, index, , original] = f.baseState();
        const temp = join(f.root, "temporary files");
        mkdirSync(temp);
        for (const [signal, number] of [
          ["SIGINT", 2],
          ["SIGTERM", 15],
          ["SIGHUP", 1],
        ] as const) {
          const verifier =
            "print edited > file; print saved > verifier-output; print ready; exec sleep 20";
          const child = spawn(
            join(f.package, "quill"),
            ["worktree", "land", "feature", "--verify", verifier],
            {
              cwd: f.repo,
              env: { ...f.env, TMPDIR: relative(f.repo, temp) },
              detached: true,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let initial = "";
          child.stdout.on("data", (data) => (initial += data.toString()));
          const result = landCapture(child);
          try {
            await landWait(() => initial.includes("ready\n"), child);
            assert(initial.startsWith("ready\n"));
            assert(existsSync(join(f.repo, ".git/MERGE_HEAD")));
            assert(readdirSync(temp).some(name => name.startsWith("quill.")));
            child.kill(signal);
            const done = await landAwaitResult(result, 5_000);
            assert.equal(done.status, 128 + number, done.stdout + done.stderr);
            assert.equal(
              done.stdout.replace(/^ready\n/, ""),
              "Left untracked: verifier-output\n",
            );
            assert.equal(done.stderr, "");
            assert.deepEqual(readdirSync(temp), []);
            assert(!existsSync(join(f.repo, ".git/MERGE_HEAD")));
            assert.deepEqual(f.baseState(), [
              head,
              index,
              "?? verifier-output",
              original,
            ]);
            const artifact = join(f.repo, "verifier-output");
            assert.equal(read(artifact), "saved\n");
            unlinkSync(artifact);
            assert.equal(f.git(["rev-parse", "feature"]), tip);
            assert(statSync(target).isDirectory());
          } finally {
            if (
              child.exitCode === null &&
              child.signalCode === null &&
              child.pid
            )
              process.kill(-child.pid, "SIGKILL");
          }
        }
      }),
  "test_worktree.WorktreeContracts.test_sweep_dry_run_preserves_branches_when_preview_output_cannot_be_written":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--ff-only", "feature"]);
        f.git(["push", "origin", "feature"], target);
        const dir = join(f.env.XDG_CONFIG_HOME!, "quillmit"),
          config = join(dir, "quill.config");
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          config,
          read(join(f.package, "quill.config")) +
            `\nprint() {\n  [[ "$*" != *"Would delete remote branch:"* ]] || return 1\n  builtin print "$@"\n}\n`,
        );
        const result = f.runSweep(["--dry-run", "--delete-remote"]);
        assert.equal(result.stdout, "would sweep feature\n");
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
        assert.equal(f.git(["rev-parse", "feature"], remote), tip);
      }),
  "test_worktree.WorktreeContracts.test_sweep_keeps_a_worktree_locked_before_the_remote_push":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature"], target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        const real = realGitPath();
        wrapGit(
          f,
          `case " $*" in *' ls-remote '*' refs/heads/feature') ${shellQuote(real)} -C ${shellQuote(f.repo)} worktree lock ${shellQuote(target)} || exit $?;; esac`,
        );
        const result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "kept feature: the worktree is locked\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "refs/heads/feature"], remote), tip);
        assert.equal(f.git(["rev-parse", "refs/heads/feature"]), tip);
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_if_a_worktree_is_locked_during_remote_deletion_and_can_retry":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature"], target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        const later = f.create("z");
        f.git(["commit", "--allow-empty", "-qm", "Later work"], later);
        f.git(["merge", "--no-ff", "-m", "Merged later work", "z"]);
        shellScript(
          join(f.repo, ".git/hooks/pre-push"),
          `git worktree lock ${shellQuote(target)} || exit $?\n`,
        );
        const result = f.runSweep(["--delete-remote"], 1);
        assert.equal(result.stdout, "Deleted remote branch: origin/feature\n");
        assert.equal(
          result.stderr,
          "Sweep blocked: local removal checks failed after deleting origin/feature. Check the local branch and worktree, then retry.\n",
        );
        assert.equal(f.git(["branch", "--list", "feature"], remote), "");
        assert.equal(f.git(["rev-parse", "refs/heads/feature"]), tip);
        assert(statSync(target).isDirectory());
        assert(statSync(later).isDirectory());
        f.git(["worktree", "unlock", target]);
        const retry = f.runSweep(["--delete-remote"]);
        assert.equal(retry.stdout, "swept feature\nswept z\n");
        assert.equal(retry.stderr, "");
        f.assertBranchRemoved(target);
        f.assertBranchRemoved(later, "z");
      }),
  "test_worktree.WorktreeContracts.test_sweep_reports_missing_gh_once_and_keeps_unproven_legacy_branches":
    () =>
      worktree((f) => {
        f.create("legacy-a");
        f.create("legacy-b");
        for (const branch of ["legacy-a", "legacy-b"])
          f.git(["config", "--unset", `branch.${branch}.quill-start`]);
        f.usePathWithoutGh();
        const result = f.runSweep();
        assert.equal(
          result.stdout,
          "Note: gh not found; squash merges are not detected.\nkept legacy-a: no start recorded; merge unconfirmed\nkept legacy-b: no start recorded; merge unconfirmed\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_when_git_cannot_read_worktree_operation_state":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        wrapGit(
          f,
          `case " $*" in *' --git-path MERGE_HEAD'*) echo 'fake git failure' >&2; exit 128;; esac`,
        );
        const result = f.runSweep([], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Sweep blocked: Git could not check for an operation in progress. Check the worktree.\n",
        );
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_when_git_cannot_read_the_current_worktree_branch":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        wrapGit(
          f,
          `case " $*" in *' symbolic-ref '*' HEAD') echo 'fake git failure' >&2; exit 128;; esac`,
        );
        const result = f.runSweep([], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Sweep blocked: Git could not read the worktree branch. Check the worktree.\n",
        );
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_sweep_preserves_worktree_when_branch_tip_read_fails":
    () =>
      worktree((f) => {
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        wrapGit(
          f,
          `case " $*" in *' show-ref --verify --hash refs/heads/feature') echo 'fake tip read failure' >&2; exit 128;; esac`,
        );
        const result = f.runSweep([], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Removal blocked: the branch changed before deletion. Check its state.\n",
        );
        assert(statSync(target).isDirectory());
        assert.equal(f.git(["rev-parse", "feature"]), tip);
      }),
  "test_worktree.WorktreeContracts.test_sweep_fetch_respects_repository_remote_configuration":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"], target);
        const real = realGitPath(),
          upload = join(f.bin, "configured-upload-pack");
        shellScript(
          upload,
          `touch ${shellQuote(join(f.root, "configured-fetch"))}\nexec ${shellQuote(real)} upload-pack "$@"\n`,
        );
        const gitDir = f.git(["rev-parse", "--absolute-git-dir"]),
          settings = join(f.root, "remote-settings");
        f.git([
          "config",
          "--file",
          settings,
          "remote.origin.uploadpack",
          upload,
        ]);
        f.git(["config", `includeIf.gitdir:${gitDir}.path`, settings]);
        assert.equal(
          f.git(["config", "--get", "remote.origin.uploadpack"]),
          upload,
        );
        const result = f.runSweep(["--dry-run", "--delete-remote"]);
        assert.equal(result.stdout, "would sweep feature\n");
        assert.equal(result.stderr, "");
        assert(existsSync(join(f.root, "configured-fetch")));
      }),
  "test_worktree.WorktreeContracts.test_sweep_proves_a_remote_tip_outside_the_fetch_snapshot_via_its_merged_pr":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        const pushRemote = join(f.root, "push.git"),
          publisher = join(f.root, "publisher");
        f.git(["init", "-q", "--bare", pushRemote]);
        f.git(["init", "-q", "-b", "feature", publisher]);
        f.git(
          [
            "-c",
            "user.name=Publisher",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-qm",
            "Published work",
          ],
          publisher,
        );
        const remoteTip = f.git(["rev-parse", "HEAD"], publisher);
        f.git(["push", pushRemote, "feature"], publisher);
        f.git(["remote", "set-url", "--push", "origin", pushRemote]);
        f.fakeMergedPrs();
        let result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "kept feature: origin/feature is not merged into main\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["rev-parse", "refs/heads/feature"]), tip);
        assert(existsSync(target));
        assert.equal(f.git(["rev-parse", "feature"], pushRemote), remoteTip);
        f.fakeMergedPrs([remoteTip]);
        result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "Deleted remote branch: origin/feature\nswept feature\n",
        );
        assert.equal(result.stderr, "");
        assert.equal(f.git(["branch", "--list", "feature"], pushRemote), "");
        f.assertBranchRemoved(target);
      }),
  "test_worktree.WorktreeContracts.test_sweep_reuses_pr_list_across_remote_tip_subshells":
    () => worktree((f) => {
      f.remote();
      const targets = [f.createLandWorktree("a"), f.create("b"), f.create("c")];
      const tips: string[] = [];
      for (const [index, branch] of ["a", "b", "c"].entries()) {
        const target = targets[index];
        writeFileSync(join(target, "remote-only"), branch);
        f.git(["add", "remote-only"], target);
        f.git(["commit", "-qm", `Remote ${branch}`], target);
        tips.push(f.git(["rev-parse", "HEAD"], target));
        f.git(["push", "origin", branch], target);
        f.git(["reset", "--hard", "HEAD^"], target);
        f.git(["commit", "--allow-empty", "-qm", `Local ${branch}`], target);
        f.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
      }
      f.fakeMergedPrs();
      shellScript(join(f.bin, "gh"), `echo "$*" >> "$WT_TEST_ROOT/gh-calls"\ncase " $* " in *' --head a '*) printf '%s\\n' ${shellQuote(tips[0])};; *) printf '%s\\t%s\\t%s\\n' b main ${shellQuote(tips[1])} c main ${shellQuote(tips[2])};; esac\n`);
      const result = f.runSweep(["--dry-run", "--delete-remote"]);
      assert(result.stdout.includes("would sweep a\n"));
      assert(result.stdout.includes("would sweep b\n"));
      assert(result.stdout.includes("would sweep c\n"));
      assert.equal(splitLines(read(join(f.root, "gh-calls"))).length, 2);
    }),
  "test_worktree.WorktreeContracts.test_sweep_reports_missing_gh_once_when_rechecking_remote_tips":
    () =>
      worktree((f) => {
        f.remote();
        const first = f.createLandWorktree("a"),
          second = f.create("b");
        for (const [branch, target] of [
          ["a", first],
          ["b", second],
        ]) {
          writeFileSync(
            join(target, "remote-only"),
            `Remote work on ${branch}`,
          );
          f.git(["add", "remote-only"], target);
          f.git(["commit", "-qm", `Remote-only commit on ${branch}`], target);
          f.git(["push", "origin", branch], target);
          f.git(["reset", "--hard", "HEAD^"], target);
          f.git(
            ["commit", "--allow-empty", "-qm", `Local work on ${branch}`],
            target,
          );
          f.git(["merge", "--no-ff", "-m", `Merge local ${branch}`, branch]);
        }
        f.usePathWithoutGh();
        const result = f.runSweep(["--delete-remote"]);
        assert.equal(
          result.stdout,
          "Note: gh not found; squash merges are not detected.\nkept a: origin/a is not merged into main\nkept b: origin/b is not merged into main\nNothing to sweep.\n",
        );
        assert.equal(result.stderr, "");
        assert(existsSync(first));
        assert(existsSync(second));
      }),
  "test_worktree.WorktreeContracts.test_sweep_stops_if_git_fails_to_read_the_branch_remote":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["merge", "--no-ff", "-m", "Merged feature", "feature"]);
        wrapGit(
          f,
          `case " $*" in *' --get branch.feature.remote') echo 'fake git failure' >&2; exit 128;; esac`,
        );
        const result = f.runSweep(["--delete-remote"], 1);
        assert.equal(result.stdout, "");
        assert.equal(
          result.stderr,
          "Sweep blocked: Git could not read branch configuration. Check the repository Git config.\n",
        );
        assert(statSync(target).isDirectory());
      }),
  "test_worktree.WorktreeContracts.test_failed_base_write_keeps_the_worktree_without_a_partial_record":
    () =>
      worktree((f) => {
        const branch = "feature/kept",
          target = join(f.repo, ".worktrees", branch),
          config = f.git(["config", "--local", "--list"]);
        wrapGit(
          f,
          `case " $* " in *' config '*' branch.feature/kept.quill-base '*) touch "$WT_TEST_ROOT/base-write-failed"; exit 1;; esac`,
        );
        const output = f.run(["create", "--branch", branch, "--from", "HEAD"], {
          ok: false,
        });
        assert(existsSync(join(f.root, "base-write-failed")));
        assert.equal(f.git(["config", "--local", "--list"]), config);
        assert.deepEqual(
          readdirSync(join(f.repo, ".git"))
            .filter((x) => x.startsWith("config"))
            .sort(),
          ["config"],
        );
        assert.equal(
          f.git(["symbolic-ref", "HEAD"], target),
          `refs/heads/${branch}`,
        );
        assert(
          output
            .split("\n")
            .includes(
              `Creation blocked: could not write the base record. Kept worktree ${target} on branch ${branch}. Check the repository Git config.`,
            ),
        );
      }),
  "test_worktree.WorktreeContracts.test_plain_removal_warns_and_continues_after_optional_git_read_failures":
    () =>
      worktree((f) => {
        f.remote();
        for (const [branch, command, warning, occurrences] of [
          [
            "feature/remote",
            "last_remote=yes",
            "Simulated remote listing failure\n",
            1,
          ],
          [
            "feature/rev-list",
            "has_rev_list=yes",
            "Simulated rev-list failure\n",
            1,
          ],
          ["feature/status", "has_status=yes", "Simulated status failure\n", 2],
        ] as const) {
          const target = f.create(branch);
          f.git(["push", "-qu", "origin", branch], target);
          const head = f.git(["rev-parse", branch]);
          wrapGit(
            f,
            `has_target=no; has_rev=no; has_count=no; has_status_arg=no; has_porcelain=no; last=\nfor arg do\n [ "$arg" = ${shellQuote(target)} ] && has_target=yes\n [ "$arg" = rev-list ] && has_rev=yes\n [ "$arg" = --count ] && has_count=yes\n [ "$arg" = status ] && has_status_arg=yes\n [ "$arg" = --porcelain=v1 ] && has_porcelain=yes\n last=$arg\ndone\nlast_remote=no; has_rev_list=no; has_status=no\n[ "$last" = remote ] && last_remote=yes\n[ "$has_rev" = yes ] && [ "$has_count" = yes ] && has_rev_list=yes\n[ "$has_status_arg" = yes ] && [ "$has_porcelain" = yes ] && has_status=yes\nif [ "$has_target" = yes ] && [ "$${command.split("=")[0]}" = yes ]; then printf %s ${shellQuote(warning)} >&2; exit 47; fi`,
          );
          const result = f.process(["remove", branch]);
          assert.equal(result.status, 0);
          assert.equal(
            result.stdout,
            `Removed worktree: ${target}\nPreserved local branch: ${branch}\nMain worktree: ${f.repo}\n`,
          );
          assert.equal(result.stderr, warning.repeat(occurrences));
          assert(!existsSync(target));
          assert.equal(f.git(["rev-parse", branch]), head);
        }
      }),
  "test_worktree.WorktreeContracts.test_plain_removal_preserves_worktree_after_removal_and_ignore_read_failures":
    () =>
      worktree((f) => {
        for (const [branch, mode, status, failure] of [
          [
            "feature/worktree-remove",
            "remove",
            48,
            "Simulated worktree removal failure\n",
          ],
          [
            "feature/ignored-files",
            "ignored",
            47,
            "Simulated ignored-file listing failure\n",
          ],
        ] as const) {
          const target = f.create(branch),
            head = f.git(["rev-parse", branch]);
          wrapGit(
            f,
            `has_target=no; has_worktree=no; has_remove=no; has_ls=no; has_ignored=no; previous=; last=\nfor arg do\n [ "$arg" = ${shellQuote(target)} ] && has_target=yes\n [ "$arg" = worktree ] && has_worktree=yes\n [ "$arg" = remove ] && has_remove=yes\n [ "$arg" = ls-files ] && has_ls=yes\n [ "$arg" = --ignored ] && has_ignored=yes\n previous=$last; last=$arg\ndone\nif [ ${shellQuote(mode)} = remove ] && [ "$has_worktree" = yes ] && [ "$has_remove" = yes ] && [ "$previous" = -- ] && [ "$last" = ${shellQuote(target)} ]; then printf %s ${shellQuote(failure)} >&2; exit ${status}; fi\nif [ ${shellQuote(mode)} = ignored ] && [ "$has_ls" = yes ] && [ "$has_ignored" = yes ] && [ "$has_target" = yes ]; then printf %s ${shellQuote(failure)} >&2; exit ${status}; fi`,
          );
          const result = f.process(["remove", branch]);
          assert.equal(result.status, status);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, failure);
          assert(statSync(target).isDirectory());
          assert.equal(f.git(["rev-parse", branch]), head);
        }
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_uses_its_own_fetch_when_another_fetch_runs":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree(),
          tip = f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        const tree = f.git(["rev-parse", "main^{tree}"]),
          other = f.git(["commit-tree", tree, "-p", "main", "-m", "Other"]);
        f.git(["push", "origin", `${other}:refs/heads/other`]);
        wrapGit(
          f,
          `if [ "$1" = -C ] && [ "$2" = ${shellQuote(f.repo)} ] && [ "$3" = fetch ]; then\n matched=no\n for arg do case "\${arg#+}" in refs/heads/main|refs/heads/main:*) matched=yes;; esac; done\n if [ "$matched" = yes ]; then\n  ${quotedGitPath()} "$@"; status=$?\n  if [ "$status" = 0 ]; then\n   for arg do case "\${arg#+}" in refs/heads/main:*) printf %s "\${arg#*:}" > "$WT_TEST_ROOT/pull-ref";; esac; done\n   ${quotedGitPath()} -C ${shellQuote(f.repo)} fetch -q origin refs/heads/other || exit $?\n   touch "$WT_TEST_ROOT/concurrent-fetch"\n  fi\n  exit "$status"\n fi\nfi`,
        );
        f.runSweep(["--pull"]);
        assert(existsSync(join(f.root, "concurrent-fetch")));
        assert.equal(f.git(["rev-parse", "main"]), tip);
        f.assertBranchRemoved(target);
        const ref = read(join(f.root, "pull-ref"));
        assert.notEqual(
          spawnSync(realGitPath(), ["show-ref", "--verify", "--quiet", ref], {
            cwd: f.repo,
          }).status,
          0,
        );
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_removes_temporary_ref_after_failed_merge":
    () =>
      worktree((f) => {
        f.remote();
        const target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"]);
        writeFileSync(join(f.repo, "file"), "uncommitted\n");
        wrapGit(
          f,
          `for arg do case "\${arg#+}" in refs/heads/main:refs/worktree/quill-pull/*) printf %s "\${arg#*:}" > "$WT_TEST_ROOT/pull-ref";; esac; done`,
        );
        f.runSweep(["--pull"], 1);
        const ref = read(join(f.root, "pull-ref"));
        assert.notEqual(
          spawnSync(realGitPath(), ["show-ref", "--verify", "--quiet", ref], {
            cwd: f.repo,
          }).status,
          0,
        );
      }),
  "test_worktree.WorktreeContracts.test_sweep_pull_does_not_remove_a_ref_reserved_by_another_invocation":
    () =>
      worktree((f) => {
        f.remote();
        wrapGit(
          f,
          `ref=; show=no; update=no; delete=no\nfor arg do\n case "$arg" in refs/worktree/quill-pull/*) [ -z "$ref" ] && ref=$arg;; show-ref) show=yes;; update-ref) update=yes;; -d) delete=yes;; esac\ndone\nif [ -n "$ref" ] && { [ "$show" = yes ] || { [ "$update" = yes ] && [ "$delete" = no ]; }; }; then\n printf %s "$ref" > "$WT_TEST_ROOT/raced-ref"\n ${quotedGitPath()} -C ${shellQuote(f.repo)} update-ref "$ref" HEAD || exit $?\n [ "$show" = yes ] && exit 1\nfi`,
        );
        const result = f.process(["sweep", "--pull"]);
        assert.notEqual(result.status, 0);
        const ref = read(join(f.root, "raced-ref"));
        assert.equal(f.git(["rev-parse", ref]), f.git(["rev-parse", "HEAD"]));
      }),
  "test_worktree.WorktreeContracts.test_sweep_lists_ignored_files_for_each_kept_branch":
    () =>
      worktree((f) => {
        const first = f.createLandWorktree("a"),
          second = f.create("b");
        for (const [branch, target] of [
          ["a", first],
          ["b", second],
        ]) {
          f.git(
            ["commit", "--allow-empty", "-qm", `Work on ${branch}`],
            target,
          );
          f.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
        }
        const exclude = f.git([
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "info/exclude",
        ]);
        appendFileSync(exclude, "\ncache a\ncache b\n");
        writeFileSync(join(first, "cache a"), "first");
        writeFileSync(join(second, "cache b"), "second");

        const kept = f.runSweep();
        assert.equal(
          kept.stdout,
          "kept a: ignored files (pass --discard-ignored)\nkept b: ignored files (pass --discard-ignored)\nNothing to sweep.\n",
        );
        assert.equal(
          kept.stderr,
          "Ignored files in a:\n  cache a\nIgnored files in b:\n  cache b\n",
        );
        assert.equal(read(join(first, "cache a")), "first");
        assert.equal(read(join(second, "cache b")), "second");

        const removed = f.runSweep(["--discard-ignored"]);
        assert.equal(
          removed.stdout,
          "Discarding ignored: 1 files in cache a\nswept a\nDiscarding ignored: 1 files in cache b\nswept b\n",
        );
        assert.equal(removed.stderr, "");
        f.assertBranchRemoved(first, "a");
        f.assertBranchRemoved(second, "b");
      }),
  "test_worktree.WorktreeContracts.test_sweep_dry_run_fetches_once_without_changing_refs_or_ignored_files":
    () =>
      worktree((f) => {
        const remote = f.remote(),
          target = f.createLandWorktree();
        f.commitWorktreeChange(target);
        f.git(["push", "origin", "feature:main"], target);
        f.git(["push", "origin", "feature"], target);
        f.git([
          "update-ref",
          "refs/remotes/origin/main",
          f.git(["rev-parse", "main"]),
        ]);
        f.git(["update-ref", "-d", "refs/remotes/origin/feature"]);
        const exclude = f.git([
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "info/exclude",
        ]);
        appendFileSync(exclude, "\ncache\n");
        writeFileSync(join(target, "cache"), "preserve until retirement");
        const refs = f.git(["show-ref"]),
          config = f.git(["config", "--local", "--list"]),
          remoteBefore = f.git(["show-ref"], remote);
        shellScript(
          join(remote, "hooks/pre-receive"),
          'touch "$WT_TEST_ROOT/remote-write"\n',
        );
        wrapGit(
          f,
          `for arg do [ "$arg" = fetch ] && printf 'fetch\\n' >> "$WT_TEST_ROOT/fetches"; done`,
        );
        const blocked = f.runSweep(["--dry-run", "--delete-remote"]);
        assert.equal(
          blocked.stdout,
          "kept feature: ignored files (pass --discard-ignored)\nNothing to sweep.\n",
        );
        const preview = f.runSweep([
          "--dry-run",
          "--delete-remote",
          "--discard-ignored",
        ]);
        assert.equal(
          preview.stdout,
          "Would delete remote branch: origin/feature\nwould sweep feature\n",
        );
        assert.equal(preview.stderr, "");
        assert.equal(read(join(target, "cache")), "preserve until retirement");
        assert.equal(f.git(["show-ref"]), refs);
        assert.equal(f.git(["config", "--local", "--list"]), config);
        assert.equal(f.git(["show-ref"], remote), remoteBefore);
        assert(!existsSync(join(f.root, "remote-write")));
        assert.equal(read(join(f.root, "fetches")), "fetch\nfetch\n");
        const removed = f.runSweep(["--delete-remote", "--discard-ignored"]);
        assert(
          removed.stdout.includes("Discarding ignored: 1 files in cache\n"),
        );
        assert(
          removed.stdout.includes("Deleted remote branch: origin/feature\n"),
        );
        assert(removed.stdout.endsWith("swept feature\n"), removed.stdout);
        f.assertBranchRemoved(target);
        assert(!f.git(["show-ref"], remote).includes("refs/heads/feature"));
        assert(existsSync(join(f.root, "remote-write")));
        assert.equal(read(join(f.root, "fetches")), "fetch\nfetch\nfetch\n");
      }),
};

export const cases = Object.fromEntries(
  Object.entries(unorderedCases).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  ),
);

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--fake-gh") {
    const root = process.env.WT_TEST_ROOT!;
    const argv = args.slice(1);
    if (argv.join("\0") === ["repo", "set-default", "--view"].join("\0"))
      process.exit(0);
    assert.deepEqual(argv.slice(0, 2), ["pr", "list"]);
    const { tips, base, branch } = JSON.parse(
      read(join(root, "merged-prs")),
    ) as { tips: string[]; base: string; branch: string };
    for (const [flag, value] of [
      ["--base", base],
      ["--state", "merged"],
    ]) {
      const index = argv.indexOf(flag);
      assert(index >= 0);
      assert.equal(argv[index + 1], value);
    }
    writeFileSync(join(root, "gh-called"), "");
    const headIndex = argv.indexOf("--head");
    if (headIndex >= 0) {
      assert.equal(argv[headIndex + 1], branch);
      console.log(tips.join("\n"));
    } else {
      console.log(tips.map((tip) => `${branch}\t${base}\t${tip}`).join("\n"));
    }
  } else if (args[0] === "--fake-ssh") {
    const command = args.at(-1)!.split(" ")[0];
    const result = spawnSync(
      command,
      [read(join(process.env.WT_TEST_ROOT!, "ssh-url"))],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  } else if (args[0] === "--fake-fzf") {
    const root = process.env.WT_TEST_ROOT!;
    assert(!process.env.FZF_DEFAULT_OPTS);
    const options = splitLines(await Bun.stdin.text());
    appendFileSync(
      join(root, "previews"),
      read(process.env.QUILL_WORKTREE_PREVIEW!),
    );
    const actions = splitLines(read(join(root, "actions")));
    const action = actions.shift()!;
    writeFileSync(join(root, "actions"), actions.join("\n"));
    if (action === "esc") console.log("esc\n");
    else {
      assert(options.includes(action));
      console.log("\n" + action);
    }
  } else if (args.length === 1 && args[0] === "--list-cases")
    console.log(Object.keys(cases).join("\n"));
  else {
    assert(
      args.length === 0 ||
        (args.length === 2 && args[0] === "--case" && Object.hasOwn(cases, args[1])),
      "Unknown arguments or case",
    );
    for (const name of args.length ? [args[1]] : Object.keys(cases)) {
      try {
        await cases[name]();
      } catch (error) {
        if (!(error instanceof CaseSkipped)) throw error;
        console.error(`SKIP ${name}: ${error.message}`);
        if (args.length) process.exitCode = 77;
      }
    }
  }
}
