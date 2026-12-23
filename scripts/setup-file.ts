import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOOK = "pre-pr";
const APPROVAL_KEY = "quill.approved-pre-pr";
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

type SetupFile = { hooks?: { [HOOK]?: string[] }; "branch-names"?: string[]; "refused-lines"?: string[] };

function escapeInvisible(text: string): string {
  return text.replace(new RegExp(INVISIBLE.source, "gu"),
    character => `\\u{${character.codePointAt(0)!.toString(16)}}`);
}

function validatePatterns(value: unknown, key: string): void {
  if (!Array.isArray(value)) throw new Error(`${key} must be a list of patterns.`);
  for (const pattern of value) {
    if (typeof pattern !== "string" || !pattern.length)
      throw new Error(`${key} requires a non-empty string for each pattern: ${escapeInvisible(JSON.stringify(pattern))}.`);
    if (INVISIBLE.test(pattern))
      throw new Error(`${key} pattern contains control or invisible formatting characters: ${escapeInvisible(JSON.stringify(pattern))}.`);
    try {
      new RegExp(pattern);
    } catch {
      throw new Error(`Invalid expression in ${key}: ${JSON.stringify(pattern)}.`);
    }
  }
}

function validateCommand(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("pre-pr requires a non-empty string for each command.");
  if (INVISIBLE.test(value))
    throw new Error("pre-pr command contains control or invisible formatting characters.");
}

function validateObject(value: unknown, name: string, ...allowedKeys: string[]): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object.`);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      if (INVISIBLE.test(key)) throw new Error(`Unknown key in ${name} contains control or invisible formatting characters.`);
      throw new Error(`Unknown ${name === "hooks" ? "hook" : "key"} in ${name}: ${JSON.stringify(key)}.`);
    }
  }
}

function rejectRepeatedKeys(source: string): void {
  const objects: Set<string>[] = [];
  // The JSON parser has already checked syntax. Consume entire string tokens
  // so braces and colons within command strings cannot be mistaken for keys.
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === "{") {
      objects.push(new Set());
    } else if (token === "}") {
      objects.pop();
    } else if (token.endsWith(":")) {
      const key: string = JSON.parse(token.slice(0, -1));
      const keys = objects.at(-1)!;
      if (keys.has(key)) {
        const name = escapeInvisible(JSON.stringify(key));
        throw new Error(`Repeated key in quill.json: ${name}.`);
      }
      keys.add(key);
    }
  }
}

function readSetup(path: string): SetupFile | undefined {
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const bytes = readFileSync(path);
  let source: string;
  let setup: unknown;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    setup = JSON.parse(source);
  } catch {
    throw new Error("Invalid JSON in quill.json.");
  }
  rejectRepeatedKeys(source);
  validateObject(setup, "quill.json", "hooks", "branch-names", "refused-lines");
  if (Object.hasOwn(setup, "branch-names")) validatePatterns(setup["branch-names"], "branch-names");
  if (Object.hasOwn(setup, "refused-lines")) validatePatterns(setup["refused-lines"], "refused-lines");
  if (Object.hasOwn(setup, "hooks")) {
    validateObject(setup.hooks, "hooks", HOOK);
    if (Object.hasOwn(setup.hooks, HOOK)) {
      const commands = setup.hooks[HOOK];
      if (!Array.isArray(commands)) throw new Error("pre-pr must be a list of commands.");
      for (const command of commands) validateCommand(command);
    }
  }
  return setup as SetupFile;
}

function init(repo: string, commands: string[]) {
  const path = join(repo, "quill.json");
  const existing = readSetup(path);
  const setup = existing ?? { hooks: { [HOOK]: [] } };
  const current = setup.hooks?.[HOOK] ?? [];
  const additions = commands.filter((command, index) =>
    !current.includes(command) && commands.indexOf(command) === index);
  if (!existing || additions.length) {
    setup.hooks = { [HOOK]: [...current, ...additions] };
    // Replace within the worktree, even if the existing file is a symlink.
    const directory = mkdtempSync(join(repo, ".quill-init-"));
    try {
      const temporary = join(directory, "quill.json");
      writeFileSync(temporary, JSON.stringify(setup, null, 2) + "\n");
      renameSync(temporary, path);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  console.log(path);
}

function resolveRepo(repo: string): string {
  const result = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--show-toplevel"]);
  if (result.exitCode !== 0) throw new Error(`Not inside a Git repository: ${repo}`);
  return result.stdout.toString().replace(/\n$/, "");
}

function getCommands(repo: string): string[] {
  return readSetup(join(repo, "quill.json"))?.hooks?.[HOOK] ?? [];
}

function getApprovals(repo: string): Set<string> {
  const result = Bun.spawnSync(["git", "-C", repo, "config", "--local", "--no-includes", "--null", "--get-all", APPROVAL_KEY]);
  if (result.exitCode === 1 && !result.stderr.length) return new Set();
  if (result.exitCode !== 0) throw new Error("Could not read local pre-pr approvals.");
  const values = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
  return new Set(values.split("\0").slice(0, -1));
}

function approve(repo: string) {
  const commands = getCommands(repo);
  for (const command of new Set(commands)) {
    // An exact match updates an existing approval or adds it under Git's config lock.
    const result = Bun.spawnSync(["git", "-C", repo, "config", "--local", "--fixed-value",
      "--replace-all", "--", APPROVAL_KEY, command, command], { stderr: "inherit" });
    if (result.exitCode !== 0) throw new Error("Could not record local pre-pr approval.");
    console.log(command);
  }
}

function checkApprovals(repo: string) {
  const commands = getCommands(repo);
  if (!commands.length) return;
  const approved = getApprovals(repo);
  const unapproved = commands.filter(command => !approved.has(command));
  if (unapproved.length) {
    throw new Error("Pull request blocked: pre-pr is not approved in this clone. Review these commands, then run quill approve:\n" + unapproved.join("\n"));
  }
  // Only these validated, approved command strings reach the shell runner.
  console.log(commands.join("\n"));
}

function checkBranchName(repo: string, branch: string, bypass: string) {
  const patterns = readSetup(join(repo, "quill.json"))?.["branch-names"] ?? [];
  if (bypass === "1" || !patterns.length ||
      patterns.some(pattern => new RegExp(`^(?:${pattern})$`).test(branch))) return;
  throw new Error(`Branch name blocked: ${escapeInvisible(branch)} matches none of quill.json's branch-names:\n` +
    patterns.join("\n") + "\nRename it, or pass --any-name if the user chose this name.");
}

