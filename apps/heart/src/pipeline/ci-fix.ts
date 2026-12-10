import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Git } from "../git";
import { cleanLogLine } from "./ci-record";

/** Failed fix attempts after which a red pull request stops its card and goes to the digest. */
export const MAX_CI_FIXES = 3;

/** How much of each failed job's log a fang is sent: its last lines, at most this many characters. */
const LOG_LINES = 200;
const LOG_CHARS = 12_000;

/** The brain this module ships with (apps/heart/src/pipeline → repository root). */
const BRAIN = join(import.meta.dirname, "../../../../brain");

/** The CI fix protocol a fang follows (brain/protocols/ci-fix.md); "" when the brain has none. */
export function ciFixProtocol(brainDir: string = BRAIN): string {
  try {
    return readFileSync(join(brainDir, "protocols", "ci-fix.md"), "utf8").trim();
  } catch {
    // No protocol in this brain: the fix message alone says what to do.
    return "";
  }
}

/** A failed job of a red pull request, as the fang is told about it. */
export interface FailedJob {
  runId: number;
  job: string;
  failedTests: string[];
  log: string;
}

/** The end of a job's log, readable: no colour codes, no timestamps, at most LOG_LINES lines and LOG_CHARS. */
export function logTail(log: string): string {
  const lines = log.split("\n").map(cleanLogLine).slice(-LOG_LINES).join("\n").trim();
  return lines.length > LOG_CHARS ? lines.slice(-LOG_CHARS) : lines;
}

/** The failed jobs as a list, with their tests: the evidence of a stop and the head of a fix message. */
export function failedJobsText(jobs: FailedJob[]): string {
  return jobs
    .map(
      (j) =>
        `- \`${j.job}\`${j.failedTests.length > 0 ? `: ${j.failedTests.map((t) => `\`${t}\``).join(", ")}` : " (no failed test names found in its log)"}`,
    )
    .join("\n");
}

/** What a fang is told to fix a red pull request: the failed jobs, their logs and the CI fix protocol. */
export function ciFixMessage(m: {
  sha: string;
  attempt: number;
  jobs: FailedJob[];
  protocol: string;
  rejected?: string;
}): string {
  const logs = m.jobs
    .map((j) => {
      const tail = logTail(j.log);
      return `### Log of \`${j.job}\` (its end)\n\n${tail ? `\`\`\`\n${tail}\n\`\`\`` : "(no log available)"}`;
    })
    .join("\n\n");
  return [
    `CI failed on the pull request at commit ${m.sha.slice(0, 12)}. Fix attempt ${m.attempt} of ${MAX_CI_FIXES}.`,
    ...(m.rejected ? [`Your previous fix was rejected: ${m.rejected}`] : []),
    `Failed jobs:\n${failedJobsText(m.jobs)}`,
    logs,
    m.protocol,
    "Fix it now within the write scope, then finish with the boros-report block.",
  ]
    .filter((x) => x !== "")
    .join("\n\n");
}

/** Whether a path is a test file, by the conventions of common stacks. */
export function isTestFile(path: string): boolean {
  return (
    /(^|\/)(__tests__|tests?|spec|specs|e2e)\//.test(path) ||
    /\.(test|spec|e2e)\.[^/]+$/.test(path) ||
    /_test\.[^/.]+$/.test(path) ||
    /(^|\/)test_[^/]+\.py$/.test(path)
  );
}

/** The ranges of `from`'s lines that differ in `to`, as [start, end) offsets; an insertion is empty (start = end). */
async function changedRanges(git: Git, from: string, to: string, file: string): Promise<[number, number][]> {
  const diff = await git.run(
    "diff",
    "-U0",
    "--text",
    "--no-renames",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    from,
    to,
    "--",
    file,
  );
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].map((m) => {
    const line = Number(m[1]);
    const count = Number(m[2] ?? 1);
    // With no lines of `from` in the hunk, `line` is the one the insertion follows.
    return count === 0 ? [line, line] : [line - 1, line - 1 + count];
  });
}

/**
 * `before` as it would be on today's `base` (a tree), so that both are compared with the same lines even when the
 * branch was rebased onto a default branch that moved. A conflicted file keeps its markers, which only rejects more.
 */
async function onBase(git: Git, base: string, before: string): Promise<string> {
  const merged = await git.tryRun("merge-tree", "--write-tree", base, before);
  const tree = merged.out.split("\n")[0] ?? "";
  if (!/^[0-9a-f]{40,}$/.test(tree)) throw new Error(`Could not merge ${before} into ${base}: ${merged.out}`);
  return tree;
}

/**
 * The test files present on `base` where a fix changed or deleted lines that are not the card's own. Line by line:
 * everything in which the fixed file differs from `base` must lie where the card's file already differed before the
 * fix, so the card's lines may be rewritten while the base lines stay as they were and none are added among them.
 * Only files the fix touched count (so what the default branch changed itself never does).
 */
export async function touchedBaseTests(git: Git, base: string, before: string): Promise<string[]> {
  const names = async (...args: string[]) =>
    (await git.run("diff", "--name-only", "--no-renames", ...args)).split("\n").filter((f) => f !== "");
  const byFix = new Set(await names(before, "HEAD"));
  const candidates: string[] = [];
  for (const file of await names(base, "HEAD")) {
    if (!byFix.has(file) || !isTestFile(file)) continue;
    if ((await git.tryRun("cat-file", "-e", `${base}:${file}`)).ok) candidates.push(file);
  }
  if (candidates.length === 0) return [];
  const unfixed = await onBase(git, base, before);
  const touched: string[] = [];
  for (const file of candidates) {
    const kept = (await git.tryRun("cat-file", "-e", `HEAD:${file}`)).ok;
    const own = await changedRanges(git, base, unfixed, file);
    const now = await changedRanges(git, base, "HEAD", file);
    const inOwn = ([start, end]: [number, number]) => own.some(([s, e]) => s <= start && end <= e);
    if (!kept || !now.every(inOwn)) touched.push(file);
  }
  return touched;
}

const Unrelated = z.object({ unrelated: z.boolean().optional() });

/**
 * Whether a fang's report says the CI failure is unrelated to its change (`"unrelated": true` in its last
 * boros-report block).
 */
export function saysUnrelated(text: string): boolean {
  const re = /```boros-report\s*\n([\s\S]*?)\n```/g;
  let last: string | null = null;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) last = m[1] ?? null;
  if (!last) return false;
  try {
    const parsed = Unrelated.safeParse(JSON.parse(last));
    return parsed.success && parsed.data.unrelated === true;
  } catch {
    // Not JSON: the report itself is unreadable, so it claims nothing.
    return false;
  }
}
