/** Real terminal smoke tests. Run scripts/setup-deps before this suite. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Fixture } from "./test_tui_fixtures";
import { copyFixtureExecutable } from "./test_fixtures/executable";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
class TerminalSession {
  fixture: Fixture;
  process: ReturnType<typeof Bun.spawn>;
  output = Buffer.alloc(0);
  constructor(kind: "pr" | "worktree", configure?: (fixture: Fixture) => void) {
    this.fixture = new Fixture(kind);
    try {
      const dependency = join(import.meta.dir, ".deps/fzf/fzf");
      assert(existsSync(dependency), "Run ./scripts/setup-deps first");
      copyFixtureExecutable(dependency, join(this.fixture.package, ".deps/fzf/fzf"));
      configure?.(this.fixture);
      const args = kind === "pr" ? ["pr", this.fixture.repo] :
        ["worktree", "create", "fix retry behavior", "--from", "HEAD", "--repo", this.fixture.repo];
      this.process = Bun.spawn([join(this.fixture.package, "quill"), ...args], {
        cwd: this.fixture.root,
        env: { ...this.fixture.env, TERM: "xterm-256color", FZF_DEFAULT_OPTS: "--filter=stable --bind=start:accept" },
        terminal: { cols: 120, rows: 40, data: (term, data) => {
          const chunk = Buffer.from(data);
          this.output = Buffer.concat([this.output, chunk]);
          if (chunk.includes("\x1b[6n")) term.write("\x1b[1;1R");
        } },
      });
    } catch (error) { this.fixture.cleanup(); throw error; }
  }
  async waitText(text: string) {
    const deadline = performance.now() + 15000;
    while (!this.output.includes(text)) {
      assert(performance.now() < deadline, this.output.toString());
      assert(this.process.exitCode === null, "Terminal closed: " + this.output.toString());
      await sleep(100);
    }
    this.output = Buffer.alloc(0);
  }
  send(keys: string) { this.process.terminal!.write(keys); }
  async waitFile(path: string) {
    const deadline = performance.now() + 10000;
    while (!existsSync(path)) {
      assert(performance.now() < deadline, "Missing " + path);
      if (this.process.exitCode !== null) break;
      await sleep(50);
    }
    assert(existsSync(path), "Missing " + path);
    return path;
  }
  async stop() {
    this.process.terminal!.close();
    if (this.process.exitCode === null) this.process.kill("SIGKILL");
    await this.process.exited;
    this.fixture.cleanup();
  }
}
async function session(kind: "pr" | "worktree", run: (s: TerminalSession) => Promise<void>, configure?: (fixture: Fixture) => void) {
  const s = new TerminalSession(kind, configure);
  try { await s.waitText(kind === "pr" ? "base branch" : "Review worktree"); await run(s); }
  finally { await s.stop(); }
}
function configureHook(fixture: Fixture, command: string) {
  writeFileSync(join(fixture.repo, "quill.json"), JSON.stringify({ hooks: { "pre-pr": [command] } }));
  fixture.git("add", "quill.json");
  fixture.git("commit", "-qm", "Set pre-pr hook");
  const result = Bun.spawnSync([join(fixture.package, "quill"), "approve", fixture.repo], { env: fixture.env });
  assert.equal(result.exitCode, 0, result.stderr.toString());
}

export const cases: Record<string, () => Promise<void>> = {
  "test_tui_real.RealTerminal.test_pre_pr_runs_once_when_base_changes": () => session("pr", async (s) => {
    s.send("master"); await s.waitText("1/2"); s.send("\r"); await s.waitText("Review pull request");
    s.send("\x1b"); await s.waitText("base branch");
    s.send("stable"); await s.waitText("1/2"); s.send("\r"); await s.waitText("Review pull request");
    s.send("\r"); await s.waitFile(join(s.fixture.root, "created"));
    assert.equal(readFileSync(join(s.fixture.root, "hook-runs"), "utf8"), "hook\n");
    assert.equal(readFileSync(join(s.fixture.root, "generated"), "utf8"), "origin/master\norigin/stable\n");
  }, (fixture) => configureHook(fixture, `echo hook >> "${fixture.root}/hook-runs"`)),
  "test_tui_real.RealTerminal.test_interrupt_terminates_hook_processes": () => session("pr", async (s) => {
    s.send("master\r"); await s.waitText("hook-ready");
    const pids = readFileSync(join(s.fixture.root, "hook-pids"), "utf8").trim().split(" ").map(Number);
    const isRunning = (pid: number) => {
      const result = Bun.spawnSync(["ps", "-p", String(pid), "-o", "stat="]);
      return result.exitCode === 0 && !result.stdout.toString().trim().startsWith("Z");
    };
    try {
      assert(pids.every(isRunning));
      s.send("\x03");
      const deadline = performance.now() + 5000;
      while (s.process.exitCode === null || pids.some(isRunning)) {
        assert(performance.now() < deadline, "Hook processes survived interruption");
        await sleep(50);
      }
      assert.equal(await s.process.exited, 130);
      assert(!existsSync(join(s.fixture.root, "generated")));
      assert(!existsSync(join(s.fixture.root, "created")));
    } finally {
      for (const pid of pids) {
        if (isRunning(pid)) process.kill(pid, "SIGKILL");
      }
    }
  }, (fixture) => configureHook(fixture, `sleep 60 & print -r -- "$$ $!" > "${fixture.root}/hook-pids"; print hook-ready; wait`)),
  "test_tui_real.RealTerminal.test_escape_returns_to_selection_then_cancels": () => session("pr", async (s) => {
    s.send("master\r"); await s.waitText("Review pull request");
    s.send("\x1b"); await s.waitText("base branch");
    s.send("\x1b"); await s.waitText("cancelled");
    assert(!existsSync(join(s.fixture.root, "created")));
  }),
  "test_tui_real.RealTerminal.test_filter_and_keyboard_approval": () => session("pr", async (s) => {
    s.send("stable"); await s.waitText("1/2"); s.send("\r");
    await s.waitText("Review pull request");
    assert(!existsSync(join(s.fixture.root, "created")));
    s.send("\x1b[6~"); s.send("\r");
    const result = JSON.parse(readFileSync(await s.waitFile(join(s.fixture.root, "created")), "utf8"));
    assert.equal(result.args[result.args.indexOf("--base") + 1], "stable");
  }),
  "test_tui_real.RealTerminal.test_mouse_selection_and_preview_cancellation": () => session("pr", async (s) => {
    s.send("\x1b[<0;8;7M\x1b[<0;8;7m"); await sleep(100);
    s.send("\x1b[<0;8;7M\x1b[<0;8;7m"); await s.waitText("Review pull request");
    s.send("\x1b[<65;20;10M"); s.send("\x03"); await s.waitText("cancelled");
    assert(!existsSync(join(s.fixture.root, "created")));
  }),
  "test_tui_real.RealWorktreeTerminal.test_approve_creates_worktree": () => session("worktree", async (s) => {
    const target = join(s.fixture.repo, ".worktrees/issue/retries");
    assert(!existsSync(target)); s.send("\r"); await s.waitFile(join(target, ".git"));
    assert.equal(s.fixture.git("branch", "--show-current", { cwd: target }), "issue/retries");
  }),
  "test_tui_real.RealWorktreeTerminal.test_escape_edits_intent_then_cancels": () => session("worktree", async (s) => {
    s.send("\x1b"); await s.waitText("Task description"); s.send("revised retry behavior\r");
    await s.waitText("Review worktree"); s.send("\x03"); await s.waitText("cancelled");
    assert(!existsSync(join(s.fixture.repo, ".worktrees")));
    assert(readFileSync(join(s.fixture.root, "prompt"), "utf8").includes("Task: revised retry behavior"));
  }),
};
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--list-cases") console.log(Object.keys(cases).join("\n"));
  else {
    assert(args.length === 0 || (args.length === 2 && args[0] === "--case" && Object.hasOwn(cases, args[1])), "Unknown arguments or case");
    for (const name of args.length ? [args[1]] : Object.keys(cases)) await cases[name]();
  }
}
