import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeGaveNoAnswer } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialProgram, silentProgram } from "../../testing/credentials.ts";
import { COMMIT, RUNS, type Run, run } from "../../testing/judging.ts";
import { API } from "../../testing/log-reading.ts";
import { BLOG, REPOSITORY, shopWith } from "../../testing/shop.ts";
import { GitHubChecks } from "../checks.ts";

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const SECRET = "a-secret-of-the-test";

function askWhatJobsDo(answer: (signal: AbortSignal) => Response | Promise<Response>, timeoutMs = 5_000) {
  const asked: { address: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (address: unknown, init: RequestInit & { signal: AbortSignal }) => {
    asked.push({ address: String(address), init });
    return answer(init.signal);
  });
  const folder = mkdtempSync(join(tmpdir(), "boros-jobs-"));
  folders.push(folder);
  const { program } = credentialProgram(folder, SECRET);
  const project = shopWith(program, { checks: { repository: REPOSITORY } });
  const pause = vi.fn(async () => {});
  const jobs = new GitHubChecks({ api: API, timeoutMs, pause }).readJobsOfCommit(project, COMMIT);
  return { jobs, asked, pause };
}

const readJobsListedAs = (check_runs: readonly Run[]) =>
  askWhatJobsDo(() => Response.json({ check_runs })).jobs;

const ended = run("lint", "completed", "success", 1);
const going = run("verify", "in_progress", null, 2);
const queued = run("mutation", "queued", null, 3);
const MUTATION_WAITS = { kind: "job_waits", waiting: [{ id: "3", name: "mutation" }], running: 0 };

describe("what the jobs of a commit do now, asked of GitHub", () => {
  it("is asked in one call that changes nothing, with the secret that the credential program hands over", async () => {
    const { jobs, asked, pause } = askWhatJobsDo(() => Response.json({ check_runs: [queued] }));

    expect(await jobs).toStrictEqual(MUTATION_WAITS);
    expect(asked.map(({ address }) => address)).toEqual([`${API}${RUNS}`]);
    expect(asked[0]?.init).toMatchObject({ method: "GET", headers: { authorization: `Bearer ${SECRET}` } });
    expect(pause).not.toHaveBeenCalled();
  });

  it("is that no job is listed yet when GitHub lists none", async () => {
    expect(await readJobsListedAs([])).toStrictEqual({ kind: "not_listed" });
  });

  it.each([
    ["first", [queued, going, ended]],
    ["last", [ended, going, queued]],
  ])(
    "is that a job waits beside one that runs when the one that is queued is listed %s among others",
    async (_, listed) => {
      expect(await readJobsListedAs(listed)).toStrictEqual({ ...MUTATION_WAITS, running: 1 });
    },
  );

  it("is every job that is queued, each by its id and its name as a gate, and how many are in progress", async () => {
    const long = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");
    const listed = [run(long, "queued", null, 8), going, queued, ended, run("audit", "in_progress", null, 5)];
    expect(await readJobsListedAs(listed)).toStrictEqual({
      kind: "job_waits",
      waiting: [
        { id: "8", name: "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]" },
        { id: "3", name: "mutation" },
      ],
      running: 2,
    });
  });

  it("is that none waits when every job is in progress or ended, however it ended, and that only the first runs", async () => {
    const refused = run("audit", "completed", "failure", 4);
    const cancelled = run("build", "completed", "cancelled", 5);
    expect(await readJobsListedAs([ended, going, refused, cancelled])).toStrictEqual({
      kind: "no_job_waits",
      running: 1,
    });
  });

  it.each([
    ["had ended well", ended],
    ["was cancelled", run("lint", "completed", "cancelled", 1)],
  ])(
    "is that a job waits, by the id of its new run, when the new run of one that %s is queued",
    async (_, before) => {
      const again = run("lint", "queued", null, 9);
      const newRunWaits = { kind: "job_waits", waiting: [{ id: "9", name: "lint" }], running: 0 };
      expect(await readJobsListedAs([again, before])).toStrictEqual(newRunWaits);
      expect(await readJobsListedAs([before, again])).toStrictEqual(newRunWaits);
    },
  );

  it("is another id for the new run of a job whose earlier run had waited and ended", async () => {
    const waited = await readJobsListedAs([run("lint", "queued", null, 1)]);
    const waitsAgain = await readJobsListedAs([ended, run("lint", "queued", null, 9)]);
    expect(waited).toMatchObject({ waiting: [{ id: "1", name: "lint" }] });
    expect(waitsAgain).toMatchObject({ waiting: [{ id: "9", name: "lint" }] });
  });

  it("is the new run alone when the run that it replaced is still listed as queued", async () => {
    const replaced = run("lint", "queued", null, 1);
    const waitsAgain = { kind: "job_waits", waiting: [{ id: "9", name: "lint" }], running: 0 };
    expect(await readJobsListedAs([replaced, run("lint", "queued", null, 9)])).toStrictEqual(waitsAgain);
    expect(await readJobsListedAs([run("lint", "in_progress", null, 9), replaced])).toStrictEqual({
      kind: "no_job_waits",
      running: 1,
    });
  });

  it("is two jobs when two that are queued have one name in two workflows", async () => {
    const inWorkflow = (suite: number, id: number) => ({
      ...run("lint", "queued", null, id),
      check_suite: { id: suite },
    });
    expect(await readJobsListedAs([inWorkflow(1, 1), inWorkflow(2, 9)])).toMatchObject({
      waiting: [{ id: "1" }, { id: "9" }],
    });
  });

  it.each(["waiting", "pending", "requested"])(
    "is that none waits for a machine and none runs when one is %s, which is to wait for something else",
    async (status) => {
      expect(await readJobsListedAs([ended, run("deploy", status)])).toStrictEqual({
        kind: "no_job_waits",
        running: 0,
      });
    },
  );
});

