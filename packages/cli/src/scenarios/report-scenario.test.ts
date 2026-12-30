import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_DAYS_RULE, reportOf, reportOn, summaryOver, WorkReportSchema } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, reportLines, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { EXIT_USAGE } from "../constants.ts";
import { policyHashOf } from "../installation/policy-hash.ts";
import { summaryLines } from "../reports/summary.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

describe("the report of a project, with real git and a real database", () => {
  it("says how its work went", async () => {
    const { project } = installed;
    const app = compose(installed);
    try {
      await submit(app, project, books);
      await work(app, installed.dataDir);
      expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      const untouched =
        "1 of 1 merged with no retry and no new plan, 0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 1 stream refused by a gate, 0 of 1 stream cancelled";
      expect(reportLines(await reportOn(app, project))).toEqual([
        "streams   1: 1 merged, 0 under way, 0 parked",
        expect.stringMatching(/^median {4}2 sessions, 0 tokens, \$0\.00, \d+s to the trunk$/),
        "reviews   0 changes read, 0 approved at the first reading",
        "steps     2 committed, 2 at their first run",
        "attempts  2 steps tried, 2 finished by the hands that started them",
        "diagnoses 0 asked, 0 answered, 0 steps finished after one, 0 went on to a new plan",
        "rescues   0 steps handed to the rescue, 0 finished by it",
        "replans   0 new plans of what was left, 0 carried out to the last step",
        "plans     0 streams planned by boros, 0 plannings that gave no plan",
        "gates     0 refusals asked again, 0 of them did not repeat",
        "routes    0 sessions on another route while their own was held",
        "owner     stepped in 0 times in 0 streams: 0 resumed, 0 let in afterwards, 0 cancelled or stopped; 1 stream reached the trunk without it",
        "rework    1 of 1 merged with no retry and no new plan",
        "clashes   0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted",
        "refusals  0 of 1 stream refused by a gate",
        "cancels   0 of 1 stream cancelled",
        "readings  0 reviews of the whole change: 0 approved, 0 rejected, 0 with no verdict",
        "readings  0 reviews of what changed since an approval: 0 approved, 0 rejected, 0 with no verdict",
        `policy    ${policyHashOf(installed.settings.policy)}: 1 stream, 1 merged, 0 of 0 changes approved at the first reading, median cost per merged stream $0.00, ${untouched}`,
        `boros     ${app.startConditions?.borosCommit?.slice(0, 10) ?? "not recorded"}: 1 stream, 1 merged, 0 of 0 changes approved at the first reading, median cost per merged stream $0.00, ${untouched}`,
        "size      first plan of one step, 0 of 1 stream with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
        `size      first plan of two steps, 1 of 1 stream with a plan: 1 stream, 1 merged, 0 of 0 changes approved at the first reading, median cost per merged stream $0.00, ${untouched}`,
        "size      first plan of three or more steps, 0 of 1 stream with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
        "looks     0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
        "spent     0 tokens, $0.00",
      ]);
      expect((await reportOn(app, project, 7)).streams).toBe(1);
      const summarized = await summaryOver(app, project, 1);
      expect(summarized.merged).toEqual([expect.objectContaining({ stream: "books" })]);
      const [merged] = summarized.merged;
      expect(summaryLines(summarized)).toContain(
        `  books (Sell books in the shop.)  commit ${merged?.commit.slice(0, 10)}, trunk not read after it`,
      );
    } finally {
      await app.store.close();
    }
  });
});

describe("the report of a project, as a person reads it", () => {
  it("says how many refusals of the gates were asked again, and how many of those did not repeat", () => {
    const lines = reportLines({ ...reportOf([]), gatesAskedAgain: 3, gateRefusalsNotRepeated: 2 });
    expect(lines).toContain("gates     3 refusals asked again, 2 of them did not repeat");
  });

  it("says how many sessions ran on another route while their own was held, and none when none did", () => {
    const lines = reportLines({ ...reportOf([]), sessionsOnOtherRoute: 3 });
    expect(lines).toContain("routes    3 sessions on another route while their own was held");
    expect(reportLines({ ...reportOf([]), sessionsOnOtherRoute: 1 })).toContain(
      "routes    1 session on another route while their own was held",
    );
    expect(reportLines(reportOf([]))).toContain(
      "routes    0 sessions on another route while their own was held",
    );
  });

  it("says how often the owner stepped in and in how many streams, and how many streams needed nobody", () => {
    const owner = { resumed: 1, authorized: 1, cancelled: 1, streams: 2 };
    const lines = reportLines({ ...reportOf([]), owner, mergedWithoutOwner: 4 });
    expect(lines).toContain(
      "owner     stepped in 3 times in 2 streams: 1 resumed, 1 let in afterwards, 1 cancelled or stopped; 4 streams reached the trunk without it",
    );
    const once = { resumed: 0, authorized: 0, cancelled: 1, streams: 1 };
    expect(reportLines({ ...reportOf([]), owner: once, mergedWithoutOwner: 1 })).toContain(
      "owner     stepped in 1 time in 1 stream: 0 resumed, 0 let in afterwards, 1 cancelled or stopped; 1 stream reached the trunk without it",
    );
    expect(reportLines(reportOf([]))).toContain(
      "owner     stepped in 0 times in 0 streams: 0 resumed, 0 let in afterwards, 0 cancelled or stopped; 0 streams reached the trunk without it",
    );
  });
});

describe("the report of a project, asked of the command line", () => {
  const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
  const DAY_MS = 86_400_000;
  const asked = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

  function boros(...args: string[]) {
    const flags = ["--disable-warning=ExperimentalWarning"];
    return spawnSync(process.execPath, [...flags, BOROS, "report", ...args, ...asked], {
      cwd: installed.folder,
      encoding: "utf8",
    });
  }

  it("covers all the work, or the streams that began in the last days when it is told how many", async () => {
    const { folder, project } = installed;
    writeFileSync(join(folder, "project.json"), JSON.stringify({ ...project, repository: "project.git" }));
    writeFileSync(join(folder, "policy.yaml"), TEST_POLICY_FILE);
    // A stream that was asked for three days ago, by a boros whose clock says so.
    const app = compose(installed);
    const clock = { now: () => InstantSchema.parse(Date.now() - 3 * DAY_MS) };
    await submit({ ...app, clock }, project, books);
    await app.store.close();

    const streamsIn = (...days: string[]) =>
      WorkReportSchema.parse(JSON.parse(boros("--json", ...days).stdout)).streams;
    expect([streamsIn(), streamsIn("--days", "1"), streamsIn("--days", "7")]).toEqual([1, 0, 1]);
    expect(boros().stdout.split("\n")[0]).toBe("streams   1: 0 merged, 1 under way, 0 parked");
  });

  it("says in one sentence, and with no usage, that the number of days is not whole, or not one at least", () => {
    const { folder, project } = installed;
    writeFileSync(join(folder, "project.json"), JSON.stringify({ ...project, repository: "project.git" }));
    writeFileSync(join(folder, "policy.yaml"), TEST_POLICY_FILE);
    for (const days of ["0.5", "0"]) {
      const wrong = boros(`--days=${days}`);
      expect(wrong.status, days).toBe(EXIT_USAGE);
      expect(wrong.stdout, days).toBe("");
      expect(wrong.stderr, days).toBe(`boros: days: ${REPORT_DAYS_RULE}\n`);
    }
  });
});
