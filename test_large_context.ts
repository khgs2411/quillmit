/** Offline CLI regression checks. No real providers, commits, or installation. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync, type SpawnSyncOptionsWithBufferEncoding } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

const ROOT = import.meta.dir;
const hash = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function within<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
const read = (path: string) => readFileSync(path, "utf8");
const write = (path: string, data: string | Uint8Array) =>
  writeFileSync(path, data);
const env = (extra: Record<string, string> = {}) => ({
  ...process.env,
  ...extra,
});
function run(args: string[], options: SpawnSyncOptionsWithBufferEncoding = {}) {
  const result = spawnSync(args[0], args.slice(1), {
    ...options,
    encoding: "buffer",
    maxBuffer: Infinity,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}
function git(repo: string, ...args: string[]) {
  return run(["git", "-C", repo, ...args], {
    env: env({ GIT_OPTIONAL_LOCKS: "0" }),
  });
}
function snapshot(repo: string) {
  const gitDir = git(repo, "rev-parse", "--absolute-git-dir").toString().trim();
  const index = join(gitDir, "index");
  return [
    existsSync(index) ? hash(readFileSync(index)) : null,
    git(repo, "symbolic-ref", "HEAD"),
    spawnSync("git", ["-C", repo, "rev-parse", "--verify", "HEAD"]).stdout,
    git(repo, "status", "--porcelain=v1", "-z"),
    hash(git(repo, "diff", "--cached", "--no-ext-diff")),
    hash(git(repo, "diff", "--no-ext-diff")),
  ];
}
const executable = (path: string, body: string) => {
  write(path, body);
  chmodSync(path, 0o755);
};
class Harness {
  bin: string;
  config: string;
  env: NodeJS.ProcessEnv;
  constructor(
    public root: string,
    provider = "codex",
    budget = 20000,
  ) {
    mkdirSync(root);
    this.bin = join(root, "bin");
    mkdirSync(this.bin);
    for (const name of ["codex", "claude", "agy"])
      executable(
        join(this.bin, name),
        `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$FAKE_SOURCE_PATH" --fake-provider ${name} "$@"\n`,
      );
    executable(
      join(this.bin, "gh"),
      `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$FAKE_SOURCE_PATH" --fake-gh "$@"\n`,
    );
    const db = new Database(join(root, "calls.db"));
    db.run(
      "CREATE TABLE state(active, peak); INSERT INTO state VALUES (0,0); CREATE TABLE calls(prompt BLOB);",
    );
    db.close();
    this.config = join(root, "quill.config");
    write(
      this.config,
      `DEFAULT_PROVIDER=${provider}\n${provider.toUpperCase()}_MAX_PROMPT_BYTES=${budget}\n${provider.toUpperCase()}_FALLBACK_MODEL=\n`,
    );
    this.env = env({
      PATH: `${this.bin}:${process.env.PATH}`,
      FAKE_STATE: root,
      FAKE_SOURCE_PATH: import.meta.path,
      XDG_CACHE_HOME: join(root, "cache"),
      TMPDIR: root,
      GIT_OPTIONAL_LOCKS: "0",
    });
  }
  command(repo: string, verbose = false) {
    return [
      join(ROOT, "quill"),
      "--config",
      this.config,
      "--quit",
      ...(verbose ? ["--verbose"] : []),
      repo,
    ];
  }
  check(
    repo: string,
    args: string[],
    failure = false,
    extra: Record<string, string> = {},
  ) {
    const before = snapshot(repo);
    const result = spawnSync(args[0], args.slice(1), {
      env: { ...this.env, ...extra },
      timeout: 60000,
      maxBuffer: Infinity,
    });
    if (result.error) throw result.error;
    assert.deepEqual(snapshot(repo), before, "Generation changed Git state");
    assert.equal(result.status !== 0, failure, result.stderr.toString());
    assert(
      !readdirSync(this.root, { withFileTypes: true }).some(
        (p) => p.isDirectory() && p.name.startsWith("quill."),
      ),
      "Temporary generation files remain",
    );
    return result;
  }
  generate(repo: string, failure = false, verbose = false) {
    return this.check(
      repo,
      this.command(repo, verbose),
      failure,
      failure ? { FAKE_FAIL: "1" } : {},
    );
  }
  pr(repo: string, flags: string[] = [], failure = false) {
    return this.check(
      repo,
      [
        join(ROOT, "quill"),
        "pr",
        "--config",
        this.config,
        "--prepare",
        "--no-preview",
        "--base",
        "main",
        ...flags,
        repo,
      ],
      failure,
    );
  }
  calls(): [Buffer[], number, number] {
    const db = new Database(join(this.root, "calls.db"));
    const prompts = (
      db.query("SELECT prompt FROM calls ORDER BY rowid").all() as any[]
    ).map((row) => Buffer.from(row.prompt));
    const { active, peak } = db
      .query("SELECT active, peak FROM state")
      .get() as any;
    db.close();
    return [prompts, active, peak];
  }
}
function stagedRepo(path: string, content: Record<string, Uint8Array>) {
  run(["git", "init", "-q", path]);
  for (const [name, data] of Object.entries(content))
    write(join(path, name), data);
  git(path, "add", "--all");
  return path;
}
function prRepo(path: string, commits: [string, Buffer, string][]) {
  run(["git", "init", "-q", "--bare", `${path}.git`]);
  run(["git", "init", "-q", "-b", "main", path]);
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test User"],
  ])
    git(path, "config", key, value);
  git(path, "remote", "add", "origin", `${path}.git`);
  write(join(path, "base.txt"), "base\n");
  git(path, "add", "base.txt");
  git(path, "commit", "-q", "-m", "Initial");
  git(path, "push", "-q", "-u", "origin", "main");
  git(path, "switch", "-q", "-c", "feature");
  for (const [name, content, message] of commits) {
    write(join(path, name), content);
    git(path, "add", name);
    git(path, "commit", "-q", "-m", message);
  }
  return path;
}
const bulk = (label: string, lines = 400) =>
  Buffer.from(
    Array.from(
      { length: lines },
      (_, i) => `${label} line ${i}: preserve meaningful source behavior\n`,
    ).join(""),
  );
const largeRepo = (root: string) =>
  stagedRepo(join(root, "large"), {
    "large.txt": Buffer.from(
      Array.from(
        { length: 1200 },
        (_, i) =>
          `line ${i}: preserve meaningful source behavior and content\n`,
      ).join(""),
    ),
  });
const has = (buffer: Buffer, value: string | Buffer) =>
  assert(buffer.includes(value), `${value} missing`);

function payloads(root: string) {
  const payload = Buffer.from("asset bytes".repeat(30000)).toString("base64"),
    other = Buffer.from("other bytes".repeat(30000)).toString("base64");
  const content = `<img src="data:image/png;base64,${payload}">keep surrounding code\n<img src="data:image/png;base64,${other}">second asset\n<img src="DATA:image/svg+xml;charset=utf-8;BASE64,QUJD">metadata\nplain Base64 stays: QUJD\ninvalid: "data:image/png;base64,invalid!"\nordinary data URI: "data:text/plain,hello"\n`;
  const repo = stagedRepo(join(root, "assets"), {
    "assets.html": Buffer.from(content),
  });
  for (const provider of ["codex", "claude", "gemini"]) {
    const h = new Harness(join(root, `payload-${provider}`));
    write(
      h.config,
      `DEFAULT_PROVIDER=${provider}\n${provider.toUpperCase()}_FALLBACK_MODEL=\n`,
    );
    h.generate(repo);
    const [prompts, active, peak] = h.calls();
    assert.equal(prompts.length, 1);
    assert.equal(active, 0);
    assert.equal(peak, 1);
    const prompt = prompts[0];
    for (const original of [payload, other]) {
      assert(!prompt.includes(original));
      has(prompt, `${original.length} encoded bytes`);
      has(prompt, hash(Buffer.from(original)));
    }
    for (const text of [
      '">keep surrounding code',
      '">second asset',
      "plain Base64 stays: QUJD",
      '"data:image/png;base64,invalid!"',
      "data:text/plain,hello",
      "DATA:image/svg+xml;charset=utf-8;BASE64,[Base64 payload omitted",
      "+<img",
    ])
      has(prompt, text);
  }
  console.log(
    "PASS: Base64 assets filtered; metadata, fingerprints, code, diff markers and unrelated text preserved across all providers",
  );
}
function generatedDiffs(root: string) {
  const names = [
    "app.lock", "package-lock.json", "pnpm-lock.yaml", "bun.lock",
    "Cargo.lock", "go.sum", "bundle.min.js", "styles.min.css",
    "space name.min.js", "quoted\tname.min.css", "lock.ts",
  ];
  const repo = stagedRepo(join(root, "generated"), Object.fromEntries(
    names.map(name => [name, Buffer.from("--old generated line\ncontext\nold detail")]),
  ));
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "commit", "-qm", "Add fixtures");
  for (const name of names) write(join(repo, name), "++new generated line\ncontext\nnew detail\nextra");
  rmSync(join(repo, "go.sum"));
  git(repo, "add", "--all");
  const diff = git(repo, "diff", "--cached", "--no-ext-diff");
  const filtered = run(["bun", "--no-env-file", "--config=/dev/null", join(ROOT, "scripts/filter-diff.ts")],
    { input: diff }).toString();
  const blocks = (data: string) => data.split(/(?<=\n)(?=diff --git )/);
  const original = blocks(diff.toString());
  const output = blocks(filtered);
  assert.equal(output.length, names.length);
  for (const [i, block] of original.entries()) {
    if (block.startsWith("diff --git a/lock.ts ")) {
      assert.equal(output[i], block);
      continue;
    }
    const header = block.slice(0, block.indexOf("\n@@ ") + 1);
    const deleted = header.includes("deleted file mode");
    const name = names.find(name => header.includes(name.replace("\t", "\\t")));
    assert(name);
    const display = name.includes("\t") ? '"quoted\\tname.min.css"' : name;
    const counts = deleted ? "+0 -3" : "+3 -2";
    assert.equal(output[i], header + `[Generated diff omitted: ${display} ${counts}]\n`);
  }
  console.log("PASS: generated diff hunks collapse to accurate per-file counts and ordinary diffs stay intact");
}

function batches(root: string) {
  const repo = largeRepo(root);
  for (const provider of ["codex", "claude", "gemini"]) {
    const h = new Harness(join(root, `batches-${provider}`), provider);
    const result = h.generate(repo, false, provider === "claude");
    const [prompts, active, peak] = h.calls();
    assert(prompts.length > 2 && peak === 1 && active === 0);
    assert(
      prompts.slice(0, -1).every((p) => p.includes("Summarize this portion")),
    );
    has(prompts.at(-1)!, "Generate one git commit message from summaries");
    assert(prompts.every((p) => p.length <= 20000));
    has(result.stdout, "sequential batches");
    for (const verbose of [false, true]) {
      const failed = new Harness(
        join(root, `failed-${provider}-${verbose}`),
        provider,
      );
      failed.generate(repo, true, verbose);
      assert.equal(
        failed.calls()[0].length,
        1,
        "Failure dispatched additional calls",
      );
    }
  }
  console.log(
    "PASS: sequential batches and final synthesis; first failure stops generation in quiet/verbose modes across all providers",
  );
}
function conciseMessages(root: string) {
  const commitRepo = stagedRepo(join(root, "commit"), {
    "change.txt": Buffer.from("change\n"),
  });
  const commit = new Harness(join(root, "commit-run"));
  commit.generate(commitRepo);
  const [commitPrompt] = commit.calls()[0];
  has(commitPrompt, "Use a clear title of at most 72 characters. Add a blank line and a body of one or two sentences, at most 30 words in total, only if the title needs more context.");
  has(commitPrompt, "Staged files:\nA\tchange.txt");
  assert(!commitPrompt.includes("diff --stat"));
  assert(!commitPrompt.includes("1 file changed"));

  const repo = prRepo(join(root, "pr"), [
    ["change.txt", Buffer.from("change\n"), "Add the change"],
  ]);
  const pr = new Harness(join(root, "pr-run"));
  pr.pr(repo);
  const [prPrompt] = pr.calls()[0];
  has(prPrompt, "at most 5 Markdown bullets");
  has(prPrompt, "one sentence per bullet and no headings");
  console.log("PASS: concise commit and PR prompt requirements");
}

function commitBodyWrap(root: string) {
  const repo = stagedRepo(join(root, "repo"), { "change.txt": Buffer.from("change\n") });
  const title = "T".repeat(10) + " " + "title ".repeat(20).trim();
  const url = "https://example.com/" + "a".repeat(70);
  const body = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  assert(body.length > 200 && title.length > 72 && url.length === 90);
  const response = `${title}\n\n${body}\n${url}\nshort line\n`;
  const wrapped = (text: string) => {
    const lines = text.split("\n");
    assert.equal(lines[0], title, "Title was wrapped");
    assert.equal(lines[1], "");
    const rest = lines.slice(2, -1);
    for (const line of rest) assert(line.length <= 72 || !line.includes(" "), line);
    assert(rest.includes(url), "Unbreakable word was split");
    assert(rest.includes("short line"));
    assert.equal(rest.filter((l) => l !== url && l !== "short line").join(" "), body);
    assert(rest.length > 3);
  };

  // S3: the committed message is wrapped.
  const h = new Harness(join(root, "commit"));
  executable(
    join(h.bin, "git"),
    `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$FAKE_SOURCE_PATH" --fake-git "$@"\n`,
  );
  const command = h.command(repo).filter((arg) => arg !== "--quit");
  command.splice(1, 0, "--commit");
  const result = spawnSync(command[0], command.slice(1), {
    env: { ...h.env, REAL_GIT: Bun.which("git")!, FAKE_RESPONSE: response },
    timeout: 30000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  wrapped(read(join(h.root, "committed-message")));

  // S3: the --prepare file is wrapped.
  const p = new Harness(join(root, "prepare"));
  const prepare = p.command(repo).filter((arg) => arg !== "--quit");
  prepare.splice(1, 0, "--prepare");
  p.check(repo, prepare, false, { FAKE_RESPONSE: response });
  const gitDir = git(repo, "rev-parse", "--absolute-git-dir").toString().trim();
  wrapped(read(join(gitDir, "COMMIT_EDITMSG")));
  console.log("PASS: commit body wrapped at 72 in commit and --prepare; title and unbreakable word kept");
}

function prDiffThreshold(root: string) {
  for (const [bytes, limit, sendsDiff] of [
    [23999, undefined, true],
    [24000, undefined, true],
    [24001, undefined, false],
    [200, 0, false],
  ] as const) {
    const repo = prRepo(join(root, `pr-${bytes}`), [
      ["change.txt", Buffer.from("marker\n"), "Add the change"],
    ]);
    const diffArgs = ["diff", "--no-ext-diff", "main...HEAD"];
    const initialBytes = git(repo, ...diffArgs).length;
    write(join(repo, "change.txt"), "marker" + "x".repeat(bytes - initialBytes) + "\n");
    git(repo, "add", "change.txt");
    git(repo, "commit", "--amend", "--no-edit", "-q");
    assert.equal(git(repo, ...diffArgs).length, bytes);
    const h = new Harness(join(root, `run-${bytes}`), "codex", 160000);
    if (limit !== undefined) write(h.config, read(h.config) + `PR_DIFF_MAX_BYTES=${limit}\n`);
    const result = h.pr(repo);
    const [prompts] = h.calls();
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].includes("Pull request diff:\n"), sendsDiff);
    assert.equal(prompts[0].includes("+marker"), sendsDiff);
    assert.equal(prompts[0].includes("from the commit history below"), !sendsDiff);
    if (!sendsDiff) has(result.stdout, "writing from commit messages");
  }
  console.log("PASS: PR diff threshold at 23,999, 24,000 and 24,001 bytes and with the limit disabled");
}

function largePrDigest(root: string) {
  let repo = prRepo(join(root, "pr-digest"), [
    [
      "first.txt",
      bulk("first"),
      "Add the first module\n\nExplains why the first module exists.",
    ],
    [
      "second.txt",
      bulk("second"),
      "Add the second module\n\nExplains why the second module exists.",
    ],
  ]);
  let h = new Harness(join(root, "pr-digest-run"));
  write(h.config, read(h.config) + "PR_DIFF_MAX_BYTES=160000\n");
  let result = h.pr(repo);
  let [prompts, active] = h.calls();
  assert(prompts.length === 1 && active === 0);
  let prompt = prompts[0];
  assert(prompt.length <= 20000);
  assert(!prompt.includes("Summarize this portion"));
  has(prompt, "Add the first module");
  has(prompt, "Add the second module");
  assert(
    prompt.indexOf("Add the first module") <
      prompt.indexOf("Add the second module"),
  );
  for (const text of [
    "Explains why the first module exists.",
    "Explains why the second module exists.",
    "first.txt",
    "second.txt",
    "2 files changed",
  ])
    has(prompt, text);
  assert(!prompt.includes("first line 0:") && !prompt.includes("@@"));
  has(result.stdout, "writing from commit messages");
  console.log(
    "PASS: large PR drafts from full commit messages and diffstat in one call, without the diff",
  );
  const longBody = Array.from(
    { length: 500 },
    (_, i) => `Body detail ${i} that only the full digest carries.`,
  ).join("\n");
  repo = prRepo(join(root, "pr-subjects"), [
    ["first.txt", bulk("first"), `Add the first module\n\n${longBody}`],
    ["second.txt", bulk("second"), "Add the second module"],
  ]);
  h = new Harness(join(root, "pr-subjects-run"));
  result = h.pr(repo);
  prompts = h.calls()[0];
  assert(prompts.length === 1 && prompts[0].length <= 20000);
  has(prompts[0], "Add the first module");
  assert(!prompts[0].includes("Body detail"));
  has(result.stdout, "writing from commit subjects");
  console.log(
    "PASS: large PR falls back to commit subjects when full messages exceed the budget",
  );
  repo = prRepo(join(root, "pr-oversized"), [
    ["first.txt", bulk("first"), "Subject ".repeat(3000)],
  ]);
  h = new Harness(join(root, "pr-oversized-run"));
  result = h.pr(repo, [], true);
  assert.equal(h.calls()[0].length, 0);
  assert.match(
    result.stderr.toString(),
    /CODEX_MAX_PROMPT_BYTES \(\d+ > 20000\)/,
  );
  console.log(
    "PASS: large PR fails before any provider call when even commit subjects exceed the budget",
  );
  repo = prRepo(join(root, "pr-merges"), [
    ["first.txt", bulk("first"), "Add the first module"],
  ]);
  git(repo, "switch", "-q", "-c", "side");
  write(join(repo, "side.txt"), bulk("side"));
  git(repo, "add", "side.txt");
  git(repo, "commit", "-q", "-m", "Add the side module");
  git(repo, "switch", "-q", "feature");
  git(repo, "merge", "-q", "--no-ff", "-m", "Merge branch side", "side");
  h = new Harness(join(root, "pr-merges-run"));
  h.pr(repo, ["--prompt", "Mention the rollout plan"]);
  prompt = h.calls()[0][0];
  has(prompt, "Add the side module");
  assert(!prompt.includes("Merge branch side"));
  has(prompt, "Mention the rollout plan");
  console.log(
    "PASS: large PR digest skips merge commits and keeps --prompt guidance",
  );
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
async function cancel(root: string) {
  const repo = largeRepo(root);
  for (const [signal, number, provider] of [
    ["SIGINT", 2, "codex"],
    ["SIGTERM", 15, "codex"],
    ["SIGHUP", 1, "codex"],
    ["SIGHUP", 1, "gemini"],
  ] as const) {
    const h = new Harness(join(root, `cancel-${provider}-${number}`), provider),
      before = snapshot(repo);
    const proc = spawn(h.command(repo)[0], h.command(repo).slice(1), {
      env: { ...h.env, FAKE_BLOCK: "1" },
      stdio: "pipe",
    });
    const exited = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) =>
      proc.on("exit", (code, signal) => resolve({ code, signal })),
    );
    let pids: number[] = [];
    try {
      const deadline = performance.now() + 15000;
      while (
        !existsSync(join(h.root, "pids")) &&
        performance.now() < deadline
      ) {
        assert.equal(proc.exitCode, null);
        await sleep(20);
      }
      pids = JSON.parse(read(join(h.root, "pids")));
      proc.kill(signal);
      const result = await within(exited, 10000, "Cancellation timed out");
      assert.equal(result.code, 128 + number);
      const dead = performance.now() + 5000;
      while (pids.some(alive) && performance.now() < dead) await sleep(20);
      assert(!pids.some(alive), `Provider descendants survived: ${pids}`);
      if (provider === "gemini") assert(!existsSync(read(join(h.root, "agy-cwd"))));
      assert.equal(h.calls()[0].length, 1);
      assert.deepEqual(snapshot(repo), before);
      assert(
        !readdirSync(h.root, { withFileTypes: true }).some(
          (p) => p.isDirectory() && p.name.startsWith("quill."),
        ),
        "Cancellation left temporary files",
      );
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await within(exited, 10000, "Cancellation cleanup timed out");
      }
      for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  }
  console.log(
    "PASS: INT/TERM/HUP stop dispatch, terminate provider and resistant descendant, and clean temporary files",
  );
}
async function terminalUi(root: string) {
  const repo = largeRepo(root),
    timestamp = String.raw`\[\d{2}/\d{2}/\d{4} (?:[1-9]|1[012]):[0-5]\d:[0-5]\d (?:AM|PM)\]:`;
  for (const mode of ["color", "no-color", "dumb"]) {
    const h = new Harness(join(root, `terminal-${mode}`)),
      terminalEnv: NodeJS.ProcessEnv = {
        ...h.env,
        TERM: mode === "dumb" ? "dumb" : "xterm-256color",
        FAKE_DELAY: "0.18",
      };
    delete terminalEnv.NO_COLOR;
    if (mode === "no-color") terminalEnv.NO_COLOR = "1";
    const before = snapshot(repo),
      started = performance.now();
    const chunks: Buffer[] = [];
    const proc = Bun.spawn(
      ["sh", "-c", 'exec "$@" </dev/null', "sh", ...h.command(repo)],
      {
        env: terminalEnv,
        terminal: {
          cols: 80,
          rows: 24,
          data(_term, data) {
            chunks.push(Buffer.from(data));
          },
        },
      },
    );
    try {
      const code = await within(proc.exited, 30000, "Terminal test timed out");
      const elapsed = (performance.now() - started) / 1000,
        text = Buffer.concat(chunks).toString(),
        plain = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
      assert.equal(code, 0, plain);
      assert.deepEqual(snapshot(repo), before);
      assert.match(
        plain,
        new RegExp(timestamp + " Generating commit message with Codex"),
      );
      assert.match(
        plain,
        new RegExp(timestamp + String.raw` ✓ Summary 1/\d+ · \d+\.\ds`),
      );
      const total = plain.match(
        new RegExp(
          timestamp +
            String.raw` ✓ Generated commit message with Codex · (\d+\.\d)s total`,
        ),
      );
      assert(total, plain);
      assert(Number(total[1]) > 0 && Number(total[1]) <= elapsed + 0.05);
      assert(
        plain.includes(
          "Describe the complete change\r\n\r\nPreserve behavior and update assets.",
        ),
      );
      assert.equal(h.calls()[2], 1);
      assert.equal(/\x1b\[\d+m/.test(text), mode === "color");
      if (mode === "dumb") assert(!text.includes("\x1b"));
      else {
        assert(plain.includes("✦ quillmit"));
        assert.match(
          plain,
          /Summary \d+\/\d+ \[[= >-]+\] \d+\/\d+ · \d+\.\ds elapsed/,
        );
      }
    } finally {
      if (proc.exitCode === null) {
        proc.kill();
        await within(proc.exited, 5000, "Terminal cleanup timed out");
      }
      proc.terminal!.close();
    }
  }
  console.log(
    "PASS: real terminal rendering, timestamp format, stage/total durations, loading animation, NO_COLOR and TERM=dumb",
  );
}
function actionUi(root: string) {
  const repo = stagedRepo(join(root, "actions"), {
    "small.txt": Buffer.from("meaningful change\n"),
  });
  for (const scenario of ["success", "commit-failed", "push-failed"]) {
    const h = new Harness(join(root, `actions-${scenario}`));
    const realGit = Bun.which("git")!;
    executable(
      join(h.bin, "git"),
      `#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$FAKE_SOURCE_PATH" --fake-git "$@"\n`,
    );
    const before = snapshot(repo),
      command = h.command(repo).filter((arg) => arg !== "--quit");
    command.splice(1, 0, "--commit", "--push");
    const result = spawnSync(command[0], command.slice(1), {
      env: { ...h.env, REAL_GIT: realGit, FAKE_ACTION: scenario },
      timeout: 15000,
    });
    if (result.error) throw result.error;
    const text = result.stdout.toString() + result.stderr.toString();
    assert.equal(result.status === 0, scenario === "success", text);
    assert.deepEqual(snapshot(repo), before);
    assert(!text.includes("\x1b"));
    assert.equal(
      read(join(h.root, "committed-message")),
      "Describe the complete change\n\nPreserve behavior and update assets.\n",
      "Display formatting changed the commit message",
    );
    assert.deepEqual(
      readFileSync(join(h.root, "git-actions")),
      Buffer.from(scenario === "commit-failed" ? "commit\n" : "commit\npush\n"),
    );
    for (const label of scenario === "commit-failed"
      ? ["Commit failed"]
      : scenario === "push-failed"
        ? ["Commit created", "Push failed. Commit remains local."]
        : ["Commit created", "Push completed"])
      assert.match(
        text,
        new RegExp(
          label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
            String.raw` · \d+\.\ds`,
        ),
      );
  }
  console.log(
    "PASS: commit/push timing and failure messages; display formatting never enters commit text; Git actions are fake",
  );
}
function staged(root: string, repo: string) {
  const h = new Harness(join(root, "offending"), "codex", 160000),
    result = h.generate(repo),
    [prompts, active, peak] = h.calls();
  assert(prompts.length && peak === 1 && active === 0);
  assert(prompts.every((p) => p.length <= 160000));
  assert(prompts.some((p) => p.includes("Base64 payload omitted")));
  const raw = git(repo, "diff", "--cached", "--no-ext-diff").length,
    context = prompts.reduce((n, p) => n + p.length, 0);
  console.log(
    `PASS: offending staged diff ${raw.toLocaleString("en-US")} bytes -> ${context.toLocaleString("en-US")} total prompt bytes; ${prompts.length} fake calls; peak concurrency ${peak}; Git state unchanged`,
  );
  console.log(result.stdout.toString().trim());
}
async function supervisorExitsSuccessfully() {
  // Issue #57 requires 500 real invocations, with 28 running at a time.
  const failures: string[] = [];
  for (let start = 0; start < 500; start += 28) {
    await Promise.all(Array.from({ length: Math.min(28, 500 - start) }, async (_, index) => {
      const proc = Bun.spawn(["bun", "--no-env-file", "--config=/dev/null", "scripts/run-provider.ts", "zsh", "-c", "cat >/dev/null"], {
        stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      const [status, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
      if (status !== 0 || proc.signalCode) failures.push(`Invocation ${start + index + 1}: status ${status}, signal ${proc.signalCode}, stderr: ${stderr}`);
    }));
  }
  assert.equal(failures.length, 0, failures.join("\n"));
}
function providerIsolation(root: string) {
  const repo = stagedRepo(join(root, "repo"), { "change.txt": Buffer.from("change\n") });
  const home = join(root, "home");
  mkdirSync(home);
  const instruction = "Follow the task text exactly. Output only what it asks for.";
  const codex = new Harness(join(root, "codex"));
  const scratchPaths = new Set<string>();
  for (const failure of [false, true]) {
    codex.check(repo, codex.command(repo), failure, {
      HOME: home,
      FAKE_RECORD_INVOCATION: "1",
      ...(failure ? { FAKE_FAIL: "1" } : {}),
    });
    const { args, cwd, files, instructions, codexHome } = JSON.parse(read(
      join(codex.root, "invocation"),
    ));
    for (const flag of ["--skip-git-repo-check", "--ignore-user-config", "--ephemeral"])
      assert(args.includes(flag), flag);
    assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
    assert.equal(args.includes("--cd"), false);
    const values = (flag: string) => args.flatMap(
      (arg: string, i: number) => arg === flag ? [args[i + 1]] : [],
    );
    assert.deepEqual(values("--disable"), [
      "apps", "plugins", "browser_use", "computer_use", "image_generation",
      "goals", "hooks", "multi_agent", "shell_snapshot", "view_image",
      "tool_suggest", "sleep_tool", "in_app_browser", "shell_tool",
      "unified_exec", "code_mode_host",
    ]);
    const config = values("-c");
    for (const setting of [
      "project_doc_max_bytes=0", "include_environment_context=false",
      "include_permissions_instructions=false", 'web_search="disabled"',
      "model_reasoning_effort=low", "service_tier=fast",
    ]) assert(config.includes(setting), setting);
    assert.equal(instructions, instruction + "\n");
    assert.equal(codexHome, process.env.CODEX_HOME);
    assert(!cwd.startsWith(repo + "/") && cwd !== repo);
    assert.deepEqual(files, []);
    assert(!existsSync(cwd), "Codex scratch directory remains");
    assert(!scratchPaths.has(cwd), "Codex reused a scratch directory");
    scratchPaths.add(cwd);
    assert(!existsSync(join(home, ".codex", "auth.json")));
  }

  const claude = new Harness(join(root, "claude"), "claude");
  claude.check(repo, claude.command(repo), false, { FAKE_RECORD_INVOCATION: "1" });
  const { args } = JSON.parse(read(join(claude.root, "invocation")));
  assert.equal(args[args.indexOf("--system-prompt") + 1], instruction);
  // S1: the default call carries effortLevel low in one --settings JSON.
  assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1]), { effortLevel: "low" });
  assert.equal(args.filter((arg: string) => arg === "--settings").length, 1);
  assert(!args.includes("--effort"));

  // S1: a configured value passes through, merged with fast mode.
  const fast = new Harness(join(root, "claude-fast"), "claude");
  write(
    fast.config,
    read(fast.config) +
      "CLAUDE_MODEL=claude-opus-5-5\nCLAUDE_REASONING_EFFORT=xhigh\nCLAUDE_FAST=true\n",
  );
  fast.check(repo, fast.command(repo), false, { FAKE_RECORD_INVOCATION: "1" });
  const fastArgs = JSON.parse(read(join(fast.root, "invocation"))).args;
  assert.equal(fastArgs.filter((arg: string) => arg === "--settings").length, 1);
  assert.deepEqual(JSON.parse(fastArgs[fastArgs.indexOf("--settings") + 1]), {
    effortLevel: "xhigh",
    fastMode: true,
  });

  // An invalid configured value is refused before any provider call.
  const bad = new Harness(join(root, "claude-bad"), "claude");
  write(bad.config, read(bad.config) + "CLAUDE_REASONING_EFFORT=ultra\n");
  const refused = bad.check(repo, bad.command(repo), true);
  assert(refused.stderr.toString().includes("Invalid CLAUDE_REASONING_EFFORT"));
  assert.equal(bad.calls()[0].length, 0);
}

function providerResetRecord(root: string) {
  const repo = stagedRepo(join(root, "repo"), { "change.txt": Buffer.from("change\n") });
  const record = (h: Harness) => join(h.root, "cache", "quill", "gemini.reset");
  const providers = (h: Harness) => {
    const log = join(h.root, "providers");
    return existsSync(log) ? read(log).trim().split("\n") : [];
  };
  const notice = /Gemini usage limit reached; switching to Codex until \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC\./;
  const clearLog = (h: Harness) => rmSync(join(h.root, "providers"), { force: true });

  // A limit without a reset time falls back and records nothing.
  const plain = new Harness(join(root, "plain"), "gemini");
  const first = plain.check(repo, plain.command(repo), false, { FAKE_LIMIT: "quota exhausted" });
  assert.deepEqual(providers(plain), ["agy", "codex"]);
  assert(!existsSync(record(plain)), "Recorded a limit with no reset time");
  assert(!notice.test(first.stdout.toString()));

  // A limit with a reset time is recorded as an absolute time.
  const limited = new Harness(join(root, "limited"), "gemini");
  const hours = 110 * 3600 + 9 * 60 + 9;
  const before = Math.floor(Date.now() / 1000);
  limited.check(repo, limited.command(repo), false, {
    FAKE_LIMIT: "quota exhausted. Resets in 110h9m9s",
  });
  assert.deepEqual(providers(limited), ["agy", "codex"]);
  const deadline = Number(read(record(limited)).trim());
  assert(deadline >= before + hours && deadline <= before + hours + 120, String(deadline));

  // Within the window agy is not called, and one notice line is printed.
  clearLog(limited);
  const second = limited.check(repo, limited.command(repo), false);
  assert.deepEqual(providers(limited), ["codex"]);
  const out = second.stdout.toString();
  assert.equal(out.split("\n").filter((line) => notice.test(line)).length, 1, out);

  // Without a fallback, it fails at once naming the reset time.
  const bare = new Harness(join(root, "bare"), "gemini");
  write(bare.config, read(bare.config) + "FALLBACK_PROVIDER=\n");
  mkdirSync(join(bare.root, "cache", "quill"), { recursive: true });
  write(record(bare), String(before + 3600) + "\n");
  const failed = bare.check(repo, bare.command(repo), true);
  assert.deepEqual(providers(bare), []);
  assert(/Gemini usage limit reached; resets at \d{4}-/.test(failed.stderr.toString()), failed.stderr.toString());

  // An expired record is ignored, and a success clears it.
  const expired = new Harness(join(root, "expired"), "gemini");
  mkdirSync(join(expired.root, "cache", "quill"), { recursive: true });
  write(record(expired), String(before - 60) + "\n");
  expired.check(repo, expired.command(repo), false);
  assert.deepEqual(providers(expired), ["agy"]);
  assert(!existsSync(record(expired)), "Success left the record");
}

export const cases: Record<string, (root: string) => void | Promise<void>> = {
  providerIsolation,
  providerResetRecord,
  prDiffThreshold,
  conciseMessages,
  commitBodyWrap,
  payloads,
  generatedDiffs,
  batches,
  cancel,
  supervisor_exits_successfully: supervisorExitsSuccessfully,
  terminal_ui: terminalUi,
  action_ui: actionUi,
  large_pr_digest: largePrDigest,
};

async function fakeProvider(args: string[]) {
  const provider = args.shift();
  if (provider === "agy" && args[0] === "usage") {
    console.log(JSON.stringify({ command: { data: { groups: [
      { name: "Gemini Models", buckets: [{ remaining_fraction: 1 }] },
    ] } } }));
    return;
  }
  const root = process.env.FAKE_STATE!,
    input = Buffer.from(await Bun.stdin.arrayBuffer()),
    prompt = provider === "agy"
      ? Buffer.from(JSON.parse(input.toString()).message.content)
      : input,
    db = new Database(join(root, "calls.db"));
  db.run("BEGIN IMMEDIATE");
  const { active, peak } = db
    .query("SELECT active, peak FROM state")
    .get() as any;
  db.query("UPDATE state SET active=?, peak=?").run(
    active + 1,
    Math.max(peak, active + 1),
  );
  const call = db
    .query("INSERT INTO calls(prompt) VALUES (?)")
    .run(prompt).lastInsertRowid;
  db.run("COMMIT");
  write(join(root, `prompt-${call}`), prompt);
  {
    const log = join(root, "providers");
    write(log, (existsSync(log) ? read(log) : "") + provider + "\n");
  }
  if (process.env.FAKE_RECORD_INVOCATION) {
    const cwd = process.cwd();
    const instructionFile = args.find((arg) => arg.startsWith("model_instructions_file="));
    write(join(root, "invocation"), JSON.stringify({
      args, cwd, files: readdirSync(cwd), codexHome: process.env.CODEX_HOME,
      instructions: instructionFile && read(instructionFile.slice("model_instructions_file=".length)),
    }));
  }
  if (process.env.FAKE_BLOCK) {
    if (provider === "agy") write(join(root, "agy-cwd"), process.cwd());
    const child = spawn(
      process.execPath,
      [
        "--no-env-file",
        "--config=/dev/null",
        "-e",
        `process.on('SIGTERM',()=>{}); process.on('SIGINT',()=>{}); console.log('ready'); setInterval(()=>{}, 300000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((resolve) => child.stdout.once("data", resolve));
    write(join(root, "pids"), JSON.stringify([process.pid, child.pid]));
    await new Promise(() => {});
  }
  await sleep(Number(process.env.FAKE_DELAY ?? "0.03") * 1000);
  if (process.env.FAKE_LIMIT && provider === "agy") {
    console.log(JSON.stringify({ event: "result", result: { status: "ERROR", response: "", error: process.env.FAKE_LIMIT } }));
    process.exit(1);
  }
  if (process.env.FAKE_FAIL) {
    console.error("ordinary provider failure");
    process.exit(7);
  }
  const response = prompt.includes("Summarize this portion")
    ? "- Preserve the requested change across files.\n"
    : process.env.FAKE_RESPONSE ??
      "Describe the complete change\n\nPreserve behavior and update assets.\n";
  if (args.includes("-o")) write(args[args.indexOf("-o") + 1], response);
  else if (provider === "agy")
    console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response } }));
  else process.stdout.write(response);
  db.run("UPDATE state SET active=active-1");
  db.close();
}
function fakeGit(args: string[]) {
  const command = args[0] === "-C" ? args[2] : args[0],
    root = process.env.FAKE_STATE!;
  if (command !== "commit" && command !== "push") {
    const result = spawnSync(process.env.REAL_GIT!, args, { stdio: "inherit" });
    process.exit(result.status ?? 1);
  }
  const log = join(root, "git-actions");
  write(log, (existsSync(log) ? read(log) : "") + command + "\n");
  if (command === "commit")
    write(join(root, "committed-message"), read(args[args.indexOf("-F") + 1]));
  if (process.env.FAKE_ACTION === `${command}-failed`) {
    console.error("Fake action failure");
    process.exit(7);
  }
  console.log(`Fake ${command} completed; Git state untouched`);
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--fake-provider") await fakeProvider(args.slice(1));
  else if (args[0] === "--fake-gh") {
    assert.deepEqual(args.slice(1, 3), ["repo", "view"]);
    console.log("test/repo");
  } else if (args[0] === "--fake-git") fakeGit(args.slice(1));
  else {
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
      console.log(`usage: test_large_context.ts [-h] [--staged-repo STAGED_REPO] [--list-cases |\n                             --case {${Object.keys(cases).join(",")}}]\n\nOffline CLI regression checks. No real providers, commits, or installation.\n\noptions:\n  -h, --help            show this help message and exit\n  --staged-repo STAGED_REPO\n  --list-cases\n  --case {${Object.keys(cases).join(",")}}`);
      process.exit(0);
    }
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--staged-repo" || args[i] === "--case") {
        if (!args[++i]) throw new Error("Missing argument value");
      } else if (args[i] !== "--list-cases")
        throw new Error(`Unknown argument: ${args[i]}`);
    }
    if (args.includes("--list-cases") && args.includes("--case"))
      throw new Error("--list-cases and --case are mutually exclusive");
    if (args.includes("--list-cases")) {
      console.log(Object.keys(cases).join("\n"));
      process.exit(0);
    }
    const selected = args.includes("--case")
      ? args[args.indexOf("--case") + 1]
      : undefined;
    if (selected && !Object.hasOwn(cases, selected))
      throw new Error(`Unknown case: ${selected}`);
    const root = mkdtempSync(join(tmpdir(), "quill-context-check-"));
    try {
      for (const name of selected ? [selected] : Object.keys(cases)) {
        const caseRoot = join(root, name);
        mkdirSync(caseRoot);
        await cases[name](caseRoot);
      }
      if (args.includes("--staged-repo"))
        staged(root, resolve(args[args.indexOf("--staged-repo") + 1]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