function getRefusedPatterns(repo: string): RegExp[] {
  return (readSetup(join(repo, "quill.json"))?.["refused-lines"] ?? [])
    .map(pattern => new RegExp(pattern, "i"));
}

function getRefusedLines(text: string, patterns: RegExp[]): string[] {
  const lines = text.split(/\r\n|[\r\n\u2028\u2029]/);
  if (lines.at(-1) === "") lines.pop();
  return lines.filter(line => patterns.some(pattern => pattern.test(line)));
}

function readGit(repo: string, args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error("Could not read Git history for refused-lines.");
  return result.stdout.toString();
}

function getRemoteBases(repo: string, base: string): string[] {
  const remotes = readGit(repo, ["remote"]).trim().split("\n").filter(Boolean);
  const refs = new Set(readGit(repo, ["for-each-ref", "--format=%(refname)", "refs/remotes/"]).trim().split("\n"));
  const bases = remotes.map(remote => `refs/remotes/${remote}/${base}`).filter(ref => refs.has(ref));
  if (!bases.length)
    throw new Error(`Pull request blocked: ${base} has no local remote-tracking branch. Run git fetch first.`);
  return bases;
}

function checkCommitLines(repo: string, heading: string, head: string, base: string, draft: boolean) {
  const patterns = getRefusedPatterns(repo);
  if (!patterns.length) return;
  const bases = draft ? getRemoteBases(repo, base) : [base];
  const log = readGit(repo, ["log", "--no-show-signature", "--no-notes", "-z", "--format=%h%x00%s%x00%B", head, "--not", ...bases, "--"]);
  const fields = log.split("\0");
  const refused: string[] = [];
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [hash, subject, body] = fields.slice(index, index + 3);
    const lines = getRefusedLines(body, patterns);
    if (lines.length) refused.push(`  ${hash} ${escapeInvisible(subject)}`, ...lines.map(line => `    ${escapeInvisible(line)}`));
  }
  if (refused.length)
    throw new Error(`${heading} blocked: quill.json refuses these lines. Reword the commits, then retry:\n` + refused.join("\n"));
}

function checkPullRequestLines(repo: string, title: string, bodyPath: string) {
  const patterns = getRefusedPatterns(repo);
  if (!patterns.length) return;
  const lines = getRefusedLines(title + "\n" + readFileSync(bodyPath, "utf8"), patterns);
  if (lines.length)
    throw new Error("Pull request blocked: quill.json refuses these lines in the pull request text:\n" +
      lines.map(line => `    ${escapeInvisible(line)}`).join("\n"));
}

function main(action: string, args: string[]) {
  if (action === "branch-name") {
    checkBranchName(resolveRepo(args[0]), args[1], args[2]);
    return;
  }
  if (action === "commit-lines") {
    checkCommitLines(resolveRepo(args[0]), args[1], args[2], args[3], args[4] === "draft");
    return;
  }
  if (action === "pr-lines") {
    checkPullRequestLines(resolveRepo(args[0]), args[1], args[2]);
    return;
  }
  const commands: string[] = [];
  let repo: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--hook" && action === "init") {
      const hook = args[++index];
      const command = args[++index];
      if (hook !== HOOK) throw new Error("Unknown hook. Use --hook pre-pr \"<command>\".");
      validateCommand(command);
      commands.push(command);
    } else if (arg.startsWith("-") || repo !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    } else {
      repo = arg;
    }
  }
  const root = resolveRepo(repo ?? process.cwd());
  switch (action) {
    case "init": init(root, commands); break;
    case "approve": approve(root); break;
    case "check": checkApprovals(root); break;
    case "validate": readSetup(join(root, "quill.json")); break;
    default: throw new Error(`Unknown setup file action: ${action}`);
  }
}

try {
  main(process.argv[2], process.argv.slice(3));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
