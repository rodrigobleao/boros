import type { Finding } from "../finding.ts";
import {
  eventsThatStartWorkflow,
  expressionsIn,
  type Permissions,
  permissionGrantsOfWorkflow,
  readWorkflow,
  scriptTextsOfStep,
  stepsOfJobs,
  textsOfDocument,
  variablesOfWorkflow,
  type Workflow,
} from "./workflow-shape.ts";

export const WORKFLOWS_FOLDER = ".github/workflows/";

const WORKFLOWS_CHECK_PATH = "tools/verify/src/repository/workflows.ts";

export const WRITES_ALLOWED_TO_WORKFLOWS: Readonly<Record<string, readonly string[]>> = {};

export type WorkflowFile = Readonly<{ path: string; text: string }>;

const LOCAL_ACTION_PREFIX = "./";
const IMAGE_PREFIX = "docker://";
const NAMED_BY_COMMIT = /@[0-9a-f]{40}$/;
const NAMED_BY_DIGEST = /@sha256:[0-9a-f]{64}$/;
const CHECKOUT_ACTION_PREFIX = "actions/checkout@";
const EVERY_SCOPE = "write-all";
const WRITE = "write";
const SIGN_IN_ELSEWHERE_SCOPE = "id-token";

const EVENTS_AN_OUTSIDER_STARTS = [
  "pull_request_target",
  "workflow_run",
  "issue_comment",
  "issues",
  "repository_dispatch",
  "pull_request_review",
  "pull_request_review_comment",
  "discussion",
  "discussion_comment",
];

const EVENTS_ON_UNREAD_WORK = ["pull_request", "workflow_call"];
const PUSH = "push";
const BRANCHES = "branches";
const BRANCH_OF_UNREAD_WORK = "boros/checks/a-stream";

const OUTSIDE_TEXT = /\bgithub\.(?:event(?!\w)|head_ref\b)/;
const VARIABLE_OF_THE_WORKFLOW = /\benv\.(\w+)/g;
const SECRET = /\bsecrets\b|\bgithub\.token\b/;
const INHERIT = "inherit";

function workflowFinding(path: string, rule: string, problem: string, fix: string): Finding {
  return { rule, where: path, problem, fix };
}

function isNamedByCommit(uses: string): boolean {
  if (uses.startsWith(LOCAL_ACTION_PREFIX)) return true;
  if (uses.startsWith(IMAGE_PREFIX)) return NAMED_BY_DIGEST.test(uses);
  return NAMED_BY_COMMIT.test(uses);
}

function actionsNamedByMovableNameFindings(path: string, workflow: Workflow): Finding[] {
  const uses = [
    ...Object.values(workflow.jobs).map((job) => job.uses),
    ...stepsOfJobs(workflow).map(({ step }) => step.uses),
  ];
  return uses
    .filter((named) => named !== undefined && !isNamedByCommit(named))
    .map((named) =>
      workflowFinding(
        path,
        "boros/workflow-pin",
        `\`${named}\` is not named by a commit. A tag or a branch can be moved to other code.`,
        "Write the whole commit after the @, and the version in a comment after it, as in `uses: owner/action@<40 hex digits> # v1.2.3`. An image is named by its digest, `@sha256:...`.",
      ),
    );
}

function scopesWrittenBy(permissions: Permissions): string[] {
  if (typeof permissions === "string") return permissions === EVERY_SCOPE ? [EVERY_SCOPE] : [];
  return Object.entries(permissions)
    .filter(([, level]) => level === WRITE)
    .map(([scope]) => scope);
}

function permissionFindings(path: string, workflow: Workflow, writesAllowed: readonly string[]): Finding[] {
  if (workflow.permissions === undefined) {
    return [
      workflowFinding(
        path,
        "boros/workflow-permissions",
        "The workflow declares no permissions, so its jobs get what the repository grants by default.",
        "Write `permissions:` with `contents: read` at its top.",
      ),
    ];
  }
  const written = permissionGrantsOfWorkflow(workflow).flatMap(scopesWrittenBy);
  return [...new Set(written)]
    .filter((scope) => !writesAllowed.includes(scope))
    .map((scope) =>
      workflowFinding(
        path,
        "boros/workflow-permissions",
        `The workflow may write \`${scope}\`. A workflow of this repository only reads.`,
        `Take the write away. If this workflow must write, name the scope for it in \`WRITES_ALLOWED_TO_WORKFLOWS\`, in ${WORKFLOWS_CHECK_PATH}, where a person reads the change.`,
      ),
    );
}

function triggerFindings(path: string, workflow: Workflow): Finding[] {
  return eventsThatStartWorkflow(workflow)
    .filter((event) => EVENTS_AN_OUTSIDER_STARTS.includes(event))
    .map((event) =>
      workflowFinding(
        path,
        "boros/workflow-trigger",
        `\`${event}\` starts the workflow on what someone outside the repository wrote or did, with the rights of the repository.`,
        "Start it on `push` or `workflow_dispatch`, which only people of the repository cause.",
      ),
    );
}

function variablesFilledFromOutside(workflow: Workflow): string[] {
  return variablesOfWorkflow(workflow)
    .filter(
      ([, given]) => typeof given === "string" && expressionsIn(given).some((e) => OUTSIDE_TEXT.test(e)),
    )
    .map(([name]) => name);
}

function isOutsideText(expression: string, filledFromOutside: readonly string[]): boolean {
  if (OUTSIDE_TEXT.test(expression)) return true;
  return [...expression.matchAll(VARIABLE_OF_THE_WORKFLOW)].some(([, name = ""]) =>
    filledFromOutside.includes(name),
  );
}

