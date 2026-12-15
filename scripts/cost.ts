import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureDirectory, ghFixturePath, ghProxy, readGhFixture, type GhFixture } from "./cost-gh";
import { installTuiFake } from "../test_tui_fixtures";

export const BYTES_PER_TOKEN = 2.2;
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

export function execute(command: string[], cwd: string, env: NodeJS.ProcessEnv, input?: string) {
  const executable = command[0] === "quill" ? quillPath : command[0];
  const result = spawnSync(executable, command.slice(1), {
    cwd, env, encoding: "utf8", maxBuffer: Infinity, input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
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
  issue: number;
  repository: string;
  parents: number[];
  sibling: number;
  draft: string;
};
type Scenario = {
  id: string;
  job: string;
  live?: boolean;
  gh?: boolean;
  providerDraft?: string;
  prepare?: (context: Context) => void;
  quill: (context: Context) => void;
  baseline: (context: Context) => void;
};

type LinkedIssue = { id: string; number: number; url: string; state: string };
type IssueConnection = { nodes: LinkedIssue[]; totalCount: number };
type Issue = { number: number; state: string; subIssues: IssueConnection; blockedBy: IssueConnection };
const treeFields = "number,title,state,subIssues,blockedBy";

function readIssueTree(context: Context) {
  const read = (ref: number | string): Issue =>
    JSON.parse(context.run("gh", "issue", "view", String(ref), "--json", treeFields));
  const readChild = (child: LinkedIssue) => {
    const repository = new URL(child.url).pathname.split("/").slice(1, 3).join("/");
    return { ...read(repository === context.repository ? child.number : child.url), id: child.id };
  };
  const root = read(context.issue);
  const children = root.state === "OPEN" ? root.subIssues.nodes.filter(child => child.state === "OPEN").map(readChild) : [];
  const groups = children.map(child => ({
    parent: child,
    children: child.subIssues.nodes.filter(child => child.state === "OPEN").map(readChild),
  }));
  return { root, groups };
}

function readClaims(context: Context) {
  const { root, groups } = readIssueTree(context);
  const eligible = (issue: Issue) => issue.state === "OPEN" &&
    issue.blockedBy.totalCount === issue.blockedBy.nodes.length &&
    issue.blockedBy.nodes.every(blocker => blocker.state !== "OPEN");
  if (!eligible(root)) return;
  // The tree view stops at the second level, where every candidate is a leaf.
  const candidates = groups.filter(({ parent }) => eligible(parent)).flatMap(({ parent, children }) =>
    parent.subIssues.totalCount ? children.filter(eligible) : [parent]);
  if (!candidates.length) return;
  const ids = JSON.stringify(candidates.map(issue => issue.id));
  // gh issue view has no linkedBranches field. Batch all claims in the same read.
  context.run("gh", "api", "graphql", "-f",
    `query=query { nodes(ids:${ids}) { ... on Issue { assignees(first:1) { nodes { login } } linkedBranches(first:1) { nodes { ref { name repository { nameWithOwner } } } } closedByPullRequestsReferences(first:1,includeClosedPrs:false) { nodes { number repository { nameWithOwner } } } } } }`);
}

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

function stageDeliveryConfig({ repo, git }: Context) {
  writeFileSync(join(repo, "delivery.conf"), [
    "# Retry failed deliveries while the worker still owns the job.",
    "delivery.retry.max_attempts=5",
    "delivery.retry.initial_delay_ms=200",
    "delivery.retry.max_delay_ms=2000",
    "delivery.retry.max_elapsed_ms=10000",
    "",
  ].join("\n"));
  git("add", "delivery.conf");
}

export const scenarios: Scenario[] = [
  {
    id: "C1",
    job: "Read a two-level issue tree",
    live: true,
    gh: true,
    quill: ({ run, issue }) => { run("quill", "issue", "tree", String(issue)); },
    baseline: readIssueTree,
  },
  {
    id: "C2",
    job: "List ready issues and claims",
    live: true,
    gh: true,
    quill: ({ run, issue }) => { run("quill", "issue", "tree", String(issue), "--ready"); },
    baseline: readClaims,
  },
  {
    id: "C3",
    job: "Close an issue and finished parents",
    gh: true,
    quill: ({ run, issue }) => { run("quill", "issue", "close", String(issue), "--cascade"); },
    baseline: ({ run, issue, parents }) => {
      run("gh", "issue", "close", String(issue));
      for (const parent of parents) {
        const { subIssues }: Issue = JSON.parse(run("gh", "issue", "view", String(parent), "--json", "subIssues"));
        if (subIssues.totalCount !== subIssues.nodes.length || subIssues.nodes.some(child => child.state === "OPEN")) break;
        run("gh", "issue", "close", String(parent));
      }
    },
  },
  {
    id: "C4",
    job: "Move a sub-issue after a sibling",
    gh: true,
    quill: ({ run, issue, sibling }) => { run("quill", "issue", "move", String(issue), "--after", String(sibling)); },
    baseline: ({ run, issue, sibling, parents }) => {
      const id = (number: number): string => JSON.parse(run("gh", "issue", "view", String(number), "--json", "id")).id;
      run("gh", "api", "graphql", "-f",
        "query=mutation($parent:ID!,$child:ID!,$sibling:ID!){reprioritizeSubIssue(input:{issueId:$parent,subIssueId:$child,afterId:$sibling}){issue{id}}}",
        "-f", `child=${id(issue)}`, "-f", `sibling=${id(sibling)}`, "-f", `parent=${id(parents[0])}`);
    },
  },
  {
    id: "C5",
    job: "Create a task worktree",
    quill: ({ run }) => { run("quill", "worktree", "create", "--branch", branch, "--from", "main", "--no-preview"); },
    baseline: context => worktree({ ...context, git: (...args) => context.run("git", ...args) }),
  },
  {
    id: "C6",
    job: "List worktrees and their state",
    live: true,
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
  {
    id: "C9",
    job: "Commit staged changes",
    providerDraft: "commit.txt",
    prepare: stageDeliveryConfig,
    quill: ({ run }) => { run("quill", "-c"); },
    baseline: ({ run, draft }) => {
      run("git", "diff", "--staged");
      run("git", "commit", "-m", draft.trimEnd());
    },
  },
  {
    id: "C10",
    job: "Open a pull request",
    gh: true,
    providerDraft: "pr.txt",
    prepare: context => {
      context.git("switch", "-qc", branch);
      stageDeliveryConfig(context);
      context.git("commit", "-qm", "Set delivery retry limits");
      context.git("push", "-qu", "origin", branch);
    },
    quill: ({ run }) => { run("quill", "pr", "--base", "main", "--no-preview"); },
    baseline: ({ run, draft }) => {
      const [title, ...body] = draft.trimEnd().split("\n\n");
      run("git", "log", "--oneline", "main..HEAD");
      run("git", "diff", "main...HEAD");
      run("gh", "pr", "create", "--base", "main", "--assignee", "@me", "--title", title, "--body", body.join("\n\n"));
    },
  },
];

type Live = { repo: string; issue: number; repository: string; gh: string };

function providerUsage(path: string) {
  const calls = readFileSync(path, "utf8").trimEnd().split("\n");
  const tokens = calls.reduce((total, line) => {
    const { prompt, response }: { prompt: string; response: string } = JSON.parse(line);
    return total + estimateTokens(prompt) + estimateTokens(response);
  }, 0);
  return Math.ceil(tokens);
}

function runRoute(scenario: Scenario, side: "quill" | "baseline", fixture?: GhFixture, live?: Live) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "quill-cost-")));
  try {
    const repo = live?.repo ?? join(root, "repo");
    const bin = join(root, "bin");
    if (!live) mkdirSync(repo);
    mkdirSync(bin);
    const proxy = ghProxy(bin, root, fixture?.[side], scenario.gh ? live?.gh : undefined);
    const draftPath = scenario.providerDraft && join(fixtureDirectory, scenario.providerDraft);
    const usage = join(root, "provider.jsonl");
    if (draftPath && side === "quill") {
      installTuiFake(bin, "codex");
      const config = join(root, "config", "quillmit");
      mkdirSync(config, { recursive: true });
      writeFileSync(join(config, "quill.config"), "DEFAULT_PROVIDER=codex\nCODEX_FALLBACK_MODEL=\n");
      if (!scenario.gh) writeFileSync(join(root, "proposal"), readFileSync(draftPath));
    }
    const isolated = {
      LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0", GIT_ALLOW_PROTOCOL: "file",
      GIT_AUTHOR_NAME: "Cost Fixture", GIT_COMMITTER_NAME: "Cost Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: "2026-12-11T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-11T00:00:00Z",
      XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    };
    // A caller's Git directory, index, template, or config overrides must not leak into a fixture.
    const environment = live ? process.env : Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    );
    const env = {
      ...environment, ...(!live && isolated), ...proxy.env,
      PATH: `${bin}:${process.env.PATH}`, GH_PROMPT_DISABLED: "1",
      GH_REPO: fixture?.repository, GIT_OPTIONAL_LOCKS: "0",
      ...(draftPath && {
        FLOW_ROOT: root, TUI_FIXTURE_SCRIPT: join(import.meta.dir, "..", "test_tui_fixtures.ts"),
        TUI_FIXTURE_KIND: scenario.gh ? "pr" : "worktree", TUI_FIXTURE_DRAFT: draftPath,
        TUI_FIXTURE_USAGE: usage, TMPDIR: root,
      }),
    };
    const git = (...args: string[]) => execute(["git", ...args], repo, env).stdout;
    const start = live ? "" : setup(repo, root, git);
    const calls: Call[] = [];
    // The machine's temporary directory name is irrelevant to the fixture's cost.
    const stable = (value: string) => live ? value : value.replaceAll(root, fixturePath);
    // Keep the full status prefix at the one-digit hour width used by the budgets.
    const output = (value: string) => side === "quill" && !live
      ? stable(value).replace(/^(\[\d{2}\/\d{2}\/\d{4} 1)[012](:\d{2}:\d{2} [AP]M\]:)/gm, "$1$2")
      : stable(value);
    const run = (...command: string[]) => {
      const { stdout, stderr } = execute(command, repo, env);
      calls.push({ command: command.map(arg => shellWord(stable(arg))).join(" "), stdout: output(stdout), stderr: output(stderr) });
      return stdout;
    };
    const context = {
      repo, start, run, git,
      issue: live?.issue ?? fixture?.issue ?? 0,
      repository: live?.repository ?? fixture?.repository ?? "",
      parents: fixture?.parents ?? [],
      sibling: fixture?.sibling ?? 0,
      draft: draftPath ? readFileSync(draftPath, "utf8") : "",
    };
    if (!live) scenario.prepare?.(context);
    scenario[side](context);
    const gh = proxy.calls();
    if (fixture && gh.length !== fixture[side].length) {
      throw new Error(`${scenario.id} ${side} used ${gh.length} of ${fixture[side].length} recorded gh calls`);
    }
    const route: Route = { calls };
    if (draftPath) {
      if (side === "quill") route.providerTokens = providerUsage(usage);
      else route.written = context.draft.trimEnd();
    }
    return { route, gh };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function runScenario(scenario: Scenario, live?: Live) {
  const current = scenario.live ? live : undefined;
  const fixture = scenario.gh && !current ? readGhFixture(scenario.id) : undefined;
  const quill = runRoute(scenario, "quill", fixture, current);
  const baseline = runRoute(scenario, "baseline", fixture, current);
  return {
    quill: quill.route, baseline: baseline.route,
    ghCalls: { quill: quill.gh.length, baseline: baseline.gh.length },
    recording: current && scenario.gh ? {
      issue: current.issue, repository: current.repository, quill: quill.gh, baseline: baseline.gh,
    } satisfies GhFixture : undefined,
  };
}

export function writeGhRecording(id: string, recording: GhFixture) {
  const path = ghFixturePath(id);
  writeFileSync(path, JSON.stringify(recording, null, 2) + "\n");
  return path;
}
