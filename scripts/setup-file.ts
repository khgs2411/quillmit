import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOOK = "pre-pr";
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

type SetupFile = { hooks?: { [HOOK]?: string[] } };

function validateCommand(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("pre-pr requires a non-empty string for each command.");
  if (INVISIBLE.test(value))
    throw new Error("pre-pr command contains control or invisible formatting characters.");
}

function validateObject(value: unknown, name: string, allowedKey: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== allowedKey)
      throw new Error(`Unknown ${name === "hooks" ? "hook" : "key"} in ${name}: ${JSON.stringify(key)}.`);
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
        const name = JSON.stringify(key).replace(new RegExp(INVISIBLE.source, "gu"),
          character => `\\u{${character.codePointAt(0)!.toString(16)}}`);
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
  validateObject(setup, "quill.json", "hooks");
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

function main(args: string[]) {
  const commands: string[] = [];
  let repo: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--hook") {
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
  init(resolveRepo(repo ?? process.cwd()), commands);
}

try {
  main(process.argv.slice(3));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
