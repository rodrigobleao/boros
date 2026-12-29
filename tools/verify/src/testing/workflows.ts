import { workflowFindings } from "../repository/workflows.ts";

export const WORKFLOW_PATH = ".github/workflows/verify.yml";
export const SANDBOX_WORKFLOW_PATH = ".github/workflows/sandbox-on-macos.yml";
export const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

export const ON_THE_TRUNK_AND_THE_CHECKS = 'on:\n  push:\n    branches: [main, "boros/checks/**"]\n';
export const ON_THE_TRUNK = "on:\n  push:\n    branches: [main]\n";
export const CHECKOUT_STEP = `      - uses: ${CHECKOUT} # v7.0.1\n        with:\n          persist-credentials: false\n`;

const ONLY_READING = "permissions:\n  contents: read\n";

export type WorkflowParts = Partial<Record<"on" | "permissions" | "top" | "job" | "steps", string>>;

export function workflowOf(parts: WorkflowParts): string {
  return [
    "name: verify\n",
    parts.on ?? ON_THE_TRUNK_AND_THE_CHECKS,
    parts.permissions ?? ONLY_READING,
    parts.top ?? "",
    "jobs:\n  verify:\n    runs-on: ubuntu-latest\n",
    parts.job ?? "",
    "    steps:\n",
    parts.steps ?? `${CHECKOUT_STEP}      - run: pnpm verify\n`,
  ].join("");
}

export function pasted(expression: string): string {
  return `\${{ ${expression} }}`;
}

export function findingsOf(text: string, writesAllowed: Record<string, readonly string[]> = {}) {
  return workflowFindings({ path: WORKFLOW_PATH, text }, writesAllowed);
}

export function rulesOf(text: string, writesAllowed: Record<string, readonly string[]> = {}) {
  return findingsOf(text, writesAllowed).map((finding) => finding.rule);
}