describe("a GitHub that does not say what the jobs of a commit do", () => {
  it("fails the question when it refuses the call", async () => {
    const { jobs } = askWhatJobsDo(() => Response.json({ message: "Not for you" }, { status: 403 }));
    await expect(jobs).rejects.toThrow(new Error(`GitHub answered 403 to GET ${RUNS}: Not for you`));
  });

  it.each([
    ["is no JSON", "<html>"],
    ["holds no list of runs", JSON.stringify({ message: "Not what was asked" })],
    ["lists a run with no status", JSON.stringify({ check_runs: [ended, { ...going, status: undefined }] })],
  ])("fails the question when its answer %s", async (_, body) => {
    await expect(askWhatJobsDo(() => new Response(body)).jobs).rejects.toThrow();
  });

  it("fails the question when no answer comes in the time that a call has", async () => {
    const neverAnswer = (signal: AbortSignal) =>
      new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    const { jobs } = askWhatJobsDo(neverAnswer, 50);
    await expect(jobs).rejects.toThrow(`GitHub gave no answer to GET ${RUNS}: `);
    await expect(jobs).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("fails the question, and tries nothing again, when the secret does not come in time", async () => {
    const calls = vi.fn();
    vi.stubGlobal("fetch", calls);
    const folder = mkdtempSync(join(tmpdir(), "boros-jobs-"));
    folders.push(folder);
    const silent = silentProgram(folder);
    const project = shopWith(silent.program, { checks: { repository: REPOSITORY } });
    const pause = vi.fn(async () => {});
    const checks = new GitHubChecks({ api: API, credentialTimeoutMs: 200, pause });

    await expect(checks.readJobsOfCommit(project, COMMIT)).rejects.toThrow(
      new Error(
        "The credential program of the project did not hand over the secret of github.com: it did not answer in time.",
      ),
    );
    expect(calls).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it("is not asked about a project that names no checks: the question fails", async () => {
    await expect(new GitHubChecks({ api: API }).readJobsOfCommit(BLOG, COMMIT)).rejects.toThrow(
      new Error("The project blog names no checks at its remote."),
    );
  });
});
