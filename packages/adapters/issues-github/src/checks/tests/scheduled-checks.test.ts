import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import { playSchedule } from "../../testing/played-schedule.ts";
import { fetchScheduledChecks } from "../scheduled-checks.ts";

const since = InstantSchema.parse(Date.parse("2026-12-21T07:00:00.000Z"));
const until = InstantSchema.parse(Date.parse("2026-12-28T07:00:00.000Z"));
const reach = { api: "https://github.test", token: "hand-it-over", timeoutMs: 1_000 };
const REPOSITORY = "acme/shop";
const RUNS = `/repos/${REPOSITORY}/actions/runs`;
const FIRST_PAGE = "per_page=100&page=1";
const ASKED_FOR_RUNS = `${RUNS}?event=schedule&branch=main&created=2026-12-21T07:00:00Z..2026-12-28T07:00:00Z&${FIRST_PAGE}`;

afterEach(() => vi.unstubAllGlobals());

function answerWith(answer: (path: string) => FakeAnswer | undefined) {
  vi.stubGlobal("fetch", async (address: string) => {
    const given = answer(address.slice(reach.api.length));
    if (given === undefined || given === "silence") throw new Error(`Nobody answers ${address}.`);
    return new Response(JSON.stringify(given.body), { status: given.status });
  });
}

const listed = (...names: string[]) =>
  fetchScheduledChecks(reach, { names, since, until, repository: REPOSITORY, branch: "main" });

const answerWithJob = (job: object) =>
  answerWith((path) =>
    path.startsWith(`${RUNS}/`)
      ? { status: 200, body: { jobs: [{ name: "audit", ...job }] } }
      : {
          status: 200,
          body: { workflow_runs: [{ id: 1, workflow_id: 1, created_at: "2026-12-22T07:00:00Z" }] },
        },
  );

type RunListed = { readonly workflow: number; readonly at: string; readonly jobs: readonly object[] };

const answerWithRuns = (runs: readonly RunListed[]) =>
  answerWith((path) => {
    const jobs = runs[Number(/runs\/(\d+)\/jobs/.exec(path)?.[1])]?.jobs;
    const workflow_runs = runs.map(({ workflow, at }, id) => ({ id, workflow_id: workflow, created_at: at }));
    return { status: 200, body: jobs ? { jobs } : { workflow_runs } };
  });

const audit = (conclusion: string) => ({ name: "audit", status: "completed", conclusion, runner_id: 7 });

describe("the checks that GitHub runs on a schedule", () => {
  it("are asked for on the branch of the trunk in the days of the week, and the jobs of each run after that", async () => {
    const schedule = playSchedule();
    schedule.ran([{ name: "audit", kind: "ended-well", startedAt: since + MS_PER_DAY }]);
    answerWith(schedule.answer);
    expect(await listed("audit")).toEqual([{ kind: "passed", name: "audit" }]);
    expect(schedule.asked).toEqual([ASKED_FOR_RUNS, `${RUNS}/0/jobs`]);
  });

  it("asks once for the jobs of a workflow that holds no check that is sought", async () => {
    const schedule = playSchedule();
    const hourly = Array.from({ length: 5 }, (_, hour) => ({
      name: "hourly",
      kind: "ended-well" as const,
      startedAt: until - hour * 60 * MS_PER_MINUTE,
    }));
    schedule.ran([...hourly, { name: "audit", kind: "refused", startedAt: since }]);
    answerWith(schedule.answer);
    expect(await listed("audit")).toEqual([{ kind: "refused", name: "audit" }]);
    expect(schedule.asked).toEqual([ASKED_FOR_RUNS, `${RUNS}/0/jobs`, `${RUNS}/5/jobs`]);
  });

  it("asks for no run older than the ones that said how each check ended", async () => {
    const schedule = playSchedule();
    const daily = [1, 2, 3].map((day) => ({
      name: "audit",
      kind: "ended-well" as const,
      startedAt: since + day * MS_PER_DAY,
    }));
    schedule.ran(daily);
    answerWith(schedule.answer);
    await listed("audit");
    expect(schedule.asked).toEqual([ASKED_FOR_RUNS, `${RUNS}/2/jobs`]);
  });

  it.each([
    ["success", 7, { kind: "passed" }],
    ["neutral", 7, { kind: "passed" }],
    ["failure", 7, { kind: "refused" }],
    ["timed_out", 7, { kind: "refused" }],
    ["failure", undefined, { kind: "refused" }],
    ["cancelled", 7, { kind: "did_not_run", why: "cancelled" }],
    ["startup_failure", 7, { kind: "did_not_run", why: "cancelled" }],
    ["stale", 7, { kind: "did_not_run", why: "cancelled" }],
    ["cancelled", null, { kind: "did_not_run", why: "no_machine" }],
    ["failure", 0, { kind: "did_not_run", why: "no_machine" }],
  ])("that ended as %s on the machine %s are told as %o", async (conclusion, runner_id, told) => {
    answerWithJob({ status: "completed", conclusion, runner_id });
    expect(await listed("audit")).toEqual([{ name: "audit", ...told }]);
  });

  it("are found by the start of a name that is longer than a project file may hold", async () => {
    const name = `${"a".repeat(54)} [cut]`;
    answerWithJob({ name: "a".repeat(90), status: "completed", conclusion: "success", runner_id: 7 });
    expect(await listed(name)).toEqual([{ kind: "passed", name }]);
  });

  it("are told by the run with the larger number, of two that began at the same second", async () => {
    const at = "2026-12-22T07:00:00Z";
    answerWithRuns([
      { workflow: 1, at, jobs: [audit("success")] },
      { workflow: 1, at, jobs: [audit("failure")] },
    ]);
    expect(await listed("audit")).toEqual([{ kind: "refused", name: "audit" }]);
  });

  it("are looked for in an older run of a workflow whose newest run lists no job yet", async () => {
    answerWithRuns([
      { workflow: 1, at: "2026-12-22T07:00:00Z", jobs: [audit("success")] },
      { workflow: 1, at: "2026-12-23T07:00:00Z", jobs: [] },
    ]);
    expect(await listed("audit")).toEqual([{ kind: "passed", name: "audit" }]);
  });

  it("are not guessed when GitHub refuses the question", async () => {
    answerWith(() => ({ status: 503, body: { message: "Away." } }));
    await expect(listed("audit")).rejects.toThrow(/^GitHub answered 503 to GET .*: Away\.$/);
  });
});
