import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { GitHubChecks } from "../checks/checks.ts";
import { credentialProgram } from "./credentials.ts";
import { COMMIT, JUDGEMENT_BEGAN_MS, RUNS, type Run, rerunOf, run, SUITES } from "./judging.ts";
import { API } from "./log-reading.ts";
import { type PlayedSecret, playNextSecrets } from "./played-secrets.ts";
import { REPOSITORY, shopWith } from "./shop.ts";

const folders: string[] = [];

export function removePlayedGitHub(): void {
  vi.unstubAllGlobals();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export const LISTING = `GET ${RUNS}`;
export const LISTING_OF_SUITES = `GET ${SUITES}`;
export const RERUN = `POST ${rerunOf(1)}`;
export const POLL_MS = 15_000;

export type Respond = (signal: AbortSignal) => Response | Promise<Response>;

export const listed =
  (...check_runs: readonly Run[]): Respond =>
  () =>
    Response.json({ check_runs });
export const refusedWith =
  (status: number, message: string): Respond =>
  () =>
    Response.json({ message }, { status });
export const failTimes = (times: number, words = "away"): Respond[] =>
  Array.from({ length: times }, (_, index) => refusedWith(503, `${words} ${index + 1}`));
export const noConnection: Respond = () => Promise.reject(new TypeError("fetch failed"));
export const noAnswerInTime: Respond = (signal) =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
export const cutInItsBody: Respond = () => {
  const pieces = [new TextEncoder().encode('{ "check_runs": [')];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.error(new TypeError("terminated"));
    },
  });
  return new Response(body);
};

export const noSuites: Respond = () => Response.json({ check_suites: [] });
export const passed = listed(run("verify", "completed", "success"));
export const going = listed(run("verify", "in_progress"));

type Asked = {
  readonly answers: Readonly<Record<string, readonly Respond[]>>;
  readonly timeoutMinutes?: number;
  readonly startTimeoutMinutes?: number;
  readonly timeoutMs?: number;
  readonly answerOfProgram?: string;
  readonly secrets?: readonly PlayedSecret[];
  readonly credentialTimeoutMs?: number;
};

export function gitHubThatAnswers({
  answers,
  timeoutMinutes = 60,
  startTimeoutMinutes = 60,
  timeoutMs = 5_000,
  answerOfProgram,
  secrets = [],
  ...limit
}: Asked) {
  playNextSecrets(secrets);
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (address: unknown, init: { method?: string; signal: AbortSignal }) => {
    const call = `${init.method ?? "GET"} ${String(address).slice(API.length)}`;
    const before = calls.filter((each) => each === call).length;
    calls.push(call);
    const respond = answers[call]?.[before] ?? (call === LISTING_OF_SUITES ? noSuites : undefined);
    return respond ? respond(init.signal) : Response.json({ message: "Not Found" }, { status: 404 });
  });
  const folder = mkdtempSync(join(tmpdir(), "boros-failed-listings-"));
  folders.push(folder);
  const { program } = credentialProgram(folder, "a-secret-of-the-test", answerOfProgram);
  const project = shopWith(program, {
    checks: { repository: REPOSITORY, timeoutMinutes, startTimeoutMinutes },
  });
  const pauses: number[] = [];
  let clock = JUDGEMENT_BEGAN_MS;
  const pause = async (ms: number) => {
    pauses.push(ms);
    clock += ms;
  };
  const checks = new GitHubChecks({ api: API, timeoutMs, now: () => clock, pause, ...limit });
  const timesCalled = (call: string) => calls.filter((each) => each === call).length;
  return {
    judge: () => checks.judge(project, COMMIT),
    judgeTrunk: () => checks.judgeTrunk(project, COMMIT),
    calls,
    pauses,
    timesCalled,
  };
}

export const pausesOf = (polls: number) => Array.from({ length: polls }, () => POLL_MS);
