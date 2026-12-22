/** Issue command contracts through real quill and a fake gh. No network. */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repository = { nameWithOwner: "example/project" };
const outside = { nameWithOwner: "other/project" };
const page = <T>(nodes: T[], totalCount = nodes.length) => ({ nodes, totalCount });
const pullRequest = (number: number, repo = repository) => ({ number, repository: repo });
const linkedBranch = (name: string, repo = repository) => ({ ref: { name, repository: repo } });
const issue = (number: number, title: string, extra = {}) => ({
  number, title, repository, state: "OPEN", stateReason: null, body: "", status: null,
  assignees: page([]), linkedBranches: page([]), closedByPullRequestsReferences: page([]),
  blockedBy: page([]), issueDependenciesSummary: { blockedBy: 0 }, subIssues: page([]), ...extra,
});
const closed = { state: "CLOSED", stateReason: "COMPLETED" };
const notPlanned = { state: "CLOSED", stateReason: "NOT_PLANNED" };
const root = issue(428, "Root", {
  subIssues: page([
    issue(429, "Finished", { ...closed, blockedBy: page([issue(4, "Blocker", closed)]), subIssues: page([issue(431, "Hidden")]) }),
    issue(430, "Parent", { blockedBy: page([issue(429, "Finished", closed)]), subIssues: page([
      issue(432, "First", { body: "Read [this](https://example.org).\n\nThen continue.\r\n \t\r\n" }),
      issue(433, "Second", { repository: outside, linkedBranches: page([linkedBranch("feature/blocked", outside)]), blockedBy: page([
        issue(432, "First"), issue(429, "Finished", closed), issue(55, "External", { repository: outside }),
      ]), issueDependenciesSummary: { blockedBy: 2 } }),
    ]) }),
    issue(434, "Dropped", notPlanned),
  ]),
});
const treeResponse = (node: unknown) => ({ data: { repository: { issue: node } } });

type Reply = { response?: unknown; stderr?: string; status?: number };
type Call = { args: string[]; cwd: string; input?: string };
class Fixture {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "quill-issue-")));
  bin = join(this.directory, "bin");
  log = join(this.directory, "calls");
  env = { ...process.env, PATH: this.bin, ISSUE_FIXTURE: this.directory, GH_REPO: "example/project" };

  constructor(replies: Reply[]) {
    mkdirSync(this.bin);
    for (const tool of ["bun", "cat", "dirname", "tr"]) symlinkSync(Bun.which(tool)!, join(this.bin, tool));
    writeFileSync(this.log, "");
    writeFileSync(join(this.directory, "replies"), JSON.stringify(replies));
    if (replies.length) {
      writeFileSync(join(this.bin, "gh"),
        "#!/bin/sh\nexec bun --no-env-file --config=/dev/null " +
        '"$ISSUE_TEST_SCRIPT" --fake-gh "$@"\n', { mode: 0o755 });
    }
  }

  run(args: string[], expected: { stdout?: string; stderr?: string; status?: number } = {}, input?: string) {
    const result = Bun.spawnSync([join(import.meta.dir, "quill"), "issue", ...args], {
      cwd: this.directory, env: { ...this.env, ISSUE_TEST_SCRIPT: import.meta.path },
      stdout: "pipe", stderr: "pipe", stdin: input === undefined ? "ignore" : Buffer.from(input),
    });
    assert.equal(result.exitCode, expected.status ?? 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), expected.stdout ?? "");
    assert.equal(result.stderr.toString(), expected.stderr ?? "");
  }

  calls(): Call[] {
    return readFileSync(this.log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  }
}

function fixture(replies: Reply[], verify: (f: Fixture) => void) {
  const f = new Fixture(replies);
  try { verify(f); }
  finally { rmSync(f.directory, { recursive: true, force: true }); }
}

function fakeGh(args: string[]) {
  const directory = process.env.ISSUE_FIXTURE!;
  const log = join(directory, "calls");
  const index = readFileSync(log, "utf8").split("\n").length - 1;
  const input = args.includes("--body-file=-") ? readFileSync(0, "utf8") : undefined;
  appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(), input }) + "\n");
  const reply: Reply = JSON.parse(readFileSync(join(directory, "replies"), "utf8"))[index];
  assert(reply, `Unexpected gh call: ${args.join(" ")}`);
  if (reply.response !== undefined) console.log(JSON.stringify(reply.response));
  if (reply.stderr) process.stderr.write(reply.stderr);
  process.exitCode = reply.status ?? 0;
}

