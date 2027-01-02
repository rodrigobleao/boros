import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  checksOf,
  JUDGEMENT_BEGAN_MS,
  listedForMinutes,
  logAt,
  minutesWaited,
  RUNS,
  type Run,
  rerunOf,
  run,
  SUITES,
  startedAfter,
} from "../../testing/judging.ts";
import { checkIn, TRUNK_SUITE, trunkChecksOf, trunkRun } from "../../testing/judging-trunk.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;

const queued = (name: string, id = 1) => run(name, "queued", null, id);
const going = (name: string, id = 1) => run(name, "in_progress", null, id);
const passed = (name: string, id = 1) => run(name, "completed", "success", id);

const notEndedIn3Minutes = (name: string) => ({
  kind: "failed",
  gate: name,
  detail: `The check ${name} at the remote did not end in 3 minutes.`,
});

describe("a check that GitHub starts late", () => {
  it("passes when it ends within its time after its start, though the whole wait was longer than that time", async () => {
    const { checks, project, waits } = checksOf(
      await stage.open(),
      [
        ...listedForMinutes(4, [queued("verify")]),
        ...listedForMinutes(2, [startedAfter(4, going("verify"))]),
        [passed("verify")],
      ],
      {},
      { timeoutMinutes: 3 },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(minutesWaited(waits)).toBe(6);
  });

  it("refuses the work once it ran for its time since its start", async () => {
    const { checks, project, waits } = checksOf(
      await stage.open(),
      [...listedForMinutes(2, [queued("verify")]), [startedAfter(2, going("verify"))]],
      {},
      { timeoutMinutes: 3 },
    );

    expect(await checks.judge(project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
    expect(minutesWaited(waits)).toBe(5);
  });

  it.each([
    { how: "nothing", begun: going("verify") },
    { how: "null", begun: { ...going("verify"), started_at: null } },
  ])(
    "is counted from the look that found it in progress, and is not charged the queue, when GitHub says $how of its start",
    async ({ begun }) => {
      const { checks, project, waits } = checksOf(
        await stage.open(),
        [...listedForMinutes(2, [queued("verify")]), [begun]],
        {},
        { timeoutMinutes: 3 },
      );

      expect(await checks.judge(project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
      expect(minutesWaited(waits)).toBe(5);
    },
  );
});

describe("a check that GitHub had started before boros asked", () => {
  it("refuses the work at once when it already ran for its time", async () => {
    const { checks, project, waits } = checksOf(
      await stage.open(),
      [[startedAfter(-3, going("verify"))]],
      {},
      { timeoutMinutes: 3 },
    );

    expect(await checks.judge(project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
    expect(waits).toEqual([]);
  });

  it("is waited for only as long as is left of its time", async () => {
    const oneMsLeft = new Date(JUDGEMENT_BEGAN_MS - 3 * MS_PER_MINUTE + 1).toISOString();
    const { checks, project, waits } = checksOf(
      await stage.open(),
      [[{ ...going("verify"), started_at: oneMsLeft }]],
      {},
      { timeoutMinutes: 3 },
    );

    expect(await checks.judge(project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
    expect(waits).toEqual([15_000]);
  });

  it("is judged by how it ended when it ended, however long it ran", async () => {
    const { checks, project } = checksOf(await stage.open(), [[startedAfter(-60, passed("verify"))]]);
    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
  });
});

describe("a check that GitHub never starts", () => {
  it("is not judged once its time to be started is over: the question fails, names it, and says the same when asked again", async () => {
    const opened = await stage.open();
    const { checks, project, waits } = checksOf(opened, [[passed("lint", 2), queued("verify", 7)]]);
    const unjudged = new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(7)}`);

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(unjudged);
    expect(minutesWaited(waits)).toBe(5);
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(unjudged);
    expect(minutesWaited(waits)).toBe(10);
    expect(new Set(opened.github.asked())).toEqual(new Set([`GET ${SUITES}`, `GET ${RUNS}`]));
  });

  it("is counted from the first look that found it listed", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [
      ...listedForMinutes(2, []),
      [queued("verify")],
    ]);
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      "the check verify was not started in 5 minutes.",
    );
    expect(minutesWaited(waits)).toBe(7);
  });

  it("is judged when it is started by the last look before that time is over", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [
      ...listedForMinutes(5, [queued("verify")]),
      [startedAfter(5, going("verify"))],
      [passed("verify")],
    ]);
    expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
    expect(minutesWaited(waits)).toBe(5.25);
  });

  it.each(["queued", "waiting", "pending", "requested"])(
    "is not taken for started while GitHub says that it is %s, though it gives a start",
    async (status) => {
      const listed = startedAfter(-60, run("verify", status));
      const { checks, project, waits } = checksOf(await stage.open(), [[listed], [passed("verify")]]);
      expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
      expect(waits).toEqual([15_000]);
    },
  );
});

describe("a check that boros had run again", () => {
  const dropped = startedAfter(-60, run("verify", "completed", "cancelled", 7));

  it("is counted from the start of its new run, and not from the first one", async () => {
    const again = (...last: ReturnType<typeof run>[][]) => ({
      timeoutMinutes: 3,
      again: {
        7: [
          ...listedForMinutes(4, [dropped, queued("verify", 8)]),
          ...listedForMinutes(2, [dropped, startedAfter(4, going("verify", 8))]),
          ...last,
        ],
      },
    });
    const ended = again([dropped, passed("verify", 8)]);
    const passing = checksOf(await stage.open(), [[dropped]], {}, ended);
    expect(await passing.checks.judge(passing.project, COMMIT)).toEqual({ kind: "passed" });

    const endless = checksOf(await stage.open(), [[dropped]], {}, again());
    expect(await endless.checks.judge(endless.project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
    expect(minutesWaited(endless.waits)).toBe(7);
  });

  it("is not judged when its new run never shows, counted from when that run was asked for", async () => {
    const { checks, project, waits, changed } = checksOf(
      await stage.open(),
      [...listedForMinutes(2, [going("verify", 7)]), [dropped]],
      {},
      { again: { 7: [[dropped]] } },
    );
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify was not started in 5 minutes. ${SEEN(7)}`),
    );
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    expect(minutesWaited(waits)).toBe(7);
  });
});

describe("a check that was never started, beside another", () => {
  it("does not hide a check that refused the work, and is named last as one that had not ended", async () => {
    const { checks, project, waits } = checksOf(
      await stage.open(),
      [[queued("audit"), going("build", 2), run("verify", "completed", "failure", 7)]],
      logAt(7, "3 tests failed\n"),
    );
    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks had not ended: audit, build.`,
    });
    expect(minutesWaited(waits)).toBe(5);
  });

  it("is told after a check that is past its time since its start", async () => {
    const { checks, project } = checksOf(
      await stage.open(),
      [[queued("audit"), going("verify", 2)]],
      {},
      { timeoutMinutes: 3, startTimeoutMinutes: 3 },
    );
    expect(await checks.judge(project, COMMIT)).toEqual(notEndedIn3Minutes("verify"));
  });

  it("ends the wait, though the other still runs within its time", async () => {
    const { checks, project, waits } = checksOf(await stage.open(), [[going("audit", 2), queued("verify")]]);
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      "the check verify was not started in 5 minutes.",
    );
    expect(minutesWaited(waits)).toBe(5);
  });

  it("is told before a check that GitHub ended, of which no new run is asked", async () => {
    const { checks, project, changed } = checksOf(await stage.open(), [
      [run("audit", "completed", "cancelled", 7), queued("verify")],
    ]);
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      "the check verify was not started in 5 minutes.",
    );
    expect(changed()).toEqual([]);
  });
});

describe("a run of the trunk whose next check GitHub starts late", () => {
  const suites = [trunkRun("in_progress")];
  const lookup = checkIn(TRUNK_SUITE, "lookup", "success", 5);
  const verify = checkIn(TRUNK_SUITE, "verify", "success", 7);
  const forMinutes = (minutes: number, runs: Run[]) =>
    listedForMinutes(minutes, runs).map((listed) => ({ suites, runs: listed }));

  it("is waited for past the time that a check has to end", async () => {
    const { checks, project, waits } = trunkChecksOf(
      await stage.open(),
      [...forMinutes(3, [lookup]), { suites: [trunkRun()], runs: [lookup, verify] }],
      {},
      { timeoutMinutes: 2 },
    );

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(minutesWaited(waits)).toBe(3);
  });

  it("is counted from the look that found every listed check ended, and anew after each check that was started", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      ...forMinutes(1, [checkIn(TRUNK_SUITE, "lookup", null, 5)]),
      ...forMinutes(1, [lookup]),
      ...forMinutes(1, [lookup, checkIn(TRUNK_SUITE, "verify", null, 7)]),
      { suites, runs: [lookup, verify] },
    ]);

    await expect(checks.judgeTrunk(project, COMMIT)).rejects.toThrow("did not end in 5 minutes.");
    expect(minutesWaited(waits)).toBe(8);
  });
});
