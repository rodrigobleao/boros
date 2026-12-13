import type { Card } from "@boros/shared";
import type { CiVerdict } from "../ci/classify";
import { type Breakers, type StoredDiagnosis, type StoredFailure, testFile } from "./breakers";

/**
 * The diagnosis of an open circuit breaker (FIX-249): its failures grouped by signature, main read at its current
 * commit, and the action that matches. Main failing the same test opens main's health incident (whose critical fix
 * is filed with it); a green main with the same test failing on several cards files a FIX card naming the test; CI that
 * did not run on main waits and diagnoses again; anything else wakes the head with the grouped facts.
 */

/** Failures that share a signature: a failing test, or (when their runs named none) the jobs and steps. */
export interface FailureGroup {
  signature: string;
  /** The failing test, or null for runs that named only jobs and steps. */
  test: string | null;
  repo: string;
  cards: string[];
}

/** Main's CI at its current commit, as the diagnosis reads it. */
export type MainReading =
  | { kind: "read"; repo: string; sha: string; verdict: CiVerdict }
  | { kind: "unread"; repo: string; why: string };

/** What the grouped failures and main's CI say. */
export type Finding =
  | { kind: "main_red"; repo: string; sha: string; test: string | null }
  | { kind: "same_test"; repo: string; sha: string; test: string; cards: string[] }
  | { kind: "infrastructure"; repo: string; sha: string; detail: string }
  | { kind: "unclear"; why: string }
  /** Main's CI cannot tell yet (pending, not run, unread): diagnose again later. */
  | { kind: "wait"; why: string };

const JOBS = "jobs and steps (no test named)";

/** Group failures by signature, the largest group first. */
export function groupFailures(failures: readonly StoredFailure[]): FailureGroup[] {
  const by = new Map<string, FailureGroup>();
  const add = (repo: string, test: string | null, card: string) => {
    const signature = test ?? JOBS;
    const key = `${repo}\u0000${signature}`;
    const g = by.get(key) ?? { signature, test, repo, cards: [] };
    if (!g.cards.includes(card)) g.cards.push(card);
    by.set(key, g);
  };
  for (const f of failures) {
    if (f.tests.length === 0) add(f.repo, null, f.card);
    for (const t of f.tests) add(f.repo, t, f.card);
  }
  return [...by.values()].sort(
    (a, b) =>
      b.cards.length - a.cards.length ||
      Number(a.test === null) - Number(b.test === null) ||
      a.signature.localeCompare(b.signature),
  );
}

/** What the grouped failures and main's reading mean. */
export function diagnose(groups: readonly FailureGroup[], main: MainReading): Finding {
  if (main.kind === "unread")
    return { kind: "wait", why: `main of ${main.repo} could not be read: ${main.why}` };
  const v = main.verdict;
  const sha = main.sha;
  switch (v.kind) {
    case "none":
      return { kind: "wait", why: `no CI ran yet on main of ${main.repo} at ${sha.slice(0, 7)}` };
    case "pending":
      return { kind: "wait", why: `CI on main of ${main.repo} at ${sha.slice(0, 7)} is still running` };
    case "infrastructure":
      return { kind: "infrastructure", repo: main.repo, sha, detail: v.detail };
    case "flaky":
      if (!v.green)
        return {
          kind: "wait",
          why: `CI on main of ${main.repo} failed and is running again at ${sha.slice(0, 7)}`,
        };
      return green(groups, main.repo, sha);
    case "success":
      return green(groups, main.repo, sha);
    case "code": {
      const mine = groups.filter((g) => g.repo === main.repo);
      if (v.named === "jobs") {
        // Main names no test: it is red all the same, and nothing tells its failure from the cards'.
        return { kind: "main_red", repo: main.repo, sha, test: mine.find((g) => g.test)?.test ?? null };
      }
      const same = mine.find((g) => g.test !== null && v.failing.includes(g.test));
      if (same) return { kind: "main_red", repo: main.repo, sha, test: same.test };
      if (mine.every((g) => g.test === null)) return { kind: "main_red", repo: main.repo, sha, test: null };
      return {
        kind: "unclear",
        why: `main of ${main.repo} fails at ${sha.slice(0, 7)}, but not the tests the cards fail (${v.failing.slice(0, 3).join(", ")})`,
      };
    }
  }
}

