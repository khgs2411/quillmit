import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

export const fixtureDirectory = join(import.meta.dir, "..", "test_fixtures", "cost");
export type GhCall = { args: string[]; stdout: string; stderr: string; status: number; body?: string };
export type GhFixture = { issue: number; repository: string; parents?: number[]; sibling?: number } &
  Record<"quill" | "baseline", GhCall[]>;

export function ghFixturePath(id: string) {
  return join(fixtureDirectory, `${id}.json`);
}

export function readGhFixture(id: string): GhFixture {
  return JSON.parse(readFileSync(ghFixturePath(id), "utf8"));
}

export function ghProxy(bin: string, state: string, replies?: GhCall[], liveGh?: string) {
  writeFileSync(join(bin, "gh"), '#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$COST_GH_SCRIPT" "$@"\n', { mode: 0o755 });
  const log = join(state, "gh.jsonl");
  const replay = join(state, "replies.json");
  writeFileSync(log, "");
  writeFileSync(replay, JSON.stringify(replies ?? []));
  return {
    env: { COST_GH_SCRIPT: import.meta.path, COST_GH_LOG: log, COST_GH_REPLAY: replay, COST_GH_LIVE: liveGh ?? "" },
    calls: (): GhCall[] => readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line)),
  };
}

function liveRead(args: string[]): boolean {
  if (args[0] === "issue" && args[1] === "view") {
    return args.length === 5 && args[3] === "--json" && args[4] === "number,title,state,subIssues,blockedBy";
  }
  // gh uses POST for GraphQL reads too. Forward only one explicitly read-only operation.
  return args[0] === "api" && args[1] === "graphql" && args[2] === "-f" &&
    /^query=\s*query\b/.test(args[3] ?? "") && !/\bmutation\b/.test(args[3]) &&
    (args.length === 4 || (args.length === 10 &&
      args.slice(4).join(" ").match(/^-F owner=\{owner\} -F repo=\{repo\} -F number=[1-9][0-9]*$/) !== null));
}

function proxyMain(args: string[]) {
  const { COST_GH_LOG: log, COST_GH_REPLAY: replay, COST_GH_LIVE: liveGh } = process.env;
  if (!log || !replay) throw new Error("Missing cost replay configuration");
  let reply: GhCall;
  if (liveGh) {
    if (!liveRead(args)) throw new Error(`Refusing to forward non-read-only gh call: ${args.join(" ")}`);
    const result = spawnSync(liveGh, args, { encoding: "utf8", maxBuffer: Infinity });
    if (result.error) throw result.error;
    reply = { args, stdout: result.stdout, stderr: result.stderr, status: result.status ?? 1 };
  } else {
    const index = readFileSync(log, "utf8").split("\n").length - 1;
    const expected: GhCall | undefined = JSON.parse(readFileSync(replay, "utf8"))[index];
    const actualArgs = args.map(arg => arg.replaceAll(dirname(log), "<fixture>"));
    const bodyIndex = args.indexOf("--body-file");
    const body = bodyIndex < 0 ? undefined : readFileSync(args[bodyIndex + 1], "utf8");
    if (bodyIndex >= 0) actualArgs[bodyIndex + 1] = "<body-file>";
    if (!expected || JSON.stringify(expected.args) !== JSON.stringify(actualArgs) || expected.body !== body) {
      throw new Error(`Unexpected gh call #${index + 1}: ${args.join(" ")}`);
    }
    reply = expected;
  }
  appendFileSync(log, JSON.stringify(reply) + "\n");
  process.stdout.write(reply.stdout);
  process.stderr.write(reply.stderr);
  process.exitCode = reply.status;
}

if (import.meta.main) {
  try {
    proxyMain(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