function outsideTextInScriptFindings(path: string, workflow: Workflow): Finding[] {
  const filledFromOutside = variablesFilledFromOutside(workflow);
  return stepsOfJobs(workflow)
    .flatMap(({ jobName, step }) =>
      scriptTextsOfStep(step)
        .flatMap(expressionsIn)
        .filter((expression) => isOutsideText(expression, filledFromOutside))
        .map((expression) => ({ jobName, expression })),
    )
    .map(({ jobName, expression }) =>
      workflowFinding(
        path,
        "boros/workflow-outside-text",
        `The job \`${jobName}\` pastes \`\${{ ${expression} }}\` into a script, and GitHub does it before the shell reads it: whoever chose that text writes a command.`,
        "Give the value to the step under `env:` and read it in the script as a variable, between double quotes.",
      ),
    );
}

function isCredentialKept(given: unknown): boolean {
  return given !== false && given !== "false";
}

function checkoutCredentialFindings(path: string, workflow: Workflow): Finding[] {
  return stepsOfJobs(workflow)
    .filter(({ step }) => step.uses?.startsWith(CHECKOUT_ACTION_PREFIX))
    .filter(({ step }) => isCredentialKept(step.with?.["persist-credentials"]))
    .map(({ jobName }) =>
      workflowFinding(
        path,
        "boros/workflow-checkout-credentials",
        `A checkout of the job \`${jobName}\` keeps the token of the job in the repository it makes, where the code that the job runs next can read it.`,
        "Write `persist-credentials: false` under `with:` of that checkout.",
      ),
    );
}

export function filterMatchesBranch(filter: string, branch: string): boolean {
  const escapeRegularExpressionCharacters = (part: string) => part.replace(/[.^${}()|\\]/g, "\\$&");
  const source = filter
    .split("**")
    .map((part) => part.split("*").map(escapeRegularExpressionCharacters).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${source}$`).test(branch);
}

function branchFiltersOfPush(workflow: Workflow): unknown {
  const push: unknown = Object.entries(workflow.on).find(([event]) => event === PUSH)?.[1];
  if (typeof push !== "object" || push === null) return undefined;
  return Object.entries(push).find(([key]) => key === BRANCHES)?.[1];
}

export function runsOnUnreadWork(workflow: Workflow): boolean {
  const events = eventsThatStartWorkflow(workflow);
  if (events.some((event) => EVENTS_ON_UNREAD_WORK.includes(event))) return true;
  if (!events.includes(PUSH)) return false;
  const filters = branchFiltersOfPush(workflow);
  if (filters === undefined) return true;
  const branchFilters: unknown[] = [filters].flat();
  return branchFilters.some(
    (filter) => typeof filter === "string" && filterMatchesBranch(filter, BRANCH_OF_UNREAD_WORK),
  );
}

function unreadWorkFindings(path: string, workflow: Workflow): Finding[] {
  const inherited = Object.entries(workflow.jobs)
    .filter(([, job]) => job.secrets === INHERIT)
    .map(([jobName]) =>
      workflowFinding(
        path,
        "boros/workflow-secrets",
        `The job \`${jobName}\` hands every secret of the repository to the workflow it calls.`,
        "Name, one by one, the secrets that it needs, in a workflow that runs only on the trunk.",
      ),
    );
  if (!runsOnUnreadWork(workflow)) return inherited;
  const secrets = [...new Set(textsOfDocument(workflow.document).flatMap(expressionsIn))]
    .filter((expression) => SECRET.test(expression))
    .map((expression) =>
      workflowFinding(
        path,
        "boros/workflow-secrets",
        `The workflow runs on work that nobody has read yet, and hands it \`\${{ ${expression} }}\`.`,
        "Give it no secret: a step that needs one goes in a workflow that runs only on the trunk.",
      ),
    );
  const signsInElsewhere = permissionGrantsOfWorkflow(workflow)
    .flatMap(scopesWrittenBy)
    .some((scope) => scope === SIGN_IN_ELSEWHERE_SCOPE || scope === EVERY_SCOPE);
  if (!signsInElsewhere) return [...inherited, ...secrets];
  const signIn = workflowFinding(
    path,
    "boros/workflow-secrets",
    "The workflow runs on work that nobody has read yet, and lets it sign in elsewhere as this repository.",
    "Take `id-token: write` away from it: a job that signs in elsewhere goes in a workflow that runs only on the trunk.",
  );
  return [...inherited, ...secrets, signIn];
}

export function workflowFindings(
  file: WorkflowFile,
  writesAllowed: Readonly<Record<string, readonly string[]>> = WRITES_ALLOWED_TO_WORKFLOWS,
): Finding[] {
  const read = readWorkflow(file.text);
  if ("unreadable" in read) {
    return [
      workflowFinding(
        file.path,
        "boros/workflow-shape",
        `The check cannot read the workflow: ${read.unreadable}`,
        "Write it as GitHub documents a workflow: `on`, `permissions` and `jobs` at its top.",
      ),
    ];
  }
  const { workflow } = read;
  return [
    ...actionsNamedByMovableNameFindings(file.path, workflow),
    ...permissionFindings(file.path, workflow, writesAllowed[file.path] ?? []),
    ...triggerFindings(file.path, workflow),
    ...outsideTextInScriptFindings(file.path, workflow),
    ...checkoutCredentialFindings(file.path, workflow),
    ...unreadWorkFindings(file.path, workflow),
  ];
}
