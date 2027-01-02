import { CommitIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { GitHubChecks } from "../checks/checks.ts";
import type { FakeAnswer } from "./fake-github.ts";
import { REPOSITORY, type Stage, shopWith } from "./shop.ts";

export type StageOfChecks = {
  readonly github: Pick<Stage["github"], "url" | "answer" | "asked">;
  readonly helper: Pick<Stage["helper"], "program">;
};

/** The commit whose checks these tests ask about, and where GitHub lists every run of them. */
export const COMMIT = CommitIdSchema.parse("a".repeat(40));
export const RUNS = `/repos/${REPOSITORY}/commits/${COMMIT}/check-runs?per_page=100&filter=all`;
export const SUITES = `/repos/${REPOSITORY}/commits/${COMMIT}/check-suites?per_page=100`;

/** A run of a check, as GitHub lists one. */
export type Run = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  html_url?: string;
  check_suite?: { id: number } | null;
};

export const run = (name: string, status: string, conclusion: string | null = null, id = 1): Run => ({
  id,
  name,
  status,
  conclusion,
  html_url: `https://github.com/${REPOSITORY}/runs/${id}`,
});

export const JUDGEMENT_BEGAN_MS = 1_000_000;
const LOOKS_PER_MINUTE = 4;

export const startedAfter = (minutes: number, begun: Run): Run => ({
  ...begun,
  started_at: new Date(JUDGEMENT_BEGAN_MS + minutes * MS_PER_MINUTE).toISOString(),
});

export const listedForMinutes = (minutes: number, runs: Run[]): Run[][] =>
  Array.from({ length: minutes * LOOKS_PER_MINUTE }, () => runs);

export const minutesWaited = (waits: readonly number[]) =>
  waits.reduce((sum, ms) => sum + ms, 0) / MS_PER_MINUTE;

/** Where GitHub is asked to run a job again. */
export const rerunOf = (id: number) => `/repos/${REPOSITORY}/actions/jobs/${id}/rerun`;

/** The answers by which GitHub hands over what a job printed: where its log is, and the log. */
export function logAt(id: number, log: string): Record<string, FakeAnswer> {
  return {
    [`/repos/${REPOSITORY}/actions/jobs/${id}/logs`]: { status: 302, headers: { location: `/blob/${id}` } },
    [`/blob/${id}`]: { status: 200, body: log },
  };
}

export const PARTS_OF_LOG_ADDRESS = /blob|sig=|a-signature/;

export function logThatBreaksOffAt(id: number, start: string): Record<string, FakeAnswer> {
  const address = `/blob/${id}?sig=a-signature`;
  return {
    [`/repos/${REPOSITORY}/actions/jobs/${id}/logs`]: { status: 302, headers: { location: address } },
    [address]: { status: 200, body: start, breaksOff: true },
  };
}

export const annotationsPathOf = (id: number) =>
  `/repos/${REPOSITORY}/check-runs/${id}/annotations?per_page=100`;

export function annotationsAt(id: number, messages: readonly (string | null)[]): Record<string, FakeAnswer> {
  const body = messages.map((message) => ({ path: ".github", annotation_level: "failure", message }));
  return { [annotationsPathOf(id)]: { status: 200, body } };
}

/** What a test says of the project and of GitHub, beyond the runs that are listed and the other answers. */
export type Said = {
  /** The jobs that GitHub runs again when asked, by their number: what it lists from then on, as `rounds`. */
  readonly again?: Record<number, readonly Run[][]>;
  readonly timeoutMinutes?: number;
  readonly startTimeoutMinutes?: number;
  readonly reruns?: number;
  readonly certain?: readonly string[];
  readonly wrongChanges?: { readonly name: string; readonly command: readonly string[] };
};

/**
 * The checks of a project of the stage, with a clock that a test moves by waiting: each wait takes
 * as long as it says and no time at all. `rounds` is what GitHub answers each time it is asked for
 * the checks of the commit, the last answer for ever after. `more` is what it answers to other
 * paths: a log, a refusal to run a job again.
 */
export function checksOf(
  { github, helper }: StageOfChecks,
  rounds: readonly Run[][],
  more: Record<string, FakeAnswer> = {},
  said: Said = {},
) {
  // Not zero: how long was waited is told from two readings of the clock, not from one.
  let clock = JUDGEMENT_BEGAN_MS;
  let listed = rounds;
  let asked = 0;
  const waits: number[] = [];
  github.answer = (call) => {
    if (call.path === RUNS) {
      const answer = listed[Math.min(asked, listed.length - 1)] ?? [];
      asked += 1;
      return { status: 200, body: { check_runs: answer } };
    }
    if (call.path === SUITES) return { status: 200, body: { check_suites: [] } };
    const then = Object.entries(said.again ?? {}).find(([id]) => call.path === rerunOf(Number(id)))?.[1];
    if (then === undefined || call.method !== "POST") return more[call.path];
    listed = then;
    asked = 0;
    return { status: 201, body: {} };
  };
  const checks = new GitHubChecks({
    api: github.url,
    timeoutMs: 300,
    now: () => clock,
    pause: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  const { timeoutMinutes = 10, startTimeoutMinutes = 5, reruns, certain, wrongChanges } = said;
  const ofChecks = {
    repository: REPOSITORY,
    timeoutMinutes,
    startTimeoutMinutes,
    reruns,
    certain,
    wrongChanges,
  };
  const project = shopWith(helper.program, { checks: ofChecks });
  /** The calls that changed something at GitHub, each as its method and its path. */
  const changed = () => github.asked().filter((call) => !call.startsWith("GET "));
  return { checks, project, waits, changed };
}
