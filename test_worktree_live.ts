/** Opt-in live AI smoke tests. No GitHub writes; temporary local remotes only.
 *
 * --checkout also creates and removes one AI-named worktree in this checkout.
 * The checkout's .gitignore update remains visible. Only smoke-owned branches are removed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";

const ROOT = realpathSync(import.meta.dir);
let liveConfigHome: string;

function resolveExisting(path: string): string {
  try { return realpathSync(path); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    return join(resolveExisting(dirname(path)), basename(path));
  }
}

function run(args: string[], cwd: string, ok = true, timeout = 30_000, env = process.env): string {
  const result = spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8", timeout, env, maxBuffer: Infinity });
  if (result.error) throw result.error;
  assert.equal(result.status === 0, ok, `Unexpected exit ${result.status}: ${args}\n${result.stdout}${result.stderr}`);
  const stderr = result.stderr.trim();
  return result.stdout.trim() + (stderr ? `\n${stderr}` : "");
}

function git(repo: string, ...args: string[]): string {
  return run(["git", ...args], repo).split("\n", 1)[0];
}

type Record = { path: string; branch?: string };
function inventory(repo: string): Map<string, Record> {
  const result = spawnSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: Infinity });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const records = new Map<string, Record>();
  let record: Record | undefined;
  for (const value of result.stdout.split("\0")) {
    if (value.startsWith("worktree ")) {
      if (record) records.set(record.path, record);
      record = { path: resolveExisting(value.slice(9)) };
    } else if (value.startsWith("branch ") && record) record.branch = value.slice(7);
  }
  if (record) records.set(record.path, record);
  return records;
}

function quill(repo: string, args: string[], ok = true): string {
  return run([join(ROOT, "quill"), "worktree", ...args, "--repo", repo], ROOT, ok, 240_000,
    { ...process.env, XDG_CONFIG_HOME: liveConfigHome });
}

function createLive(repo: string, fromHead = true): [string, string, string] {
  const before = inventory(repo);
  const branches = new Set(run(["git", "for-each-ref", "--format=%(refname)", "refs/heads"], repo).split("\n"));
  const nonce = randomUUID().replaceAll("-", "").slice(0, 10);
  const intent = "Create a disposable smoke-test worktree for checking Quillmit safety. " +
    `Include the identifier ${nonce} in the topic. There is no existing worktree for this test.`;
  console.log("Calling the configured AI provider for a worktree proposal...");
  const started = Date.now();
  const output = quill(repo, ["create", intent, ...(fromHead ? ["--from", "HEAD"] : []), "--no-preview"]);
  for (const directory of [join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "quill"), join(tmpdir(), "quill")]) {
    const log = join(directory, "last.log");
    if (existsSync(log) && statSync(log).isFile() && statSync(log).mtimeMs >= started) {
      const models = readFileSync(log, "utf8").split(/\r?\n/).filter((line) => line.startsWith("model: "));
      if (models.length) console.log("Observed provider " + [...new Set(models)].join("; "));
      break;
    }
  }
  const added = [...inventory(repo)].filter(([path]) => !before.has(path)).map(([, record]) => record);
  assert.equal(added.length, 1, "Expected exactly one new worktree");
  const { path: target, branch: branchRef = "" } = added[0];
  assert(branchRef.startsWith("refs/heads/") && !branches.has(branchRef));
  const destination = relative(join(realpathSync(repo), ".worktrees"), target);
  assert(destination !== ".." && !destination.startsWith(`..${sep}`) && !destination.startsWith(sep), "Unexpected destination");
  assert.equal(git(target, "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD"));
  assert.equal(git(target, "rev-parse", "--path-format=absolute", "--git-common-dir"), git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  console.log(output);
  return [target, branchRef.slice("refs/heads/".length), git(target, "rev-parse", "HEAD")];
}

function checkBlock(repo: string, target: string, expected: string): void {
  const output = quill(repo, ["remove", target], false);
  assert(output.includes(expected), output);
  assert(existsSync(target), "A blocked removal deleted the worktree");
}

function safetyCases(repo: string, target: string, branch: string): void {
  quill(repo, ["list"]);
  checkBlock(repo, repo, "main worktree");
  for (const kind of ["unstaged", "staged", "untracked", "ignored"]) {
    if (kind === "unstaged" || kind === "staged") {
      writeFileSync(join(target, "file"), "pending");
      if (kind === "staged") git(target, "add", "file");
    } else if (kind === "untracked") writeFileSync(join(target, "new-file"), "new");
    else {
      writeFileSync(join(repo, ".git/info/exclude"), "secret.env\n");
      writeFileSync(join(target, "secret.env"), "synthetic smoke secret");
    }
    checkBlock(repo, target, kind === "ignored" ? "ignored files" : "changes exist");
    git(target, "restore", "--staged", "--worktree", "file");
    rmSync(join(target, "new-file"), { force: true });
    rmSync(join(target, "secret.env"), { force: true });
  }
  git(repo, "worktree", "lock", target);
  checkBlock(repo, target, "locked");
  git(repo, "worktree", "unlock", target);
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) {
    const marker = git(target, "rev-parse", "--path-format=absolute", "--git-path", name);
    if (name.startsWith("rebase")) mkdirSync(marker);
    else writeFileSync(marker, git(target, "rev-parse", "HEAD") + "\n");
    checkBlock(repo, target, "operation is in progress");
    if (name.startsWith("rebase")) rmdirSync(marker);
    else unlinkSync(marker);
  }
  // Local-only removal retains branch history, including an unpushed local commit.
  writeFileSync(join(target, "file"), "local committed work");
  git(target, "commit", "-qam", "Live smoke local change");
  const localHead = git(target, "rev-parse", "HEAD");
  quill(repo, ["remove", target]);
  assert(!existsSync(target) && git(repo, "rev-parse", branch) === localHead);
  git(repo, "worktree", "add", target, branch);
  const remoteDir = mkdtempSync(join(tmpdir(), "quill-smoke-remote-"));
  try {
    const remote = join(remoteDir, "remote.git");
    git(repo, "init", "-q", "--bare", remote);
    git(repo, "remote", "add", "smoke", remote);
    checkBlock(repo, target, "no remote upstream");
    git(target, "push", "-qu", "smoke", branch);
    writeFileSync(join(target, "file"), "unpushed local work");
    git(target, "commit", "-qam", "Live smoke unpushed change");
    checkBlock(repo, target, "unpushed commits");
    git(target, "push", "-q");
    git(repo, "remote", "set-url", "smoke", join(remoteDir, "unavailable"));
    checkBlock(repo, target, "could not be verified");
    git(repo, "remote", "set-url", "smoke", remote);
    const head = git(target, "rev-parse", "HEAD");
    quill(repo, ["remove", target]);
    assert(!existsSync(target) && git(repo, "rev-parse", branch) === head);
  } finally {
    rmSync(remoteDir, { recursive: true, force: true });
  }
  console.log("PASS: live AI creation, linking, list, local removal, dirty/ignored/locked/operation guards, upstream, push and fetch guards");
}

function isolated(): void {
  const directory = mkdtempSync(join(tmpdir(), "quill-live-"));
  try {
    const repo = join(realpathSync(directory), "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "Quillmit Smoke");
    git(repo, "config", "user.email", "smoke@example.invalid");
    writeFileSync(join(repo, "file"), "initial\n");
    git(repo, "add", "file");
    git(repo, "commit", "-qm", "Initial smoke fixture");
    const remote = join(directory, "default.git");
    git(repo, "init", "-q", "--bare", remote);
    git(remote, "symbolic-ref", "HEAD", "refs/heads/main");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-qu", "origin", "main");
    const [target, branch] = createLive(repo, false);
    git(repo, "remote", "remove", "origin");
    safetyCases(repo, target, branch);
    // The whole temporary repository is smoke-owned, including its branch history.
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function checkout(): void {
  const repo = ROOT;
  const before = inventory(repo);
  assert.equal(before.keys().next().value, repo, "Run checkout smoke only from the main checkout");
  const [target, branch, originalHead] = createLive(repo);
  try {
    const output = quill(repo, ["list"]);
    assert(output.includes(target));
    checkBlock(repo, repo, "main worktree");
    if (git(repo, "remote")) checkBlock(repo, target, "no remote upstream");
    console.log("PASS: live creation and removal guards in the project checkout");
  } finally {
    // Cleanup is limited to the exact branch/worktree created above. No force.
    assert.equal(git(target, "rev-parse", "HEAD"), originalHead, "Smoke branch changed; preserve it for inspection");
    assert(!git(target, "status", "--porcelain", "--untracked-files=all"));
    assert(!git(target, "ls-files", "--others", "--ignored", "--exclude-standard"));
    assert.equal(git(repo, "rev-parse", branch), originalHead);
    git(repo, "worktree", "remove", target);
    git(repo, "branch", "-d", branch);
    console.log("Removed the smoke worktree and branch. The .gitignore rule remains.");
  }
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`usage: test_worktree_live.ts [-h] [--checkout]\n\nOpt-in live AI smoke tests. No GitHub writes; temporary local remotes only.\n\n--checkout also creates and removes one AI-named worktree in this checkout. The checkout's .gitignore update remains visible. Only smoke-owned branches are removed.\n\noptions:\n  -h, --help  show this help message and exit\n  --checkout  also smoke-test this checkout; leaves its .gitignore rule`);
} else if (args.some((arg) => arg !== "--checkout")) {
  console.error(`usage: test_worktree_live.ts [-h] [--checkout]\ntest_worktree_live.ts: error: unrecognized arguments: ${args.filter((arg) => arg !== "--checkout").join(" ")}`);
  process.exitCode = 2;
} else {
  const directory = mkdtempSync(join(tmpdir(), "quill-live-config-"));
  try {
    liveConfigHome = directory;
    const personalConfig = join(directory, "quillmit/quill.config");
    mkdirSync(dirname(personalConfig), { recursive: true });
    copyFileSync(join(ROOT, "quill.config"), personalConfig);
    isolated();
    if (args.includes("--checkout")) checkout();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