function green(groups: readonly FailureGroup[], repo: string, sha: string): Finding {
  const same = groups.find((g) => g.repo === repo && g.test !== null && g.cards.length >= 2);
  if (same?.test) return { kind: "same_test", repo, sha, test: same.test, cards: same.cards };
  return {
    kind: "unclear",
    why: `main of ${repo} is green at ${sha.slice(0, 7)} and no test fails on more than one card`,
  };
}

/** The grouped failures in words, one line per group: for the head and the cards. */
export function groupLines(groups: readonly FailureGroup[]): string[] {
  return groups.map((g) => `- ${g.repo}: ${g.signature}: on ${g.cards.join(", ")}`);
}

/** What a breaker's diagnosis acts with. */
export interface DiagnosisDeps {
  now: () => Date;
  breakers: Pick<Breakers, "dueDiagnosis" | "diagnosed">;
  /** How long to wait before diagnosing again (main pending, unread or its CI did not run). */
  retryMinutes: () => number;
  /** Main's CI of a repository of the project at its current commit. */
  readMain: (project: string, repo: string) => Promise<MainReading>;
  /** Open main's health incident at `sha` (unless one is open); returns its critical fix card, or null. */
  openMainIncident: (project: string, repo: string, sha: string) => Promise<string | null>;
  /** File (or join) a FIX card naming the test that fails on several cards; returns its id. */
  fileTestFix: (project: string, finding: Extract<Finding, { kind: "same_test" }>) => Promise<string>;
  /** Wake the project's head with a brief. */
  wakeHead: (project: string, brief: string) => void;
}

/**
 * Diagnose a project's open breaker when its diagnosis is due, and act on it. Returns the diagnosis, or null when none
 * was due or main cannot tell yet (it is diagnosed again after the retry delay). A failing action is retried the
 * same way, and its error is thrown for the caller to report.
 */
export async function runDiagnosis(project: string, d: DiagnosisDeps): Promise<StoredDiagnosis | null> {
  const due = d.breakers.dueDiagnosis(project);
  if (!due) return null;
  const again = () => new Date(d.now().getTime() + d.retryMinutes() * 60_000).toISOString();
  const groups = groupFailures(due.failures);
  const repo = groups.find((g) => g.repo !== "")?.repo;
  try {
    const finding: Finding = repo
      ? diagnose(groups, await d.readMain(project, repo))
      : { kind: "unclear", why: "the failures name no repository" };
    if (finding.kind === "wait") {
      d.breakers.diagnosed(project, due.openedAt, null, again());
      return null;
    }
    const facts = groupLines(groups);
    let diagnosis: StoredDiagnosis;
    let retry: string | null = null;
    let trial: string | undefined;
    switch (finding.kind) {
      case "main_red": {
        const fix = await d.openMainIncident(project, finding.repo, finding.sha);
        trial = fix ?? undefined;
        diagnosis = {
          kind: "main_red",
          summary: `Diagnosis: main of ${finding.repo} fails ${finding.test ?? "its CI"} at ${finding.sha.slice(0, 7)}, as the cards do`,
          action: `Action: main's health incident is open and ${fix ?? "its critical fix"} fixes main first, as the breaker's one try`,
        };
        break;
      }
      case "same_test": {
        const id = await d.fileTestFix(project, finding);
        diagnosis = {
          kind: "same_test",
          summary: `Diagnosis: ${finding.test} fails on ${finding.cards.length} cards (${finding.cards.join(", ")}) while main of ${finding.repo} is green at ${finding.sha.slice(0, 7)}`,
          action: `Action: ${id} fixes the test; cards that cannot touch it start meanwhile`,
        };
        break;
      }
      case "infrastructure":
        retry = again();
        diagnosis = {
          kind: "infrastructure",
          summary: `Diagnosis: CI did not run on main of ${finding.repo} at ${finding.sha.slice(0, 7)} (${finding.detail})`,
          action: `Action: waiting for CI; boros reads main again at ${retry}`,
        };
        break;
      case "unclear":
        d.wakeHead(
          project,
          [
            "## Circuit breaker (FIX-249)",
            `The circuit breaker of ${project} opened: ${due.cause}. boros could not tell why: ${finding.why}.`,
            "Failures grouped by signature:",
            ...facts,
            `Read the cards' CI logs and decide: file a fix card, retry the cards, or close the breaker (POST /api/safety/breakers/${project}/close).`,
          ].join("\n"),
        );
        diagnosis = {
          kind: "unclear",
          summary: `Diagnosis unclear: ${finding.why}`,
          action: "Action: the head was woken with the grouped failures to decide",
        };
        break;
    }
    d.breakers.diagnosed(project, due.openedAt, diagnosis, retry, trial ? { trial } : {});
    return diagnosis;
  } catch (e) {
    d.breakers.diagnosed(project, due.openedAt, null, again());
    throw e;
  }
}

