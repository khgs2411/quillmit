import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const BYTES_PER_TOKEN = 4;
export const PER_CALL_TOKENS = 50;

const quillPath = join(import.meta.dir, "..", "quill");
const fixturePath = "/tmp/quill-cost";
const branch = "feature/task";
const target = `.worktrees/${branch}`;

type Call = { command: string; stdout: string; stderr: string };
export type Route = { calls: Call[]; written?: string; providerTokens?: number };
type Budget = { quill: number; baseline: number; knownLoss?: number };

export function estimateTokens(text: string) {
  return Buffer.byteLength(text, "utf8") / BYTES_PER_TOKEN;
}

export function routeTexts(route: Route) {
  // The output of git diff/log already includes what the agent reads.
  return [...route.calls.flatMap(call => [call.command, call.stdout + call.stderr]), route.written ?? ""];
}

export function measureRoute(route: Route, count = estimateTokens) {
  const textTokens = routeTexts(route).reduce((sum, value) => sum + count(value), 0);
  return Math.ceil(textTokens + route.calls.length * PER_CALL_TOKENS);
}

export function budgetMessages(id: string, quill: number, baseline: number, budget: Budget) {
  const failures: string[] = [];
  const notes: string[] = [];
  if (quill > budget.quill) failures.push(`${id} costs ${quill} tokens, budget ${budget.quill}`);
  if (quill >= baseline && !(Number.isInteger(budget.knownLoss) && budget.knownLoss! > 0)) {
    failures.push(`${id} costs ${quill} tokens, baseline ${baseline}: not cheaper`);
  }
  if (quill < budget.quill) notes.push(`${id} now ${quill} tokens, budget ${budget.quill}: lower the budget`);
  return { failures, notes };
}

function shellWord(value: string) {
  return /^[\w./:=@,^+%-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function execute(command: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const executable = command[0] === "quill" ? quillPath : command[0];
  const result = spawnSync(executable, command.slice(1), {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command.map(shellWord).join(" ")} exited ${result.status ?? result.signal}\n${result.stdout}${result.stderr}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

type Context = {
  repo: string;
  start: string;
  run: (...command: string[]) => string;
  git: (...args: string[]) => string;
};
type Scenario = {
  id: string;
  job: string;
  prepare?: (context: Context) => void;
  quill: (context: Context) => void;
  baseline: (context: Context) => void;
};

function setup(repo: string, root: string, git: Context["git"]) {
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "/.worktrees/\n");
  writeFileSync(join(repo, "file"), "base\n");
  git("add", ".");
  git("commit", "-qm", "Initial");
  const remote = join(root, "remote.git");
  git("init", "-q", "--bare", "-b", "main", remote);
  git("remote", "add", "origin", remote);
  git("push", "-qu", "origin", "main");
  return git("rev-parse", "HEAD").trim();
}

function worktree({ git, start }: Context) {
  git("worktree", "add", "--no-track", "-b", branch, target, "main");
  git("config", `branch.${branch}.quill-base`, "main");
  git("config", `branch.${branch}.quill-start`, start);
}

function workerChange(context: Context) {
  worktree(context);
  writeFileSync(join(context.repo, target, "file"), "worker change\n");
  context.git("-C", target, "commit", "-qam", "Worker change");
}

export const scenarios: Scenario[] = [
  {
    id: "C5",
    job: "Create a task worktree",
    quill: ({ run }) => { run("quill", "worktree", "create", "--branch", branch, "--from", "main", "--no-preview"); },
    baseline: context => worktree({ ...context, git: (...args) => context.run("git", ...args) }),
  },
  {
    id: "C6",
    job: "List worktrees and their state",
    prepare: context => {
      worktree(context);
      writeFileSync(join(context.repo, target, "file"), "pending change\n");
    },
    quill: ({ run }) => { run("quill", "worktree", "list"); },
    baseline: ({ run }) => {
      for (const line of run("git", "worktree", "list").trimEnd().split("\n")) {
        const path = line.match(/^(.+?)\s+[0-9a-f]+\s/)?.[1];
        if (!path) throw new Error(`Cannot read worktree path: ${line}`);
        run("git", "-C", path, "status", "-sb");
      }
    },
  },
  {
    id: "C7",
    job: "Retire merged worktrees after a pull",
    prepare: context => {
      workerChange(context);
      context.git("push", "-q", "origin", branch);
      // The remote has the merge while main still needs to pull it.
      context.git("push", "-q", "origin", `${branch}:main`);
    },
    quill: ({ run }) => { run("quill", "worktree", "sweep", "--pull", "--delete-remote"); },
    baseline: ({ run }) => {
      run("git", "pull", "--ff-only");
      run("git", "merge-base", "--is-ancestor", branch, "HEAD");
      run("git", "worktree", "remove", target);
      run("git", "branch", "-d", branch);
      run("git", "push", "origin", "--delete", branch);
    },
  },
  {
    id: "C8",
    job: "Land a worker branch with verification",
    prepare: workerChange,
    quill: ({ run }) => { run("quill", "worktree", "land", branch, "--verify", "test -f file"); },
    baseline: ({ run }) => {
      run("git", "merge", "--no-ff", "--no-edit", branch);
      run("test", "-f", "file");
      run("git", "worktree", "remove", target);
      run("git", "branch", "-d", branch);
    },
  },
];

function runRoute(scenario: Scenario, side: "quill" | "baseline"): Route {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "quill-cost-")));
  try {
    const repo = join(root, "repo");
    const bin = join(root, "bin");
    mkdirSync(repo);
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' 'Unexpected gh call in offline cost scenario' >&2\nexit 1\n", { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0", GIT_ALLOW_PROTOCOL: "file",
      GIT_AUTHOR_NAME: "Cost Fixture", GIT_COMMITTER_NAME: "Cost Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: "2026-12-11T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-11T00:00:00Z",
      XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    };
    const git = (...args: string[]) => execute(["git", ...args], repo, env).stdout;
    const start = setup(repo, root, git);
    const calls: Call[] = [];
    // The machine's temporary directory name is irrelevant to the fixture's cost.
    const stable = (value: string) => value.replaceAll(root, fixturePath);
    const run = (...command: string[]) => {
      const { stdout, stderr } = execute(command, repo, env);
      calls.push({ command: command.map(arg => shellWord(stable(arg))).join(" "), stdout: stable(stdout), stderr: stable(stderr) });
      return stdout;
    };
    const context = { repo, start, run, git };
    scenario.prepare?.(context);
    scenario[side](context);
    return { calls };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function runScenario(scenario: Scenario) {
  return { quill: runRoute(scenario, "quill"), baseline: runRoute(scenario, "baseline") };
}
