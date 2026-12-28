import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CommitId } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import {
  openUpdateBench,
  putFileAt,
  scriptThatAnswersFindings,
  type UpdateBench,
} from "../../testing/update-bench.ts";

vi.setConfig({ testTimeout: 60_000 });

const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const AT_WORK = { pid: 4_000_001, startedAt: "earlier" };

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => Promise.resolve(pid === AT_WORK.pid ? AT_WORK.startedAt : undefined),
}));

let bench: UpdateBench;
let putBacks: PutBackBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
  putBacks.writeLockOf(AT_WORK);
});
afterEach(() => {
  vi.restoreAllMocks();
  bench.remove();
});

async function expectRefused(why: string, limits?: { doctor: number }): Promise<void> {
  const versions = putBacks.bothVersions();
  const records = await bench.records();
  const kill = vi.spyOn(process, "kill");

  await expect(putBacks.putBack(limits)).rejects.toThrow(new Error(`nothing was put back: ${why}`));

  expect(putBacks.bothVersions()).toEqual(versions);
  expect(await bench.records()).toEqual(records);
  expect(kill.mock.calls.filter(([pid]) => pid === AT_WORK.pid)).toEqual([]);
  expect(putBacks.said).toEqual([]);
}

async function expectRefusedBeforeDoctorLooks(why: string): Promise<void> {
  const calls = bench.callsOfPrograms();
  putFileAt(putBacks.discarded, "left.txt", "older");

  await expectRefused(why);

  expect(bench.callsOfPrograms()).toEqual(calls);
  expect(existsSync(join(putBacks.discarded, "left.txt"))).toBe(true);
}

function shortOf(commit: CommitId): string {
  return commit.slice(0, 10);
}

function describeDoctorThatDidNotAgree(...found: string[]): string {
  return `the doctor of the previous version, commit ${shortOf(bench.running)} in ${putBacks.previous}, did not say that it can work here:\n${found.join("\n")}`;
}

describe("put-back moves nothing, ends no boros and says why", () => {
  it("when no move is recorded", async () => {
    await expectRefusedBeforeDoctorLooks(
      `no move of boros to a new commit is recorded in ${putBacks.given.dataDir}`,
    );
  });

  it("when the runtime is at the commit that the last move left already, as after a put-back", async () => {
    const { running, runtime } = bench;
    await putBacks.moveRuntime("new\n");
    execFileSync("git", ["-C", runtime.folder, "checkout", "--quiet", running]);

    await expectRefusedBeforeDoctorLooks(
      `${runtime.folder} is at commit ${shortOf(running)} already, the one that the last recorded move left`,
    );
  });

  it("when the runtime is at another commit than the last move took", async () => {
    const { runtime } = bench;
    const taken = await putBacks.moveRuntime("new\n");
    const newer = await bench.commitToTrunk("newer\n");
    execFileSync("git", ["-C", runtime.folder, "pull", "--quiet", "origin", "main"]);

    await expectRefusedBeforeDoctorLooks(
      `the last recorded move put commit ${shortOf(taken)} in ${runtime.folder}, where there is commit ${shortOf(newer)} now`,
    );
  });

  it("when the previous version is not there", async () => {
    await putBacks.moveRuntime("new\n");
    rmSync(putBacks.previous, { recursive: true });

    await expectRefusedBeforeDoctorLooks(
      `the last recorded move kept commit ${shortOf(bench.running)} in ${putBacks.previous}, where there is no commit that git can read now`,
    );
  });

  it("when the previous version is not at the commit that the last move left", async () => {
    const taken = await putBacks.moveRuntime("new\n");
    rmSync(putBacks.previous, { recursive: true });
    execFileSync("git", ["clone", "--quiet", bench.repository, putBacks.previous]);

    await expectRefusedBeforeDoctorLooks(
      `the last recorded move kept commit ${shortOf(bench.running)} in ${putBacks.previous}, where there is commit ${shortOf(taken)} now`,
    );
  });

  it("when the doctor of the previous version finds something wrong, which is printed without the rest", async () => {
    await putBacks.moveRuntime("new\n");
    const findings = [
      { name: "git", status: "ok", seen: "git is there." },
      { name: "database", status: "wrong", seen: "The database is\u001b[31m newer.", said: "one\ntwo" },
      { name: "disk", status: "warn", seen: "The disk is almost full." },
      { name: "remote", project: "shop", status: "wrong", seen: "The remote does not answer." },
    ];
    bench.writePrograms({ node: `${scriptThatAnswersFindings(...findings)}\nexit 1` });

    await expectRefused(
      describeDoctorThatDidNotAgree(
        "  database: The database is newer.",
        "  one",
        "  two",
        "  remote (shop): The remote does not answer.",
      ),
    );
  });

  it("when the doctor of the previous version fails and names nothing wrong, with all that it printed", async () => {
    await putBacks.moveRuntime("new\n");
    bench.writePrograms({ node: `${scriptThatAnswersFindings()}\necho broken >&2\nexit 3` });

    await expectRefused(
      describeDoctorThatDidNotAgree(
        "  broken",
        '  {"canWork":true,"findings":[]}',
        `  ${bench.runtime.node} ended with 3.`,
      ),
    );
  });

  it("when the doctor of the previous version does not end within its time limit", async () => {
    await putBacks.moveRuntime("new\n");
    bench.writePrograms({ node: "sleep 60" });

    await expectRefused(
      describeDoctorThatDidNotAgree(`  ${bench.runtime.node} was ended at its time limit of 50 ms.`),
      { doctor: 50 },
    );
  });

  it("when the previous version is too old for the database, as its own doctor finds", async () => {
    const { root, project } = bench;
    await putBacks.moveRuntime("new\n");
    const home = join(root, "home");
    mkdirSync(home);
    rmSync(join(putBacks.given.dataDir, "run.lock"));
    writeFileSync(join(root, "policy.yaml"), TEST_POLICY_FILE);
    writeFileSync(join(root, "shop.json"), JSON.stringify(project));
    const database = new DatabaseSync(join(putBacks.given.dataDir, "boros.db"));
    database.exec("pragma user_version = 100000");
    database.close();
    bench.writePrograms({ node: `shift\nHOME='${home}' exec '${process.execPath}' '${BOROS}' "$@"` });

    const refused = putBacks.putBack();

    await expect(refused).rejects.toThrow(
      /did not say that it can work here:\n {2}database: The database is at version 100000, and this boros knows version \d+: a newer boros made it, and this one refuses to open it\.$/,
    );
  });
});

it("is refused when the runtime moved while the doctor of the previous version looked", async () => {
  const { runtime } = bench;
  const taken = await putBacks.moveRuntime("new\n");
  const newer = await bench.commitToTrunk("newer\n");
  bench.writePrograms({ node: `git -C '${runtime.folder}' pull --quiet origin main` });

  await expect(putBacks.putBack()).rejects.toThrow(
    new Error(
      `nothing was put back: the last recorded move put commit ${shortOf(taken)} in ${runtime.folder}, where there is commit ${shortOf(newer)} now`,
    ),
  );

  expect(await bench.records()).toMatchObject([{ kind: "runtimeMoved" }]);
  expect(putBacks.said).toEqual([]);
});
