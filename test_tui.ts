/** Commit and PR tests with fake UI and providers, using a real pseudo-terminal. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Fixture } from "./test_tui_fixtures";

const read = (path: string): string => readFileSync(path, "utf8");
function splitLines(text: string): string[] {
  if (!text) return [];
  const result = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (result.at(-1) === "") result.pop();
  return result;
}
const lines = (path: string): string[] => splitLines(read(path));
function assertGuidance(prompt: string) {
  const requirements = prompt.indexOf("Requirements:");
  const guidance = prompt.indexOf("Additional guidance from the user");
  assert(requirements >= 0);
  assert(guidance >= 0);
  assert(requirements < guidance);
  assert(prompt.includes("Discuss rollout"));
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Created = { args: string[]; body: string; cwd: string };

class Flow {
  fixture = new Fixture("pr");
  root = this.fixture.root;
  repo = this.fixture.repo;
  package = this.fixture.package;
  bin = this.fixture.bin;

  constructor() {
    this.launcher(join(this.bin, "codex"), "codex");
    this.launcher(join(this.package, ".deps/fzf/fzf"), "fzf");
    this.launcher(join(this.bin, "fzf"), "global-fzf");
  }
  launcher(path: string, mode: string) {
    writeFileSync(path, `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$TUI_FAKE_SCRIPT" --fake-${mode} "$@"\n`);
    chmodSync(path, 0o755);
  }
  provider(mode: string, content?: string) {
    writeFileSync(join(this.root, "provider-mode"), mode);
    if (content !== undefined) writeFileSync(join(this.root, "provider-content"), content);
  }
  created(): Created { return JSON.parse(read(join(this.root, "created"))) as Created; }
  async run(actions: string[], args: string[] = [], options: { success?: boolean; workflow?: string; choices?: string[] } = {}) {
    writeFileSync(join(this.root, "actions"), actions.join("\n"));
    const command = [join(this.package, "quill"), ...(options.workflow === "" ? [] : [options.workflow ?? "pr"]), ...args, this.repo];
    let output = "";
    const decoder = new StringDecoder("utf8");
    let answered = 0;
    const prompt = "[c]ommit, [e]dit, co[p]y, [r]egenerate, [q]uit: ";
    const process = Bun.spawn(command, {
      cwd: this.root,
      env: { ...this.fixture.env, TUI_FAKE_SCRIPT: import.meta.path, FZF_DEFAULT_OPTS: "--filter=master --bind=start:accept", FZF_DEFAULT_OPTS_FILE: "/not/a/real/file" },
      terminal: { cols: 120, rows: 40, data: (terminal, data) => {
        output += decoder.write(Buffer.from(data));
        const count = output.split(prompt).length - 1;
        while (count > answered && answered < (options.choices?.length ?? 0)) {
          terminal.write(options.choices![answered] + "\n");
          answered++;
        }
      } },
    });
    try {
      const deadline = performance.now() + 20000;
      while (process.exitCode === null) {
        assert(performance.now() < deadline, "Workflow timed out: " + output);
        await sleep(25);
      }
      output += decoder.end();
      assert.equal(process.exitCode === 0, options.success ?? true, output);
      return output;
    } finally {
      if (process.exitCode === null) process.kill("SIGKILL");
      await process.exited;
      process.terminal!.close();
    }
  }
  cleanup() { this.fixture.cleanup(); }
}
async function flow(run: (f: Flow) => Promise<void>) {
  const f = new Flow();
  try { await run(f); } finally { f.cleanup(); }
}
async function commit(run: (f: Flow) => Promise<void>) {
  await flow(async (f) => {
    f.provider("commit");
    writeFileSync(join(f.repo, "file"), "pending change\n");
    await run(f);
  });
}

export const cases: Record<string, () => Promise<void>> = {
  "test_tui.PullRequestFlow.test_refused_commits_checked_again_on_base_change": () => flow(async (f) => {
    f.fixture.git("commit", "--allow-empty", "-qm", "Forbidden: on master");
    f.fixture.git("push", "origin", "HEAD:master");
    f.fixture.git("commit", "--allow-empty", "-qm", "Feature follow-up");
    writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["^forbidden:"], hooks: {"pre-pr": [`echo ran >> '${join(f.root, "hook-runs")}'`]}}));
    f.fixture.git("add", "quill.json");
    f.fixture.git("commit", "-qm", "Configure setup");
    const approve = spawnSync(join(f.package, "quill"), ["approve", f.repo], {env: f.fixture.env, encoding: "utf8"});
    assert.equal(approve.status, 0, approve.stderr);
    const output = await f.run(["master", "back", "stable"], [], {success: false});
    assert(output.includes("Forbidden: on master"));
    assert.deepEqual(lines(join(f.root, "generated")), ["origin/master"]);
    assert.deepEqual(lines(join(f.root, "hook-runs")), ["ran"]);
    assert(!existsSync(join(f.root, "created")));
  }),
  "test_tui.PullRequestFlow.test_refused_generated_body_blocks_preview_and_creation": () => flow(async (f) => {
    writeFileSync(join(f.repo, "quill.json"), JSON.stringify({"refused-lines": ["^forbidden:"]}));
    f.provider("content", "Clean title\n\nForbidden: body\n");
    const output = await f.run(["master"], [], {success: false});
    assert(output.includes("refuses these lines in the pull request text"));
    assert(output.includes("Forbidden: body"));
    assert(!existsSync(join(f.root, "previews")));
    assert(!existsSync(join(f.root, "created")));
  }),
  "test_tui.PullRequestFlow.test_back_regenerates_for_new_target_before_creation": () => flow(async (f) => {
    await f.run(["master", "back", "stable", "approve"]);
    assert.deepEqual(lines(join(f.root, "generated")), ["origin/master", "origin/stable"]);
    const result = f.created();
    assert.equal(result.args[result.args.indexOf("--base") + 1], "stable");
    assert.equal(result.body, "Body for origin/stable\n");
    assert.equal(result.cwd, f.repo);
    const previews = read(join(f.root, "previews"));
    assert(previews.includes("Title for origin/master"));
    assert(previews.includes("Title for origin/stable"));
  }),
  "test_tui.PullRequestFlow.test_closing_lines_and_guidance_survive_regeneration": () => flow(async (f) => {
    f.provider("guidance");
    await f.run(["master", "back", "stable", "approve"], ["--closes", "3,4", "--prompt", "Discuss rollout"]);
    assert.equal(read(join(f.root, "previews")).split("Closes #3\nCloses #4\n").length - 1, 2);
    assert.equal(f.created().body, "Body for origin/stable\n\nCloses #3\nCloses #4\n");
  }),
  "test_tui.PullRequestFlow.test_prepare_in_linked_worktree_without_terminal_or_fzf": () => flow(async (f) => {
    unlinkSync(join(f.package, ".deps/fzf/fzf"));
    const linked = join(f.root, "linked");
    f.fixture.git("worktree", "add", "-qb", "linked-feature", linked);
    const result = spawnSync(join(f.package, "quill"), ["pr", "--prepare", "--base", "master", "--closes", "3,4", linked], { cwd: f.root, env: { ...f.fixture.env, TUI_FAKE_SCRIPT: import.meta.path }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(result.status, 0, result.stderr);
    const draft = splitLines(result.stdout).at(-1)!;
    const expected = f.fixture.git("rev-parse", "--path-format=absolute", "--git-path", "QUILL_PR_EDITMSG", { cwd: linked });
    assert.equal(draft, expected);
    assert.equal(read(draft), "From: linked-feature\nInto: test/repo:master\n\nTitle for origin/master\n\nBody for origin/master\n\nCloses #3\nCloses #4\n");
    assert(!existsSync(join(f.repo, ".git/QUILL_PR_EDITMSG")));
    assert(!existsSync(join(f.root, "created")));
    assert(!existsSync(join(f.root, "previews")));
  }),
  "test_tui.PullRequestFlow.test_large_pr_guidance_reaches_commit_digest": () => flow(async (f) => {
    writeFileSync(join(f.repo, "large"), Array.from({ length: 1000 }, (_, i) => `Change ${i} with enough context to batch\n`).join(""));
    f.fixture.git("add", "large");
    f.fixture.git("commit", "-qm", "Large change");
    writeFileSync(join(f.package, "quill.config"), "CODEX_MAX_PROMPT_BYTES=20000\nCODEX_FALLBACK_MODEL=\n");
    f.provider("large");
    await f.run([], ["--base", "master", "--prepare", "--prompt", "Discuss rollout", "--closes", "3", "--config", join(f.package, "quill.config")]);
    assert(existsSync(join(f.root, "synthesized")));
    assert(!existsSync(join(f.root, "created")));
    assert(read(join(f.repo, ".git/QUILL_PR_EDITMSG")).endsWith("Combined body\n\nCloses #3\n"));
  }),
  "test_tui.PullRequestFlow.test_branch_cancel_does_not_generate_or_create": () => flow(async (f) => {
    await f.run(["cancel"]);
    assert(!existsSync(join(f.root, "generated")));
    assert(!existsSync(join(f.root, "created")));
  }),
  "test_tui.PullRequestFlow.test_preview_cancel_does_not_create": () => flow(async (f) => {
    await f.run(["master", "cancel"]);
    assert(!existsSync(join(f.root, "created")));
  }),
  "test_tui.PullRequestFlow.test_explicit_base_still_requires_approval_and_supports_back": () => flow(async (f) => {
    await f.run(["back", "stable", "approve"], ["--remote", "origin", "--base", "master"]);
    assert.deepEqual(lines(join(f.root, "generated")), ["origin/master", "origin/stable"]);
  }),
  "test_tui.PullRequestFlow.test_scripted_mode_needs_no_fzf": () => flow(async (f) => {
    unlinkSync(join(f.package, ".deps/fzf/fzf"));
    await f.run([], ["--remote", "origin", "--base", "stable", "--no-preview"]);
    assert(existsSync(join(f.root, "created")));
    assert(!existsSync(join(f.root, "previews")));
  }),
  "test_tui.PullRequestFlow.test_provider_failure_never_creates_pr": () => flow(async (f) => {
    for (const behavior of ["failure", "empty"]) {
      f.provider(behavior);
      const before = f.fixture.git("rev-parse", "HEAD");
      await f.run([], ["--base", "master", "--no-preview"], { success: false });
      assert(!existsSync(join(f.root, "created")));
      assert.equal(f.fixture.git("rev-parse", "HEAD"), before);
    }
  }),
  "test_tui.PullRequestFlow.test_pr_content_preserves_markdown_unicode_and_shell_literals": () => flow(async (f) => {
    const title = "Handle café and $HOME with `literal` text";
    const body = "## Changes\n\n- Preserve 'quotes' and \"double quotes\"\n- $(touch injected)\n\n```sh\necho $HOME\n```\n";
    f.provider("content", `\n\n${title}\n\n${body}`);
    await f.run(["master", "approve"]);
    const result = f.created();
    assert.equal(result.args[result.args.indexOf("--title") + 1], title);
    assert.equal(result.body, body);
    assert(!existsSync(join(f.root, "injected")));
    assert(!existsSync(join(f.repo, "injected")));
  }),
  "test_tui.PullRequestFlow.test_outer_response_fence_is_removed": () => flow(async (f) => {
    f.provider("content", "```markdown\nTitle\n\nBody\n```\n");
    await f.run([], ["--base", "master", "--no-preview"]);
    const result = f.created();
    assert.equal(result.args[result.args.indexOf("--title") + 1], "Title");
    assert.equal(result.body.trim(), "Body");
  }),
  "test_tui.CommitFlow.test_default_prepares_and_prompts_for_action": () => commit(async (f) => {
    const output = await f.run([], [], { workflow: "", choices: ["q"] });
    assert(output.includes("Prepared commit message"));
    assert(output.includes("[c]ommit, [e]dit, co[p]y, [r]egenerate, [q]uit"));
    assert(output.includes("Quit without committing"));
    assert.equal(read(join(f.repo, ".git/COMMIT_EDITMSG")), "Generated commit title\n\nGenerated body\n");
    assert(f.fixture.git("status", "--short"));
  }),
  "test_tui.CommitFlow.test_interactive_push_pushes_only_after_commit_choice": () => commit(async (f) => {
    f.fixture.git("add", "file");
    f.fixture.git("push", "-qu", "origin", "feature");
    await f.run([], ["--push"], { workflow: "", choices: ["c"] });
    assert.equal(f.fixture.git("--git-dir", join(f.root, "remote.git"), "log", "-1", "--pretty=%s", "feature"), "Generated commit title");
  }),
  "test_tui.CommitFlow.test_interactive_push_does_not_push_after_quit_choice": () => commit(async (f) => {
    f.fixture.git("add", "file");
    f.fixture.git("push", "-qu", "origin", "feature");
    const before = f.fixture.git("rev-parse", "HEAD");
    await f.run([], ["--push"], { workflow: "", choices: ["q"] });
    assert.equal(f.fixture.git("--git-dir", join(f.root, "remote.git"), "rev-parse", "feature"), before);
    assert(f.fixture.git("diff", "--cached"));
  }),
  "test_tui.CommitFlow.test_unstaged_commit_refuses_before_generation_at_terminal": () => commit(async (f) => {
    const output = await f.run([], ["-c"], { workflow: "", success: false });
    assert(output.includes("No staged changes to commit."));
    assert(output.includes("Stage files with git add <file> and run quill again."));
    assert(!existsSync(join(f.root, "generated")));
  }),
};

async function fake(mode: string, args: string[]) {
  const root = process.env.FLOW_ROOT!;
  if (mode === "--fake-global-fzf") throw new Error("Global fzf must not be used");
  if (mode === "--fake-fzf") {
    assert(!process.env.FZF_DEFAULT_OPTS);
    assert(!process.env.FZF_DEFAULT_OPTS_FILE);
    assert(!existsSync(join(root, "created")), "PR created before approval");
    const options = (await Bun.stdin.text()).trimEnd().split("\n");
    const actions = lines(join(root, "actions"));
    const action = actions.shift();
    writeFileSync(join(root, "actions"), actions.join("\n"));
    if (args.includes("--no-input")) {
      appendFileSync(join(root, "previews"), read(process.env.QUILL_PR_PREVIEW!));
      if (action === "approve") console.log("\nCreate pull request");
      else if (action === "back") console.log("esc\nCreate pull request");
      else if (action === "cancel") console.log("ctrl-c\nCreate pull request");
      else process.exit(2);
    } else {
      if (action === "cancel") process.exit(130);
      assert(action && options.includes(action), action || "");
      console.log(action);
    }
  } else if (mode === "--fake-codex") {
    const prompt = await Bun.stdin.text();
    const path = args[args.indexOf("-o") + 1];
    const modePath = join(root, "provider-mode");
    const behavior = existsSync(modePath) ? read(modePath) : "default";
    if (behavior === "failure") process.exit(1);
    if (behavior === "empty") writeFileSync(path, "");
    else if (behavior === "content") writeFileSync(path, read(join(root, "provider-content")));
    else if (behavior === "commit") {
      writeFileSync(join(root, "generated"), prompt);
      writeFileSync(path, "Generated commit title\n\nGenerated body\n");
    } else if (behavior === "large") {
      assert(prompt.includes("from the commit history below") && !prompt.includes("Summarize this portion"));
      assertGuidance(prompt);
      writeFileSync(join(root, "synthesized"), prompt);
      writeFileSync(path, "Combined title\n\nCombined body\n");
    } else {
      if (behavior === "guidance") {
        assertGuidance(prompt);
      }
      const base = prompt.match(/Base branch: (.*)/)![1];
      if (behavior === "default") appendFileSync(join(root, "generated"), base + "\n");
      writeFileSync(path, `${behavior === "guidance" ? "Title" : "Title for " + base}\n\nBody for ${base}\n`);
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0]?.startsWith("--fake-")) await fake(args[0], args.slice(1));
  else if (args.length === 1 && args[0] === "--list-cases") console.log(Object.keys(cases).sort().join("\n"));
  else {
    assert(args.length === 0 || (args.length === 2 && args[0] === "--case" && Object.hasOwn(cases, args[1])), "Unknown arguments or case");
    for (const name of args.length ? [args[1]] : Object.keys(cases).sort()) await cases[name]();
  }
}
