type IssueRef = { number: number; repository: { nameWithOwner: string } };
type IssueState = { state: "OPEN" | "CLOSED"; stateReason: string | null };
type Connection<T> = { totalCount: number; nodes: T[] };
type BranchRef = { name: string; repository: IssueRef["repository"] };
type IssueStatus = { name: string; category: { key: string } };
type TreeIssue = IssueRef & IssueState & {
  title: string;
  body: string;
  status: IssueStatus | null;
  blockedBy: Connection<IssueRef & IssueState>;
  issueDependenciesSummary: { blockedBy: number };
  assignees: { nodes: { login: string }[] };
  linkedBranches: Connection<{ ref: BranchRef | null } | null>;
  closedByPullRequestsReferences: Connection<IssueRef | null> | null;
  subIssues?: Connection<TreeIssue>;
  subIssuesSummary?: { total: number; completed: number };
};
type GraphError = { type?: string; path?: string[] };
type GraphResponse<T> = { data?: T; errors?: GraphError[] | string };
type GhResult = { status: number; stdout: string; stderr: string };
type IssueId = { id: string; number: number };
type ParentedIssue = { id: string; parent: IssueId | null };
type IssueIdentity = IssueId & IssueRef;
type ParentedTarget = IssueIdentity & { state: IssueState["state"]; parent: IssueIdentity | null };
type CascadeParent = ParentedTarget & { subIssues: Connection<IssueState> };
const closeReasons = {
  completed: { api: "COMPLETED", label: "completed" },
  "not-planned": { api: "NOT_PLANNED", label: "not planned" },
} as const;
type CloseReason = keyof typeof closeReasons;

const treeQuery = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        ...TreeIssue
        subIssues(first: 100) {
          totalCount
          nodes {
            ...TreeIssue
            subIssues(first: 100) {
              totalCount
              nodes {
                ...TreeIssue
                subIssuesSummary { total completed }
              }
            }
          }
        }
      }
    }
  }
  fragment TreeIssue on Issue {
    number title body state stateReason repository { nameWithOwner }
    status { name category { key } }
    blockedBy(first: 20) { totalCount nodes { number state repository { nameWithOwner } } }
    issueDependenciesSummary { blockedBy }
    assignees(first: 1) { nodes { login } }
    linkedBranches(first: 1) {
      totalCount
      nodes { ref { name repository { nameWithOwner } } }
    }
    closedByPullRequestsReferences(first: 1, includeClosedPrs: false) {
      totalCount
      nodes { number repository { nameWithOwner } }
    }
  }
`;
const repositoryFields = ["-F", "owner={owner}", "-F", "repo={repo}"];
const parentedIssueFields = `
  id number state repository { nameWithOwner }
  parent { id number repository { nameWithOwner } }
`;
const closeTargetQuery = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) { ${parentedIssueFields} }
    }
  }
`;
const cascadeParentQuery = `
  query($id: ID!) {
    node(id: $id) {
      ... on Issue {
        ${parentedIssueFields}
        subIssues(first: 100) { totalCount nodes { state stateReason } }
      }
    }
  }
`;
const closeMutation = `
  mutation($id: ID!, $reason: IssueClosedStateReason!) {
    closeIssue(input: { issueId: $id, stateReason: $reason }) { issue { state } }
  }
`;
const moveQuery = `
  query($owner: String!, $repo: String!, $number: Int!, $sibling: Int!) {
    repository(owner: $owner, name: $repo) {
      child: issue(number: $number) { id parent { id number } }
      sibling: issue(number: $sibling) { id parent { id number } }
    }
  }
`;

class IssueError extends Error {}
class UsageError extends Error {}