const parent = { number: 430, id: "parent-id", repository };
const grandparent = { number: 428, id: "grandparent-id", repository };
const target = { number: 432, id: "child-id", state: "OPEN", repository, parent };
const parentRead = (state: string, ...children: { state: string; stateReason: string }[]) => ({
  response: { data: { node: { ...parent, state, parent: grandparent, subIssues: page(children) } } },
});
const grandparentRead = {
  response: { data: { node: { ...grandparent, state: "OPEN", parent: null, subIssues: page([closed, target]) } } },
};
const closeReply = { response: { data: { closeIssue: { issue: { state: "CLOSED" } } } } };

const options = [
  { id: "q", name: "Queued", category: { key: "planned" } },
  { id: "a", name: "Active", category: { key: "started" } },
  { id: "r", name: "Under review", category: { key: "started" } },
];
const statusRead = (issues: object) => ({
  response: { data: { repository: { planningStatuses: page(options), ...issues } } },
});
const statusWrite = (...ids: string[]) => ({
  response: { data: Object.fromEntries(ids.map(id => [id, { issue: { status: { id: "a" } } }])) },
});
const one = { i12: { id: "first", status: null } };
const batchNumbers = Array.from({ length: 45 }, (_, i) => 100 - i);
const batchIssues = Object.fromEntries(batchNumbers.map(n => [`i${n}`, { id: `id-${n}`, status: null }]));
const batchChunks = [batchNumbers.slice(0, 20), batchNumbers.slice(20, 40), batchNumbers.slice(40)];
const batchReply = (numbers: number[]) => statusWrite(...numbers.map(n => `i${n}`));
const batchOutput = (numbers: number[]) => numbers.map(n => `#${n} none → Active\n`).join("");

const startRead = (ids: string[], state = "OPEN", parentIssue: typeof parent | null = null, statusOptions = options) => ({
  response: { data: { viewer: { id: "me" }, repository: {
    planningStatuses: page(statusOptions),
    i12: { ...one.i12, number: 12, repository, parent: parentIssue, state, assignees: page(ids.map(id => ({ id }))) },
  } } },
});
const claimReply = () => {
  const reply = statusWrite("i12");
  Object.assign(reply.response.data, { addAssigneesToAssignable: { assignable: { assignees: page([{ id: "me" }]) } } });
  return reply;
};
const statusParentRead = (ref: typeof parent, next: typeof parent | null, status: typeof options[number] | null, state = "OPEN") => ({
  response: { data: { node: { ...ref, parent: next, state, status } } },
});

