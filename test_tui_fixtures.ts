import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copyFixtureExecutable, writeFixtureExecutable } from "./test_fixtures/executable";

const SOURCE = import.meta.dir;
export function installTuiFake(bin: string, name: "codex" | "gh") {
  const path = join(bin, name);
  writeFixtureExecutable(path, `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$TUI_FIXTURE_SCRIPT" --fake-${name} "$@"\n`);
}

export class Fixture {
  root = realpathSync(mkdtempSync(join(tmpdir(), "quill-tui-")));
  repo: string;
  package = join(this.root, "package");
  bin = join(this.root, "bin");
  env: NodeJS.ProcessEnv;

  constructor(public kind: "pr" | "worktree") {
    this.repo = join(this.root, kind === "pr" ? "repo" : "project with spaces");
    this.env = { ...process.env, FLOW_ROOT: this.root, WT_TEST_ROOT: this.root, TUI_FIXTURE_KIND: kind, TUI_FIXTURE_SCRIPT: import.meta.path,
      PATH: `${this.bin}:${process.env.PATH}`, XDG_CACHE_HOME: join(this.root, "cache"),
      XDG_CONFIG_HOME: join(this.root, "config") };
    try {
      mkdirSync(this.bin);
      mkdirSync(join(this.package, ".deps/fzf"), { recursive: true });
      mkdirSync(join(this.package, "scripts"));
      copyFixtureExecutable(join(SOURCE, "quill"), join(this.package, "quill"));
      cpSync(join(SOURCE, "scripts/worktree"), join(this.package, "scripts/worktree"), { recursive: true });
      for (const name of ["filter-diff.ts", "run-provider.ts", "provider-reset.ts", "setup-file.ts", ...(kind === "pr" ? ["parse-pr-draft.ts"] : [])])
        cpSync(join(SOURCE, "scripts", name), join(this.package, "scripts", name));
      writeFileSync(join(this.package, "quill.config"), "CODEX_FALLBACK_MODEL=\n");
      this.git("init", "-q", "-b", kind === "pr" ? "master" : "main", this.repo, { cwd: this.root });
      this.git("config", "user.name", kind === "pr" ? "TUI Test" : "Worktree Test");
      this.git("config", "user.email", "test@example.com");
      writeFileSync(join(this.repo, "file"), kind === "pr" ? "base\n" : "initial\n");
      this.git("add", "file");
      this.git("commit", "-qm", "Initial");
      if (kind === "pr") {
        this.git("branch", "stable");
        this.git("init", "--bare", "-q", join(this.root, "remote.git"), { cwd: this.root });
        this.git("remote", "add", "origin", join(this.root, "remote.git"));
        this.git("push", "-q", "origin", "master", "stable");
        this.git("switch", "-qc", "feature");
        writeFileSync(join(this.repo, "file"), "feature\n");
        this.git("commit", "-qam", "Feature");
      } else writeFileSync(join(this.root, "proposal"), "Branch: issue/retries\nExisting: -\nReason: A focused branch for retry behavior.\n");
      installTuiFake(this.bin, "codex");
      if (kind === "pr") installTuiFake(this.bin, "gh");
    } catch (error) { this.cleanup(); throw error; }
  }
  git(...args: (string | { cwd: string })[]) {
    const options = typeof args.at(-1) === "object" ? args.pop() as { cwd: string } : { cwd: this.repo };
    const result = spawnSync("git", args as string[], { ...options, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  cleanup() { rmSync(this.root, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2), root = process.env.FLOW_ROOT!;
  if (mode === "--fake-codex") {
    const prompt = await Bun.stdin.text();
    let response: string;
    if (process.env.TUI_FIXTURE_KIND === "pr") {
      const base = prompt.match(/Base branch: (.*)/)![1];
      const generated = join(root, "generated");
      appendFileSync(generated, base + "\n");
      response = `Title for ${base}\n\nBody for ${base}\n`;
    } else {
      writeFileSync(join(root, "prompt"), prompt);
      const { existsSync } = await import("node:fs");
      if (existsSync(join(root, "fail-provider"))) process.exit(1);
      response = readFileSync(join(root, "proposal"), "utf8");
    }
    const draft = process.env.TUI_FIXTURE_DRAFT;
    if (draft) response = readFileSync(draft, "utf8");
    const outputIndex = args.indexOf("-o");
    assert(outputIndex >= 0 && outputIndex + 1 < args.length);
    writeFileSync(args[outputIndex + 1], response);
    if (process.env.TUI_FIXTURE_USAGE) {
      appendFileSync(process.env.TUI_FIXTURE_USAGE, JSON.stringify({ prompt, response }) + "\n");
    }
  } else if (mode === "--fake-gh") {
    if (args[0] === "repo" && args[1] === "view") console.log("test/repo");
    else if (args[0] === "pr" && args[1] === "create")
      writeFileSync(join(root, "created"), JSON.stringify({ args, body: readFileSync(args[args.indexOf("--body-file") + 1], "utf8"), cwd: process.cwd() }));
    else process.exit(1);
  }
}