function runGh(args: string[], stdin: "ignore" | "inherit" = "ignore"): GhResult {
  const result = Bun.spawnSync(["gh", ...args], { stdout: "pipe", stderr: "pipe", stdin });
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function ghFailure(command: string, ref: string, result: GhResult): never {
  printGhStderr(result);
  throw new IssueError(`${command} failed: gh exited ${result.status} on ${ref}.`);
}

function printGhStderr(result: GhResult) {
  if (result.stderr) process.stderr.write(result.stderr.endsWith("\n") ? result.stderr : result.stderr + "\n");
}

function graphql<T>(
  command: string, reference: number | string, query: string, fields: string[], issues: Record<string, number> = {},
): T {
  const ref = typeof reference === "number" ? `#${reference}` : reference;
  const result = runGh(["api", "graphql", "-f", `query=${query}`, ...fields]);
  let response: GraphResponse<T> | undefined;
  try { response = JSON.parse(result.stdout); }
  catch { if (!result.status) throw new IssueError(`${command} failed: invalid gh response on ${ref}.`); }
  const errors = response?.errors;
  if (Array.isArray(errors) && errors.length && errors.every(({ type, path }) =>
    type === "NOT_FOUND" && path?.length === 2 && path[0] === "repository" && Object.hasOwn(issues, path[1]),
  )) {
    const field = Object.keys(issues).find(key => errors.some(error => error.path![1] === key))!;
    throw new IssueError(`Issue #${issues[field]} not found.`);
  }
  if (result.status || errors?.length) ghFailure(command, ref, result);
  if (!response?.data) throw new IssueError(`${command} failed: invalid gh response on ${ref}.`);
  return response.data;
}

function requireIssue<T>(issue: T | null, number: number, ref = `#${number}`): T {
  if (issue === null) throw new IssueError(`Issue ${ref} not found.`);
  return issue;
}

function readIssue<T>(command: string, number: number, query: string): T {
  const { repository } = graphql<{ repository: { issue: T | null } }>(
    command, number, query, [...repositoryFields, "-F", `number=${number}`], { issue: number },
  );
  return requireIssue(repository.issue, number);
}

function issueReference(issue: IssueRef, repo: string) {
  const name = issue.repository.nameWithOwner;
  return name === repo ? `#${issue.number}` : `${name}#${issue.number}`;
}

function printBody(issue: TreeIssue, indent: string, bodies: boolean) {
  if (!bodies || !issue.body) return;
  const lines = issue.body.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  for (const line of lines) console.log(`${indent}  | ${line}`);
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

function claimReference(issue: TreeIssue, repo: string): string | undefined {
  const pullRequest = issue.closedByPullRequestsReferences?.nodes?.[0];
  if (pullRequest) return `pull request ${issueReference(pullRequest, repo)}`;
  const branch = issue.linkedBranches.nodes?.[0]?.ref;
  if (branch) {
    const name = branch.repository.nameWithOwner;
    return `branch ${name === repo ? branch.name : `${name}:${branch.name}`}`;
  }
  const assignee = issue.assignees.nodes[0];
  if (assignee) return `assignee @${assignee.login}`;
}

function isFinishedParent(issue: TreeIssue) {
  if (issue.state !== "OPEN") return false;
  const summary = issue.subIssuesSummary;
  if (summary) return summary.total > 0 && summary.total === summary.completed;
  const children = issue.subIssues;
  return children !== undefined && children.totalCount > 0
    && children.totalCount === children.nodes.length
    && children.nodes.every(child => child.state === "CLOSED");
}

function printReady(root: TreeIssue, repo: string, bodies: boolean) {
  const eligible = (issue: TreeIssue) => issue.state === "OPEN" && issue.issueDependenciesSummary.blockedBy === 0;
  const leaf = (issue: TreeIssue) => !(issue.subIssues?.totalCount ?? issue.subIssuesSummary?.total);
  const children = root.subIssues!.nodes;
  const claimed: string[] = [];
  const started = new Set<TreeIssue>();
  let printed = false;
  if (eligible(root)) {
    const eligibleChildren = children.filter(eligible);
    const groups = [root, ...eligibleChildren.filter(child => !leaf(child))];
    for (const parent of groups) {
      const candidates = parent === root ? eligibleChildren : parent.subIssues!.nodes.filter(eligible);
      const ready: TreeIssue[] = [];
      for (const issue of candidates) {
        if (!leaf(issue)) {
          if (parent !== root && issue.status?.category.key === "started" && !isFinishedParent(issue)) started.add(issue);
          continue;
        }
        const claim = claimReference(issue, repo);
        if (claim) claimed.push(`${issueReference(issue, repo)} (${claim})`);
        else if (issue.status?.category.key === "started") started.add(issue);
        else ready.push(issue);
      }
      if (!ready.length) continue;
      console.log(`${issueReference(parent, repo)} ${parent.title}`);
      printBody(parent, "", bodies);
      for (const issue of ready) {
        console.log(`  ${issueReference(issue, repo)} ${issue.title}`);
        printBody(issue, "  ", bodies);
      }
      printed = true;
    }
  }
  if (!printed) console.log(`No ready issues under #${root.number}.`);
  if (claimed.length) console.log(`claimed: ${claimed.join(", ")}`);
  const startedRefs = children.flatMap(child => [child, ...child.subIssues!.nodes])
    .filter(issue => started.has(issue)).map(issue => issueReference(issue, repo));
  if (startedRefs.length) console.log(`started: ${startedRefs.join(", ")}`);
  const finished = [root, ...children, ...children.flatMap(child => child.subIssues!.nodes)]
    .filter(isFinishedParent).map(issue => issueReference(issue, repo));
  if (finished.length) console.log(`finished, still open: ${finished.join(", ")}`);
}

function tree(number: number, flags: string[]) {
  if (flags.some(flag => !["--ready", "--bodies", "--all"].includes(flag))) throw new UsageError();
  checkGh();
  const root = readIssue<TreeIssue>("Tree", number, treeQuery);
  const repo = root.repository.nameWithOwner;
  const bodies = flags.includes("--bodies");
  if (flags.includes("--ready")) printReady(root, repo, bodies);
  else printOutline(root, repo, bodies, flags.includes("--all"));
}

type StatusOption = IssueStatus & { id: string };
type StatusTarget = { id: string; status: { name: string } | null };

type StartTarget = StatusTarget & ParentedTarget & { assignees: Connection<{ id: string }> };
type StatusParent = ParentedTarget & { status: IssueStatus | null };
const statusParentQuery = `
  query($id: ID!) {
    node(id: $id) {
      ... on Issue {
        ${parentedIssueFields}
        status { name category { key } }
      }
    }
  }
`;

function startAssignment(issue: StartTarget, n: number, viewer: string) {
  if (issue.state === "CLOSED") throw new IssueError(`Start blocked: #${n} is closed.`);
  const { nodes, totalCount } = issue.assignees;
  if (totalCount !== nodes.length || nodes.some(user => user.id !== viewer)) {
    throw new IssueError(`Start blocked: #${n} is assigned to someone else.`);
  }
  return totalCount === 0;
}

function setStatus(numbers: number[], name?: string) {
  const start = name === undefined;
  const command = start ? "Start" : "Status";
  const ref = numbers.map(n => `#${n}`).join(",");
  const aliases = Object.fromEntries(numbers.map(n => [`i${n}`, n]));
  checkGh();
  const claimFields = start ? `${parentedIssueFields} assignees(first: 100) { totalCount nodes { id } }` : "id";
  const query = `
    query($owner: String!, $repo: String!) {
      ${start ? "viewer { id }" : ""}
      repository(owner: $owner, name: $repo) {
        planningStatuses(first: 100) { nodes { id name category { key } } }
        ${numbers.map(n => `i${n}: issue(number: ${n}) { status { name } ${claimFields} }`).join("\n")}
      }
    }
  `;
  type Repository = { planningStatuses: Connection<StatusOption> | null; [key: `i${number}`]: StatusTarget | null };
  const { repository, viewer } = graphql<{ repository: Repository; viewer: { id: string } }>(command, ref, query, repositoryFields, aliases);
  const options = repository.planningStatuses?.nodes ?? [];
  if (!options.length) throw new IssueError("No Status options in this repository.");
  const option = options.find(o => start ? o.category.key === "started" : o.name.toLowerCase() === name.toLowerCase());
  if (!option) {
    if (start) throw new IssueError("Start blocked: no Status in the started category.");
    throw new IssueError(`Unknown Status '${name}'. Options: ${options.map(o => o.name).join(", ")}.`);
  }
  const targets = numbers.map(n => ({ n, issue: requireIssue(repository[`i${n}`], n) }));
  if (start) {
    const issue = targets[0].issue as StartTarget;
    const assign = startAssignment(issue, numbers[0], viewer.id);
    writeStatus(command, targets, option, assign ? viewer.id : undefined);
    startParents(issue.parent, issue.repository.nameWithOwner, option);
    return;
  }
  for (let offset = 0; offset < targets.length; offset += 20) {
    writeStatus(command, targets.slice(offset, offset + 20), option);
  }
}

function startParents(parent: IssueIdentity | null, repo: string, option: StatusOption) {
  while (parent && parent.repository.nameWithOwner === repo) {
    const { node } = graphql<{ node: StatusParent | { id?: never } | null }>(
      "Start", parent.number, statusParentQuery, ["-f", `id=${parent.id}`],
    );
    const issue = requireIssue(node?.id ? node : null, parent.number);
    if (issue.state === "CLOSED" || issue.repository.nameWithOwner !== repo) return;
    if (issue.status?.category.key !== "started") {
      writeStatus("Start", [{ n: issue.number, issue }], option);
    }
    parent = issue.parent;
  }
}

function writeStatus(command: string, targets: { n: number; issue: StatusTarget }[], option: StatusOption, assignee?: string) {
  const numbers = targets.map(({ n }) => n);
  const ref = numbers.map(n => `#${n}`).join(",");
  const assignment = assignee ? `
    addAssigneesToAssignable(input: { assignableId: $i${numbers[0]}, assigneeIds: [$viewer] }) {
      assignable { ... on Issue { assignees(first: 100) { nodes { id } } } }
    }` : "";
  const mutation = `
    mutation(${assignee ? "$viewer: ID!," : ""} $status: ID!, ${numbers.map(n => `$i${n}: ID!`).join(", ")}) {
      ${assignment}
      ${numbers.map(n => `i${n}: setIssueStatus(input: { issueId: $i${n}, statusId: $status }) {
        issue { status { id } }
      }`).join("\n")}
    }
  `;
  const fields = targets.flatMap(({ n, issue }) => ["-f", `i${n}=${issue.id}`]);
  if (assignee) fields.push("-f", `viewer=${assignee}`);
  type Result = {
    addAssigneesToAssignable?: { assignable: { assignees: { nodes: { id: string }[] } } };
    [key: `i${number}`]: { issue: { status: { id: string } } };
  };
  const result = graphql<Result>(
    command, ref, mutation, ["-f", `status=${option.id}`, ...fields],
  );
  if (assignee && !result.addAssigneesToAssignable?.assignable?.assignees?.nodes?.some(user => user.id === assignee)) {
    throw new IssueError(`Start failed: invalid gh response on ${ref}.`);
  }
  if (numbers.some(n => result[`i${n}`]?.issue?.status?.id !== option.id)) {
    throw new IssueError(`${command} failed: invalid gh response on ${ref}.`);
  }
  for (const { n, issue } of targets) {
    console.log(`#${n} ${issue.status?.name ?? "none"} → ${option.name}`);
  }
}

function closeIssue(id: string, ref: string, reason: CloseReason, suffix = "") {
  const { api, label } = closeReasons[reason];
  graphql("Close", ref, closeMutation, ["-f", `id=${id}`, "-f", `reason=${api}`]);
  console.log(`closed ${ref} (${label})${suffix}`);
}

function cascadeClose(parent: IssueIdentity | null, repo: string) {
  while (parent) {
    const parentRef = issueReference(parent, repo);
    const { node } = graphql<{ node: CascadeParent | { subIssues?: never } | null }>(
      "Close", parentRef, cascadeParentQuery, ["-f", `id=${parent.id}`],
    );
    // A non-Issue node omits all fields of the Issue fragment.
    const issue = requireIssue(node?.subIssues ? node : null, parent.number, parentRef);
    const ref = issueReference(issue, repo);
    const { nodes, totalCount } = issue.subIssues;
    // Closing a parent requires knowing the state of every sub-issue.
    if (nodes.length !== totalCount) {
      throw new IssueError(`Close failed: could not read all sub-issues on ${ref}.`);
    }
    const open = nodes.filter(child => child.state === "OPEN").length;
    if (issue.state === "CLOSED") console.log(`${ref} already closed`);
    if (open) {
      if (issue.state === "OPEN") console.log(`kept ${ref} open: ${open} open sub-issue(s)`);
      return;
    }
    if (issue.state === "OPEN") {
      const reason = nodes.every(child => child.stateReason === "NOT_PLANNED") ? "not-planned" : "completed";
      closeIssue(issue.id, ref, reason, ": no open sub-issues");
    }
    parent = issue.parent;
  }
}

function close(number: number, flags: string[]) {
  let reason: CloseReason = "completed";
  let commentFile: string | undefined;
  let cascade = false;
  for (let i = 0; i < flags.length; i++) {
    switch (flags[i]) {
      case "--reason": {
        const value = flags[++i];
        if (value !== "completed" && value !== "not-planned") throw new UsageError();
        reason = value;
        break;
      }
      case "--comment-file":
        commentFile = flags[++i];
        if (!commentFile || commentFile.startsWith("--")) throw new UsageError();
        break;
      case "--cascade":
        cascade = true;
        break;
      default:
        throw new UsageError();
    }
  }
  checkGh();
  const issue = readIssue<ParentedTarget>("Close", number, closeTargetQuery);
  const repo = issue.repository.nameWithOwner;
  const ref = issueReference(issue, repo);
  if (issue.state === "CLOSED") console.log(`${ref} already closed`);
  else {
    if (commentFile) {
      const result = runGh(["issue", "comment", String(number), `--body-file=${commentFile}`], "inherit");
      if (result.status) {
        printGhStderr(result);
        throw new IssueError(`Close blocked: comment on ${ref} failed.`);
      }
    }
    closeIssue(issue.id, ref, reason);
  }
  if (cascade) cascadeClose(issue.parent, repo);
}

function move(number: number, flags: string[]) {
  const [direction, relative] = flags;
  if (flags.length !== 2 || (direction !== "--after" && direction !== "--before")) throw new UsageError();
  const siblingNumber = issueNumber(relative);
  checkGh();
  const { repository } = graphql<{ repository: { child: ParentedIssue | null; sibling: ParentedIssue | null } }>(
    "Move", number, moveQuery, [...repositoryFields, "-F", `number=${number}`, "-F", `sibling=${siblingNumber}`],
    { child: number, sibling: siblingNumber },
  );
  const child = requireIssue(repository.child, number);
  const sibling = requireIssue(repository.sibling, siblingNumber);
  const parent = child.parent;
  if (!parent || parent.id !== sibling.parent?.id || child.id === sibling.id) {
    throw new IssueError(`Move blocked: #${siblingNumber} is not a sibling of #${number}.`);
  }
  const position = direction === "--after" ? "after" : "before";
  const mutation = `
    mutation($parent: ID!, $child: ID!, $sibling: ID!) {
      reprioritizeSubIssue(input: { issueId: $parent, subIssueId: $child, ${position}Id: $sibling }) {
        issue { id }
      }
    }
  `;
  graphql("Move", number, mutation, [
    "-f", `parent=${parent.id}`, "-f", `child=${child.id}`, "-f", `sibling=${sibling.id}`,
  ]);
  console.log(`moved #${number} ${position} #${siblingNumber} under #${parent.number}`);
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
  switch (command) {
    case "status":
      if (!number || flags.length !== 1 || !flags[0].trim()) throw new UsageError();
      setStatus([...new Set(number.split(",").map(issueNumber))], flags[0]);
      break;
    case "start":
      if (flags.length) throw new UsageError();
      setStatus([issueNumber(number)]);
      break;
    case "tree": tree(issueNumber(number), flags); break;
    case "close": close(issueNumber(number), flags); break;
    case "move": move(issueNumber(number), flags); break;
    default: throw new UsageError();
  }
} catch (error) {
  if (error instanceof UsageError) process.exitCode = 2; // quill owns usage text and its public exit status.
  else if (error instanceof IssueError) {
    console.error(error.message);
    process.exitCode = 1;
  } else throw error;
}
