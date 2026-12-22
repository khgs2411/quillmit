/** Opt-in GitHub smoke test. Only the issues created here may be deleted. */
import assert from "node:assert/strict";
import { join } from "node:path";

const repository = "khgs2411/quillmit";
const [owner, repo] = repository.split("/");
const env = { ...process.env, GH_HOST: "github.com", GH_REPO: repository };

function run(...args: string[]) {
  const result = Bun.spawnSync(args, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${args[0]} ${args[1]} failed: ${result.stderr}`);
  return result.stdout.toString().trim();
}

type Option = { name: string; category: { key: string; state: string; stateReason: string | null } };
const fields = "name category { key state stateReason }";
function read(selection: string) {
  const query = `query { viewer { id } repository(owner: "${owner}", name: "${repo}") { ${selection} } }`;
  return JSON.parse(run("gh", "api", "graphql", "-f", `query=${query}`)).data;
}

const options: Option[] = read(`planningStatuses(first: 100) { nodes { ${fields} } }`).repository.planningStatuses.nodes;
const planned = options.find(o => o.category.key === "planned");
const started = options.find(o => o.category.key === "started");
assert(planned && started, "Expected planned and started categories before creating the test issue");

function createIssue(title: string) {
  const url = run("gh", "issue", "create", "--title", title,
    "--body", "Temporary release check. The check deletes this issue on exit.");
  console.log(`Created ${url}`);
  const number = url.match(/^https:\/\/github\.com\/khgs2411\/quillmit\/issues\/([1-9]\d*)$/)?.[1];
  assert(number, `Unexpected issue URL, check manually: ${url}`);
  return number;
}

function deleteIssue(number: string) {
  run("gh", "issue", "delete", number, "--yes");
  console.log(`Deleted https://github.com/${repository}/issues/${number}`);
}

const number = createIssue("Quillmit issue Status smoke test");
let parent: string | undefined;

function quill(verb: string, ...args: string[]) {
  console.log(run(join(import.meta.dir, "quill"), "issue", verb, number!, ...args));
}

function observe(step: string, state: string, reason: string | null = null): Option {
  const { viewer, repository } = read(`issue(number: ${number}) {
    state stateReason status { ${fields} } assignees(first: 100) { nodes { id } }
  }`);
  const issue = repository.issue;
  console.log(`#${number} after ${step}: ${issue.status?.name ?? "none"} (${issue.status?.category.key ?? "none"})`);
  assert.equal(issue.state, state);
  assert.equal(issue.status?.category.state, state, `Status did not follow ${step}`);
  if (reason) {
    assert.equal(issue.stateReason, reason);
    assert.equal(issue.status.category.stateReason, reason, `Status did not follow ${step}`);
  }
  if (step === "start") assert.deepEqual(issue.assignees.nodes, [{ id: viewer.id }]);
  return issue.status;
}

try {
  parent = createIssue("Quillmit issue Status smoke test parent");
  const { repository: issues } = read(`child: issue(number: ${number}) { id } parent: issue(number: ${parent}) { id }`);
  const link = `mutation($parent: ID!, $child: ID!) {
    addSubIssue(input: { issueId: $parent, subIssueId: $child }) { subIssue { id } }
  }`;
  run("gh", "api", "graphql", "-f", `query=${link}`, "-f", `parent=${issues.parent.id}`, "-f", `child=${issues.child.id}`);
  console.log(run(join(import.meta.dir, "quill"), "issue", "status", parent, planned.name));
  const observeParent = () => read(`issue(number: ${parent}) {
    state status { ${fields} } assignees(first: 100) { nodes { id } }
  }`).repository.issue;
  assert.equal(observeParent().status.name, planned.name);
  quill("status", planned.name);
  assert.equal(observe("status", "OPEN").name, planned.name);
  quill("start");
  assert.equal(observe("start", "OPEN").name, started.name);
  const startedParent = observeParent();
  console.log(`#${parent} after child start: ${startedParent.status?.name ?? "none"} (${startedParent.status?.category.key ?? "none"})`);
  assert.equal(startedParent.state, "OPEN");
  assert.equal(startedParent.status?.name, started.name);
  assert.equal(startedParent.status?.category.key, "started");
  assert.deepEqual(startedParent.assignees.nodes, []);
  quill("close");
  observe("close completed", "CLOSED", "COMPLETED");
  run("gh", "issue", "reopen", number);
  observe("reopen", "OPEN");
  quill("close", "--reason", "not-planned");
  observe("close not-planned", "CLOSED", "NOT_PLANNED");
} finally {
  try { deleteIssue(number); }
  finally { if (parent) deleteIssue(parent); }
}