const outline = "#428 [ ] Root\n  #429 [x] Finished\n  #430 [ ] Parent\n    #432 [ ] First\n    other/project#433 [ ] Second (blocked by #432, other/project#55)\n  #434 [-] Dropped\n";
const cases: Record<string, () => void> = {
  statusBatch() {
    fixture([statusRead({ ...one, i13: { id: "second", status: options[0] }, i14: { id: "third", status: options[2] } }),
      statusWrite("i12", "i13", "i14")], f => {
      f.run(["status", "12,13,14", "Active"], { stdout: "#12 none → Active\n#13 Queued → Active\n#14 Under review → Active\n" });
      const calls = f.calls();
      assert.equal(calls.length, 2);
      const [read, write] = calls.map(call => call.args.join(" "));
      assert.match(read, /api graphql .*query=[\s\S]*planningStatuses\(first: 100\)/);
      assert.equal(read.match(/planningStatuses/g)?.length, 1);
      assert.match(write, /mutation/);
      for (const [n, id] of [[12, "first"], [13, "second"], [14, "third"]]) {
        assert(read.includes(`i${n}: issue(number: ${n})`));
        assert(write.includes(`i${n}: setIssueStatus(input: { issueId: $i${n}, statusId: $status })`));
        assert(write.includes(`i${n}=${id}`));
      }
      assert(write.includes("status=a"));
    });
  },
  statusCase() {
    fixture([statusRead(one), statusWrite("i12")], f => {
      f.run(["status", "12", "aCtIvE"], { stdout: "#12 none → Active\n" });
      assert(f.calls()[1].args.includes("status=a"));
    });
  },
  statusChunks() {
    fixture([statusRead(batchIssues), ...batchChunks.map(batchReply)], f => {
      f.run(["status", batchNumbers.join(","), "Active"], { stdout: batchOutput(batchNumbers) });
      const [read, ...writes] = f.calls();
      const readQuery = read.args.find(arg => arg.startsWith("query="))!;
      for (const n of batchNumbers) assert(readQuery.includes(`i${n}: issue(number: ${n})`));
      assert.equal(writes.length, 3);
      for (const [index, write] of writes.entries()) {
        const query = write.args.find(arg => arg.startsWith("query="))!;
        assert.deepEqual([...query.matchAll(/i(\d+): setIssueStatus/g)].map(match => Number(match[1])), batchChunks[index]);
        assert.deepEqual(write.args.filter(arg => /^i\d+=/.test(arg)), batchChunks[index].map(n => `i${n}=id-${n}`));
        assert(write.args.includes("status=a"));
      }
    });
  },
  statusChunkFailure() {
    fixture([statusRead(batchIssues), batchReply(batchChunks[0]), { status: 1, stderr: "gh: resource limit exceeded\n" }], f => {
      f.run(["status", batchNumbers.join(","), "Active"], {
        stdout: batchOutput(batchChunks[0]), status: 1,
        stderr: `gh: resource limit exceeded\nStatus failed: gh exited 1 on ${batchChunks[1].map(n => `#${n}`).join(",")}.\n`,
      });
      assert.equal(f.calls().length, 3);
    });
  },
  statusMissingLateIssue() {
    fixture([statusRead({ ...batchIssues, i56: null })], f => {
      f.run(["status", batchNumbers.join(","), "Active"], { status: 1, stderr: "Issue #56 not found.\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  statusUnknown() {
    fixture([statusRead(one)], f => {
      f.run(["status", "12", "Missing"], { status: 1, stderr: "Unknown Status 'Missing'. Options: Queued, Active, Under review.\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  start() {
    fixture([startRead([]), claimReply()], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n" });
      const calls = f.calls();
      assert.equal(calls.length, 2);
      const [read, write] = calls.map(call => call.args.join(" "));
      assert(read.includes("viewer { id }") && read.includes("category { key }"));
      assert(read.includes("assignees(first: 100)") && read.includes("state"));
      assert(write.includes("addAssigneesToAssignable(input: { assignableId: $i12, assigneeIds: [$viewer] })"));
      assert(write.includes("viewer=me") && write.includes("status=a") && write.includes("setIssueStatus"));
    });
  },
  startParents() {
    const top = { number: 420, id: "top-id", repository };
    fixture([
      startRead([], "OPEN", parent), claimReply(),
      statusParentRead(parent, grandparent, options[0]), statusWrite("i430"),
      statusParentRead(grandparent, top, null), statusWrite("i428"),
      statusParentRead(top, null, options[0]), statusWrite("i420"),
    ], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n#430 Queued → Active\n#428 none → Active\n#420 Queued → Active\n" });
      const calls = f.calls();
      assert.equal(calls.length, 8);
      const query = calls[0].args.find(arg => arg.startsWith("query="))!;
      assert.match(query, /parent\s*\{\s*id number repository\s*\{\s*nameWithOwner/);
      assert(calls[1].args.join(" ").includes("addAssigneesToAssignable"));
      for (const [index, ref] of [parent, grandparent, top].entries()) {
        const [read, write] = calls.slice(2 + index * 2, 4 + index * 2);
        assert(read.args.includes(`id=${ref.id}`));
        assert.match(read.args.join(" "), /status\s*\{ name category \{ key \} \}/);
        assert(write.args.includes(`i${ref.number}=${ref.id}`) && write.args.includes("status=a"));
        assert(write.args.join(" ").includes("setIssueStatus"));
        assert(!write.args.join(" ").includes("addAssignees"));
      }
    });
  },
  startSkipsStartedParent() {
    fixture([
      startRead(["me"], "OPEN", parent), statusWrite("i12"),
      statusParentRead(parent, grandparent, options[2]),
      statusParentRead(grandparent, null, options[0]), statusWrite("i428"),
    ], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n#428 Queued → Active\n" });
      const calls = f.calls();
      assert.equal(calls.length, 5);
      assert(calls[3].args.includes("id=grandparent-id"));
      assert(calls[4].args.includes("i428=grandparent-id"));
    });
  },
  startStopsAtClosedParent() {
    fixture([
      startRead([], "OPEN", parent), claimReply(), statusParentRead(parent, grandparent, options[0], "CLOSED"),
    ], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n" });
      assert.equal(f.calls().length, 3);
    });
  },
  startStopsAtForeignParent() {
    fixture([startRead([], "OPEN", { ...parent, repository: outside }), claimReply()], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n" });
      assert.equal(f.calls().length, 2);
    });
  },
  startParentFailureAndRetry() {
    fixture([
      startRead([], "OPEN", parent), claimReply(),
      statusParentRead(parent, grandparent, options[0]), statusWrite("i430"),
      statusParentRead(grandparent, null, options[0]), { status: 4, stderr: "gh: permission denied\n" },
      startRead(["me"], "OPEN", parent), statusWrite("i12"),
      statusParentRead(parent, grandparent, options[1]),
      statusParentRead(grandparent, null, options[0]), statusWrite("i428"),
    ], f => {
      f.run(["start", "12"], {
        stdout: "#12 none → Active\n#430 Queued → Active\n", status: 1,
        stderr: "gh: permission denied\nStart failed: gh exited 4 on #428.\n",
      });
      assert.equal(f.calls().length, 6);
      f.run(["start", "12"], { stdout: "#12 none → Active\n#428 Queued → Active\n" });
      assert.equal(f.calls().length, 11);
      assert(!f.calls()[7].args.join(" ").includes("addAssignees"));
    });
  },
  startUnconfirmed() {
    fixture([startRead([]), statusWrite("i12")], f => {
      f.run(["start", "12"], { status: 1, stderr: "Start failed: invalid gh response on #12.\n" });
    });
  },
  startMine() {
    fixture([startRead(["me"]), statusWrite("i12")], f => {
      f.run(["start", "12"], { stdout: "#12 none → Active\n" });
      const write = f.calls()[1].args.join(" ");
      assert(!write.includes("addAssignees") && write.includes("setIssueStatus"));
    });
  },
  startClosed() {
    fixture([startRead([], "CLOSED", parent)], f => {
      f.run(["start", "12"], { status: 1, stderr: "Start blocked: #12 is closed.\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  startAssigned() {
    for (const ids of [["other"], ["me", "other"]]) fixture([startRead(ids, "OPEN", parent)], f => {
      f.run(["start", "12"], { status: 1, stderr: "Start blocked: #12 is assigned to someone else.\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  startNoStartedOption() {
    fixture([startRead([], "OPEN", parent, [options[0]])], f => {
      f.run(["start", "12"], { status: 1, stderr: "Start blocked: no Status in the started category.\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  outline() {
    fixture(Array.from({ length: 3 }, () => ({ response: treeResponse(root) })), f => {
      f.run(["tree", "428"], { stdout: outline });
      f.run(["tree", "428", "--all"], { stdout: outline.replace("Finished\n", "Finished\n    #431 [ ] Hidden\n") });
      f.run(["tree", "428", "--bodies"], {
        stdout: outline.replace("First\n", "First\n      | Read [this](https://example.org).\n      | \n      | Then continue.\n"),
      });
      const calls = f.calls();
      assert.equal(calls.length, 3);
      assert.deepEqual(calls[1], calls[0]);
      assert.deepEqual(calls[2], calls[0]);
      assert.equal(calls[0].cwd, f.directory);
      const { args } = calls[0];
      assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
      for (const field of ["owner={owner}", "repo={repo}", "number=428"]) assert(args.includes(field));
      const query = args.find(arg => arg.startsWith("query="))!;
      assert.equal([...query.matchAll(/subIssues\(first: 100\)/g)].length, 2);
      assert.match(query, /blockedBy\(first: 20\)/);
    });
  },
  truncation() {
    fixture([{ response: treeResponse(issue(428, "Root", {
      blockedBy: page([issue(1, "Blocker")], 22),
      subIssues: page([issue(2, "Child")], 101),
    })) }], f => {
      f.run(["tree", "428"], {
        stdout: "#428 [ ] Root (blocked by #1)\n  … 21 more not shown\n  … 100 more not shown\n  #2 [ ] Child\n",
      });
      assert.equal(f.calls().length, 1);
    });
  },
  failures() {
    fixture([], f => f.run(["tree", "428"], { stderr: "quill issue needs the GitHub CLI (gh).\n", status: 1 }));
    fixture([
      { response: { ...treeResponse(null), errors: [{ type: "NOT_FOUND", path: ["repository", "issue"] }] }, stderr: "gh: Could not resolve issue\n", status: 1 },
      { stderr: "gh: network error\n", status: 7 },
      { response: { errors: "rate limit exceeded" }, stderr: "gh: rate limit exceeded\n", status: 1 },
    ], f => {
      f.run(["tree", "428"], { stderr: "Issue #428 not found.\n", status: 1 });
      f.run(["tree", "428"], { stderr: "gh: network error\nTree failed: gh exited 7 on #428.\n", status: 1 });
      f.run(["tree", "428"], { stderr: "gh: rate limit exceeded\nTree failed: gh exited 1 on #428.\n", status: 1 });
    });
  },
  usage() {
    fixture([], f => {
      const usage = "Usage:\n  quill issue tree <number> [--ready] [--bodies] [--all]\n  quill issue close <number> [--reason completed|not-planned] [--comment-file <path>|-] [--cascade]\n  quill issue move <number> (--after <sibling> | --before <sibling>)\n  quill issue status <number>[,<number>...] <name>\n  quill issue start <number>\n  quill issue --help\n\n--ready skips leaves with assignees or linked work (claimed:).\nIt skips leaves in the started Status category and names them on started: unless\nclaimed. Started second-level parents with unfinished sub-issues also appear there.\nThe root and first-level parents still group their ready sub-issues.\nIt ends with a finished, still open: line for open parents with all sub-issues closed.\nstatus validates all issues first, then writes and prints in chunks of at most 20.\nA failed chunk stops the command and names its issues.\nstart claims the issue, then moves open parents in the same repository to the\nstarted Status without assigning them. It skips parents already started and\nstops at a closed or cross-repository parent. Each moved parent prints a transition.\nRerun start to repair a failed parent walk; the claim stays.\n";
      f.run(["--help"], { stdout: usage });
      f.run(["tree", "428", "--repo", "here"], { stderr: usage, status: 1 });
      f.run(["tree", "-428"], { stderr: usage, status: 1 });
      f.run(["close", "432", "--reason", "duplicate"], { stderr: usage, status: 1 });
      f.run(["close", "432", "--comment-file"], { stderr: usage, status: 1 });
      f.run(["status", "12,", "Active"], { stderr: usage, status: 1 });
      f.run(["move", "432"], { stderr: usage, status: 1 });
      f.run(["move", "432", "--before", "433", "--after", "434"], { stderr: usage, status: 1 });
    });
  },
  ready() {
    const [finished, parent] = root.subIssues.nodes;
    const reopened = { ...root, subIssues: page([
      { ...finished, state: "OPEN", blockedBy: page([issue(4, "Blocker")]), issueDependenciesSummary: { blockedBy: 1 } },
      { ...parent, blockedBy: page([issue(429, "Finished")]), issueDependenciesSummary: { blockedBy: 1 } },
    ]) };
    fixture([
      { response: treeResponse(root) },
      { response: treeResponse(root) },
      { response: treeResponse(reopened) },
      { response: treeResponse(issue(428, "Root", { subIssues: page([issue(430, "Leaf")]) })) },
      { response: treeResponse({ ...root, issueDependenciesSummary: { blockedBy: 1 } }) },
    ], f => {
      f.run(["tree", "428", "--ready"], { stdout: "#430 Parent\n  #432 First\n" });
      f.run(["tree", "428", "--ready", "--all", "--bodies"], {
        stdout: "#430 Parent\n  #432 First\n    | Read [this](https://example.org).\n    | \n    | Then continue.\n",
      });
      f.run(["tree", "428", "--ready"], { stdout: "No ready issues under #428.\n" });
      f.run(["tree", "428", "--ready"], { stdout: "#428 Root\n  #430 Leaf\n" });
      f.run(["tree", "428", "--ready"], { stdout: "No ready issues under #428.\n" });
      assert.equal(f.calls().length, 5);
      const calls = f.calls();
      for (const call of calls) assert.deepEqual(call, calls[0]);
    });
  },
  startedLeaf() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Started", { status: options[1] }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nstarted: #430\n",
      });
      const calls = f.calls();
      assert.equal(calls.length, 1);
      const query = calls[0].args.find(arg => arg.startsWith("query="))!;
      assert.match(query, /fragment TreeIssue on Issue\s*\{[^]*?status\s*\{\s*name category\s*\{\s*key\s*\}\s*\}/);
    });
  },
  startedSecondLevelParents() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Parent", { subIssues: page([
        issue(439, "Unfinished", { status: options[1], subIssues: undefined, subIssuesSummary: { total: 2, completed: 1 } }),
        issue(432, "Unfinished with linked work", {
          repository: outside, status: options[2], linkedBranches: page([linkedBranch("feature/claimed")]),
          subIssues: undefined, subIssuesSummary: { total: 1, completed: 0 },
        }),
        issue(434, "Started leaf", { status: options[1], subIssues: undefined, subIssuesSummary: { total: 0, completed: 0 } }),
      ]) }),
      issue(429, "Started first-level leaf", { status: options[1] }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nstarted: #439, other/project#432, #434, #429\n",
      });
    });
  },
  startedGroupingParents() {
    const response = treeResponse(issue(428, "Root", { status: options[1], subIssues: page([
      issue(430, "Parent", { status: options[2], subIssues: page([
        issue(432, "Todo", { status: options[0] }),
      ]) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], { stdout: "#430 Parent\n  #432 Todo\n" });
    });
  },
  startedPrecedence() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Claimed", { status: options[1], assignees: page([{ login: "alex" }]) }),
      issue(431, "Started", { status: options[1] }),
      issue(433, "Parent", { subIssues: page([
        issue(441, "Finished", { status: options[2], subIssues: undefined, subIssuesSummary: { total: 1, completed: 1 } }),
      ]) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nclaimed: #430 (assignee @alex)\nstarted: #431\nfinished, still open: #441\n",
      });
    });
  },
  readyStatusCategories() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Todo", { status: options[0] }),
      issue(431, "Backlog", { status: { name: "Active", category: { key: "backlog" } } }),
      issue(432, "Custom started option", { status: { name: "Todo", category: { key: "started" } } }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], { stdout: "#428 Root\n  #430 Todo\n  #431 Backlog\nstarted: #432\n" });
    });
  },
  readyWithoutStatus() {
    fixture([{ response: treeResponse(root) }], f => {
      f.run(["tree", "428", "--ready"], { stdout: "#430 Parent\n  #432 First\n" });
    });
  },
  startedBlocked() {
    const blocked = { issueDependenciesSummary: { blockedBy: 1 } };
    const tree = issue(428, "Root", { subIssues: page([
      issue(430, "Blocked leaf", { ...blocked, status: options[1] }),
      issue(431, "Blocked parent", { ...blocked, subIssues: page([issue(432, "Started", { status: options[1] })]) }),
      issue(433, "Parent", { subIssues: page([
        issue(434, "Blocked second-level parent", { ...blocked, status: options[1], subIssues: undefined, subIssuesSummary: { total: 2, completed: 1 } }),
        issue(435, "Closed started issue", { ...closed, status: options[1] }),
      ]) }),
      issue(436, "Started", { status: options[1] }),
    ]) });
    fixture([{ response: treeResponse(tree) }, { response: treeResponse({ ...tree, ...blocked }) }], f => {
      f.run(["tree", "428", "--ready"], { stdout: "No ready issues under #428.\nstarted: #436\n" });
      f.run(["tree", "428", "--ready"], { stdout: "No ready issues under #428.\n" });
    });
  },
  claimed() {
    const [closedParent, parent, dropped] = root.subIssues.nodes;
    const [first, second] = parent.subIssues.nodes;
    for (const { links, label } of [
      { links: { assignees: page([{ login: "alex" }]) }, label: "assignee @alex" },
      {
        links: { closedByPullRequestsReferences: page([pullRequest(451)], 2), linkedBranches: page([linkedBranch("feature/ignored")]) },
        label: "pull request #451",
      },
      {
        links: { linkedBranches: page([linkedBranch("feature/first")], 2) },
        label: "branch feature/first",
      },
    ]) {
      const claimedRoot = { ...root, subIssues: page([
        closedParent, { ...parent, subIssues: page([{ ...first, ...links }, second]) }, dropped,
      ]) };
      fixture([{ response: treeResponse(claimedRoot) }], f => {
        f.run(["tree", "428", "--ready"], {
          stdout: `No ready issues under #428.\nclaimed: #432 (${label})\n`,
        });
        const calls = f.calls();
        assert.equal(calls.length, 1);
        const query = calls[0].args.find(arg => arg.startsWith("query="))!;
        assert.match(query, /assignees\(first: 1\) \{ nodes \{ login \} \}/);
        assert.match(query, /linkedBranches\(first: 1\)\s*\{\s*totalCount/);
        assert.match(query, /closedByPullRequestsReferences\(first: 1, includeClosedPrs: false\)\s*\{\s*totalCount/);
      });
    }
  },
  claimedAcrossRepositories() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Foreign PR", { closedByPullRequestsReferences: page([pullRequest(451, outside)]) }),
      issue(431, "Foreign branch", { repository: outside, linkedBranches: page([linkedBranch("feature/linked", outside)]) }),
      issue(432, "Ready"),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "#428 Root\n  #432 Ready\nclaimed: #430 (pull request other/project#451), other/project#431 (branch other/project:feature/linked)\n",
      });
      assert.equal(f.calls().length, 1);
    });
  },
  finishedParents() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(429, "Finished", { subIssues: page([issue(440, "Done", closed)]) }),
      issue(430, "Still open", { subIssues: page([issue(441, "Claimed", {
        linkedBranches: page([linkedBranch("feature/claimed")]),
      })]) }),
      issue(431, "Dropped", { repository: outside, subIssues: page([issue(442, "Dropped", notPlanned)]) }),
      issue(432, "Closed parent", { ...closed, subIssues: page([issue(443, "Done", closed)]) }),
      issue(433, "Incomplete page", { subIssues: page([issue(444, "Done", closed)], 2) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nclaimed: #441 (branch feature/claimed)\nfinished, still open: #429, other/project#431\n",
      });
      const calls = f.calls();
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args.slice(0, 2), ["api", "graphql"]);
      assert.match(calls[0].args[3], /^query=\s*query\(/);
    });
  },
  finishedRoot() {
    const response = treeResponse(issue(428, "Root", {
      issueDependenciesSummary: { blockedBy: 1 },
      subIssues: page([issue(429, "Done", closed)]),
    }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nfinished, still open: #428\n",
      });
      assert.equal(f.calls().length, 1);
    });
  },
  finishedSecondLevelParent() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Parent", { subIssues: page([
        issue(432, "Finished", { subIssues: undefined, subIssuesSummary: { total: 2, completed: 2 } }),
        issue(433, "Closed parent", { ...closed, subIssues: undefined, subIssuesSummary: { total: 1, completed: 1 } }),
      ]) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nfinished, still open: #432\n",
      });
      const calls = f.calls();
      assert.equal(calls.length, 1);
      const query = calls[0].args.find(arg => arg.startsWith("query="))!;
      assert.match(query, /subIssues\(first: 100\)\s*\{\s*totalCount\s*nodes\s*\{\s*\.\.\.TreeIssue\s*subIssuesSummary\s*\{\s*total completed\s*\}/);
      assert.equal([...query.matchAll(/subIssues\(first: 100\)/g)].length, 2);
    });
  },
  claimedFinishedSecondLevelParent() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Parent", { subIssues: page([
        issue(432, "Finished", {
          repository: outside, assignees: page([{ login: "alex" }]),
          subIssues: undefined, subIssuesSummary: { total: 1, completed: 1 },
        }),
      ]) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], {
        stdout: "No ready issues under #428.\nfinished, still open: other/project#432\n",
      });
      assert.equal(f.calls().length, 1);
    });
  },
  unfinishedSecondLevelParents() {
    const response = treeResponse(issue(428, "Root", { subIssues: page([
      issue(430, "Parent", { subIssues: page([
        issue(432, "Unfinished", { subIssues: undefined, subIssuesSummary: { total: 2, completed: 1 } }),
        issue(433, "Unfinished and claimed", {
          linkedBranches: page([linkedBranch("feature/claimed")]),
          subIssues: undefined, subIssuesSummary: { total: 1, completed: 0 },
        }),
        issue(434, "Ready", { subIssues: undefined, subIssuesSummary: { total: 0, completed: 0 } }),
      ]) }),
    ]) }));
    fixture([{ response }], f => {
      f.run(["tree", "428", "--ready"], { stdout: "#430 Parent\n  #434 Ready\n" });
      assert.equal(f.calls().length, 1);
    });
  },
  cascade() {
    for (const { children, reason, stateReason } of [
      { children: [notPlanned, closed], reason: "completed", stateReason: "COMPLETED" },
      { children: [notPlanned, notPlanned], reason: "not planned", stateReason: "NOT_PLANNED" },
    ]) {
      fixture([
        { response: treeResponse(target) }, closeReply, parentRead("OPEN", ...children), closeReply, grandparentRead,
        { response: treeResponse({ ...target, ...notPlanned }) }, parentRead("CLOSED", ...children), grandparentRead,
      ], f => {
        const stop = "kept #428 open: 1 open sub-issue(s)\n";
        f.run(["close", "432", "--reason", "not-planned", "--cascade"], {
          stdout: `closed #432 (not planned)\nclosed #430 (${reason}): no open sub-issues\n${stop}`,
        });
        f.run(["close", "432", "--cascade"], { stdout: `#432 already closed\n#430 already closed\n${stop}` });
        const calls = f.calls();
        assert.equal(calls.length, 8);
        assert(calls[1].args.includes("id=child-id"));
        assert(calls[1].args.includes("reason=NOT_PLANNED"));
        assert(calls[3].args.includes("id=parent-id"));
        assert(calls[3].args.includes(`reason=${stateReason}`));
        assert.deepEqual(calls[4], calls[7]);
      });
    }
  },
  closeFailure() {
    fixture([
      { response: treeResponse(target) }, closeReply, parentRead("OPEN", closed),
      { status: 4, stderr: "gh: permission denied\n" },
    ], f => {
      f.run(["close", "432", "--cascade"], {
        stdout: "closed #432 (completed)\n",
        stderr: "gh: permission denied\nClose failed: gh exited 4 on #430.\n",
        status: 1,
      });
      assert.equal(f.calls().length, 4);
    });
  },
  crossRepoCascade() {
    const foreignParent = { ...parent, repository: outside };
    const foreignGrandparent = { ...grandparent, repository: outside };
    const child = { ...target, parent: foreignParent };
    const readParent = (state: string) => ({
      response: { data: { node: { ...foreignParent, state, parent: foreignGrandparent, subIssues: page([closed]) } } },
    });
    const readGrandparent = {
      response: { data: { node: { ...foreignGrandparent, state: "OPEN", parent: null, subIssues: page([closed, target]) } } },
    };
    fixture([
      { response: treeResponse(child) }, closeReply, readParent("OPEN"), closeReply, readGrandparent,
      { response: treeResponse({ ...child, ...closed }) }, readParent("CLOSED"), readGrandparent,
      { response: treeResponse({ ...child, ...closed }) }, readParent("OPEN"),
      { status: 4, stderr: "gh: permission denied\n" },
      { response: treeResponse({ ...child, ...closed }) },
      { status: 4, stderr: "gh: permission denied\n" },
    ], f => {
      const stop = "kept other/project#428 open: 1 open sub-issue(s)\n";
      f.run(["close", "432", "--cascade"], {
        stdout: `closed #432 (completed)\nclosed other/project#430 (completed): no open sub-issues\n${stop}`,
      });
      f.run(["close", "432", "--cascade"], {
        stdout: `#432 already closed\nother/project#430 already closed\n${stop}`,
      });
      for (const expectedCalls of [11, 13]) {
        f.run(["close", "432", "--cascade"], {
          stdout: "#432 already closed\n",
          stderr: "gh: permission denied\nClose failed: gh exited 4 on other/project#430.\n",
          status: 1,
        });
        assert.equal(f.calls().length, expectedCalls);
      }
      const calls = f.calls();
      assert(calls[3].args.includes("id=parent-id"));
      assert(calls[4].args.includes("id=grandparent-id"));
      for (const index of [0, 2]) {
        const query = calls[index].args.find(arg => arg.startsWith("query="))!;
        assert.equal([...query.matchAll(/repository\s*\{\s*nameWithOwner\s*\}/g)].length, 2);
      }
    });
  },
  cascadeParentNotFound() {
    fixture([
      { response: treeResponse(target) }, closeReply, { response: { data: { node: {} } } },
    ], f => {
      f.run(["close", "432", "--cascade"], {
        stdout: "closed #432 (completed)\n", stderr: "Issue #430 not found.\n", status: 1,
      });
      assert.equal(f.calls().length, 3);
    });
  },
  commentFirst() {
    fixture([
      { response: treeResponse(target) }, { status: 1, stderr: "gh: comment rejected\n" },
      { response: treeResponse(target) }, {}, closeReply,
    ], f => {
      f.run(["close", "432", "--comment-file", "file with spaces"], {
        stderr: "gh: comment rejected\nClose blocked: comment on #432 failed.\n",
        status: 1,
      });
      assert.equal(f.calls().length, 2);
      f.run(["close", "432", "--comment-file", "-"], { stdout: "closed #432 (completed)\n" }, "Ship it.\n");
      const calls = f.calls();
      assert.deepEqual(calls[1].args, ["issue", "comment", "432", "--body-file=file with spaces"]);
      assert.deepEqual(calls[3].args, ["issue", "comment", "432", "--body-file=-"]);
      assert.equal(calls[3].input, "Ship it.\n");
      assert(calls[4].args.some(arg => arg.includes("closeIssue")));
    });
  },
  move() {
    const sibling = { id: "sibling-id", parent };
    const lookup = (child: unknown, relative: unknown) => ({ response: { data: { repository: { child, sibling: relative } } } });
    const mutation = { response: { data: { reprioritizeSubIssue: { issue: { id: parent.id } } } } };
    fixture([
      lookup(target, sibling), mutation, lookup(target, sibling), mutation,
      lookup(target, { ...sibling, parent: { ...parent, id: "different-parent" } }),
      lookup({ ...target, parent: null }, { ...sibling, parent: null }),
      lookup(target, null),
    ], f => {
      f.run(["move", "432", "--after", "433"], { stdout: "moved #432 after #433 under #430\n" });
      f.run(["move", "432", "--before", "433"], { stdout: "moved #432 before #433 under #430\n" });
      assert.equal(f.calls().length, 4);
      for (const direction of ["--after", "--before"]) {
        f.run(["move", "432", direction, "433"], { stderr: "Move blocked: #433 is not a sibling of #432.\n", status: 1 });
      }
      f.run(["move", "432", "--after", "433"], { stderr: "Issue #433 not found.\n", status: 1 });
      const calls = f.calls();
      assert.equal(calls.length, 7);
      for (const index of [0, 2, 4, 5, 6]) {
        assert.deepEqual(calls[index], calls[0]);
        assert(calls[index].args.includes("number=432"));
        assert(calls[index].args.includes("sibling=433"));
      }
      for (const [index, direction] of [[1, "afterId"], [3, "beforeId"]] as const) {
        const args = calls[index].args;
        const query = args.find(arg => arg.startsWith("query="))!;
        assert.match(query, /reprioritizeSubIssue/);
        assert(query.includes(`${direction}: $sibling`));
        for (const field of ["parent=parent-id", "child=child-id", "sibling=sibling-id"]) assert(args.includes(field));
      }
    });
  },
};

const [mode, name, ...other] = process.argv.slice(2);
if (mode === "--fake-gh") fakeGh([name, ...other]);
else if (mode === "--list-cases" && !name) console.log(Object.keys(cases).join("\n"));
else {
  assert(!mode || (mode === "--case" && Object.hasOwn(cases, name) && !other.length), "Unknown test case");
  for (const test of name ? [name] : Object.keys(cases)) {
    cases[test]();
    console.log(`PASS ${test}`);
  }
}
