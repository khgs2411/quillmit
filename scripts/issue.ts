type IssueRef = { number: number; repository: { nameWithOwner: string } };
type IssueState = { state: "OPEN" | "CLOSED"; stateReason: string | null };
type Connection<T> = { totalCount: number; nodes: T[] };
type TreeIssue = IssueRef & IssueState & {
  title: string;
  body: string;
  blockedBy: Connection<IssueRef & IssueState>;
  subIssues?: Connection<TreeIssue>;
};
type GraphError = { type?: string; path?: string[] };
type GraphResponse<T> = { data?: T; errors?: GraphError[] };
type GhResult = { status: number; stdout: string; stderr: string };

const treeQuery = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        ...TreeIssue
        subIssues(first: 100) {
          totalCount
          nodes {
            ...TreeIssue
            subIssues(first: 100) { totalCount nodes { ...TreeIssue } }
          }
        }
      }
    }
  }
  fragment TreeIssue on Issue {
    number title body state stateReason repository { nameWithOwner }
    blockedBy(first: 20) { totalCount nodes { number state repository { nameWithOwner } } }
  }
`;
const repositoryFields = ["-F", "owner={owner}", "-F", "repo={repo}"];

class IssueError extends Error {}
class UsageError extends Error {}

function runGh(args: string[]): GhResult {
  const result = Bun.spawnSync(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function ghFailure(command: string, number: number, result: GhResult): never {
  if (result.stderr) process.stderr.write(result.stderr);
  throw new IssueError(`${command} failed: gh exited ${result.status} on #${number}.`);
}

function graphql<T>(
  command: string, number: number, query: string, fields: string[], issues: Record<string, number>,
): T {
  const result = runGh(["api", "graphql", "-f", `query=${query}`, ...fields]);
  let response: GraphResponse<T> | undefined;
  try { response = JSON.parse(result.stdout); }
  catch { if (!result.status) throw new IssueError(`${command} failed: invalid gh response on #${number}.`); }
  const error = response?.errors?.[0];
  const [parent, field] = error?.path ?? [];
  if (response?.errors?.length === 1 && error?.type === "NOT_FOUND"
      && parent === "repository" && field && Object.hasOwn(issues, field)) {
    throw new IssueError(`Issue #${issues[field]} not found.`);
  }
  if (result.status || response?.errors?.length) ghFailure(command, number, result);
  if (!response?.data) throw new IssueError(`${command} failed: invalid gh response on #${number}.`);
  return response.data;
}

function requireIssue<T>(issue: T | null, number: number): T {
  if (issue === null) throw new IssueError(`Issue #${number} not found.`);
  return issue;
}

function issueReference(issue: IssueRef, repo: string) {
  const name = issue.repository.nameWithOwner;
  return name === repo ? `#${issue.number}` : `${name}#${issue.number}`;
}

function printBody(issue: TreeIssue, indent: string, bodies: boolean) {
  if (!bodies || !issue.body) return;
  for (const line of issue.body.split(/\r?\n/)) console.log(`${indent}  | ${line}`);
}

function printOutline(issue: TreeIssue, repo: string, bodies: boolean, all: boolean, indent = "") {
  const mark = issue.state === "OPEN" ? " " : issue.stateReason === "NOT_PLANNED" ? "-" : "x";
  const blockers = issue.blockedBy.nodes
    .filter(blocker => blocker.state === "OPEN")
    .map(blocker => issueReference(blocker, repo));
  const blockedBy = blockers.length ? ` (blocked by ${blockers.join(", ")})` : "";
  console.log(`${indent}${issueReference(issue, repo)} [${mark}] ${issue.title}${blockedBy}`);
  printBody(issue, indent, bodies);

  const children = issue.state === "OPEN" || all ? issue.subIssues : undefined;
  for (const connection of [issue.blockedBy, children]) {
    if (!connection) continue;
    const hidden = connection.totalCount - connection.nodes.length;
    if (hidden > 0) console.log(`${indent}  … ${hidden} more not shown`);
  }
  for (const child of children?.nodes ?? []) printOutline(child, repo, bodies, all, indent + "  ");
}

function tree(number: number, flags: string[]) {
  if (flags.some(flag => flag !== "--bodies" && flag !== "--all")) throw new UsageError();
  checkGh();
  const { repository } = graphql<{ repository: { issue: TreeIssue | null } }>(
    "Tree", number, treeQuery, [...repositoryFields, "-F", `number=${number}`], { issue: number },
  );
  const root = requireIssue(repository.issue, number);
  printOutline(root, root.repository.nameWithOwner, flags.includes("--bodies"), flags.includes("--all"));
}

function checkGh() {
  if (!Bun.which("gh")) throw new IssueError("quill issue needs the GitHub CLI (gh).");
}

function issueNumber(value: string | undefined) {
  if (!value || !/^[1-9][0-9]*$/.test(value) || Number(value) > 2_147_483_647) throw new UsageError();
  return Number(value);
}

try {
  const [command, number, ...flags] = process.argv.slice(2);
  if (command !== "tree") throw new UsageError();
  tree(issueNumber(number), flags);
} catch (error) {
  if (error instanceof UsageError) process.exitCode = 2; // quill owns usage text and its public exit status.
  else if (error instanceof IssueError) {
    console.error(error.message);
    process.exitCode = 1;
  } else throw error;
}