const TITLE = "Breaker: a test fails on several cards: ";

/** Where a printed test file lives in the repository. */
export type TestLocation =
  /** The file, from the repository root (several when the printed path is ambiguous). */
  | { kind: "found"; paths: string[] }
  /** No file matches: the closest existing folders (`<dir>/**`), or the printed path when no folder of it exists. */
  | { kind: "missing"; printed: string; scope: string[] };

/**
 * Resolve a test path as a CI job printed it (relative to the folder the job ran in, such as `apps/heart`) to the
 * repository's files: a file that is the path, or ends with `/<path>`. When none does, the deepest folder of the
 * path that exists in the repository, found the same way.
 */
export function locateTestFile(printed: string, files: readonly string[]): TestLocation {
  const clean = printed.replace(/^\.\//, "");
  const under = (p: string, tail: string) => p === tail || p.endsWith(`/${tail}`);
  const paths = files.filter((f) => under(f, clean));
  if (paths.length > 0) return { kind: "found", paths: [...paths].sort() };
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const segments = clean.split("/").slice(0, -1);
  for (let n = segments.length; n > 0; n--) {
    const tail = segments.slice(0, n).join("/");
    const found = [...dirs].filter((d) => under(d, tail)).sort();
    if (found.length > 0) return { kind: "missing", printed: clean, scope: found.map((d) => `${d}/**`) };
  }
  // No folder of the path exists either (a checkout that lags, a path the job printed from the root): the printed
  // path is the best guess left, and narrower than the whole repository.
  return { kind: "missing", printed: clean, scope: [clean] };
}

/**
 * The FIX card naming a test that fails on several cards while main is green: everything but id, time and risk.
 * `files` lists the repository's files, to turn the printed test path into a path from the repository root (FIX-264);
 * without it the printed path is used as it is.
 */
export function testFixDraft(m: {
  project: string;
  repo: string;
  test: string;
  cards: readonly string[];
  sha: string;
  files?: readonly string[];
}): Omit<Card, "id" | "createdAt"> {
  const file = testFile(m.test);
  const location: TestLocation | null = file && m.files ? locateTestFile(file, m.files) : null;
  const writeScope =
    location?.kind === "found"
      ? location.paths
      : location?.kind === "missing"
        ? location.scope
        : file
          ? [file]
          : ["**"];
  const notFound =
    location?.kind === "missing"
      ? [
          `The test file \`${location.printed}\` was not found in the repository at the time of filing: the write scope is the closest existing match (${location.scope.join(", ")}). Find where the test lives first.`,
        ]
      : [];
  return {
    title: `${TITLE}${m.test}`.slice(0, 200),
    project: m.project,
    repo: m.repo,
    type: "fix",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: ["systematic-debugging"],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope,
    tokenBudget: 150_000,
    acceptance: [
      `\`${m.test}\` passes reliably: it no longer fails on cards that do not touch it.`,
      "The cause is fixed, never hidden: no test is weakened, skipped or deleted to make CI pass.",
      "The project's checks pass.",
    ],
    description: [
      `The circuit breaker opened: the test \`${m.test}\` failed on ${m.cards.length} cards (${m.cards.join(", ")}) while CI on main was green at ${m.sha.slice(0, 12)}.`,
      "It is flaky or depends on something the cards share (order, time, the environment): find the cause and make it pass reliably.",
      ...notFound,
    ].join("\n\n"),
    references: [],
  };
}
