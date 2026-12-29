import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, rerunOf, run } from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;

const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const timedOut = (name: string, id: number) => run(name, "completed", "timed_out", id);

const PAST_ITS_TIME =
  "##[error]The job running on runner GitHub Actions 12 has exceeded the maximum execution time of 75 minutes.\n";

describe("checks that refused the work, of which the project says one is certain", () => {
  it("are told with the certain one first, whatever its name, and then the other, each with the end of what it printed", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(
      opened,
      [[failed("key-scan", 4), failed("static", 3)]],
      { ...logAt(3, "policy.ts has 314 lines\n"), ...logAt(4, "a key was found\n") },
      { certain: ["static"] },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "static",
      detail: `The check static at the remote ended as failure. ${SEEN(3)}\nThe end of what it printed:\npolicy.ts has 314 lines\n\nThe check key-scan at the remote ended as failure. ${SEEN(4)}\nThe end of what it printed:\na key was found\n`,
    });
    expect(changed()).toEqual([]);
  });

  it("are told in the order of their names when none is certain", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, [[failed("static", 3), failed("key-scan", 4)]], {
      ...logAt(3, "policy.ts has 314 lines\n"),
      ...logAt(4, "a key was found\n"),
    });

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "key-scan" });
  });

  it("are told by the next one when the certain one could tell nothing", async () => {
    const opened = await stage.open();
    const blind = "The mutation gate could tell nothing about this change.\n";
    const { checks, project } = checksOf(
      opened,
      [[failed("verify", 7), failed("mutation", 5)]],
      { ...logAt(5, blind), ...logAt(7, "3 tests failed\n") },
      { certain: ["mutation"] },
    );

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
  });
});

describe("a job of the matrix of a check that the project says is certain", () => {
  it("is told before another check that refused the work and comes earlier by name", async () => {
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [[failed("key-scan", 4), failed("mutation shard 3", 5)]],
      { ...logAt(4, "a key was found\n"), ...logAt(5, "3 wrong changes were not noticed\n") },
      { certain: ["static", "mutation"] },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "mutation shard 3",
      detail: `The check mutation shard 3 at the remote ended as failure. ${SEEN(5)}\nThe end of what it printed:\n3 wrong changes were not noticed\n\nThe check key-scan at the remote ended as failure. ${SEEN(4)}\nThe end of what it printed:\na key was found\n`,
    });
    expect(changed()).toEqual([]);
  });

  it("is not a check whose name only starts with the same letters: that one waits for its turn by name", async () => {
    const { checks, project } = checksOf(
      await stage.open(),
      [[failed("key-scan", 4), failed("mutation-report", 5)]],
      {},
      { certain: ["mutation"] },
    );

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "key-scan" });
  });

  it.each(["cancelled", "startup_failure", "stale"])(
    "is run again at GitHub when it ended as %s, and the checks pass when the new run ends well",
    async (conclusion) => {
      const dropped = run("mutation shard 3", "completed", conclusion, 5);
      const { checks, project, changed } = checksOf(
        await stage.open(),
        [[dropped]],
        {},
        {
          certain: ["mutation"],
          again: { 5: [[dropped, run("mutation shard 3", "completed", "success", 6)]] },
        },
      );

      expect(await checks.judge(project, COMMIT)).toEqual({ kind: "passed" });
      expect(changed()).toEqual([`POST ${rerunOf(5)}`]);
    },
  );

  it("is run again no more times than the project says, and then the question fails", async () => {
    const dropped = [5, 6].map((id) => run("mutation shard 3", "completed", "cancelled", id));
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [dropped.slice(0, 1)],
      {},
      { certain: ["mutation"], reruns: 1, again: { 5: [dropped] } },
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      `the check mutation shard 3 ended as cancelled. Times it was run: 2. ${SEEN(6)}`,
    );
    expect(changed()).toEqual([`POST ${rerunOf(5)}`]);
  });

  it("refuses nothing when it failed and said that it could tell nothing", async () => {
    const { checks, project, changed } = checksOf(
      await stage.open(),
      [[failed("mutation shard 3", 5)]],
      logAt(5, "The mutation gate could tell nothing about this change.\n"),
      { certain: ["mutation"] },
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      `the check mutation shard 3 ran and could tell nothing about the change. ${SEEN(5)}`,
    );
    expect(changed()).toEqual([]);
  });
});

describe("a job of the matrix of a certain check that GitHub ended for time", () => {
  it.each(["timed_out", "cancelled"])(
    "refuses the work, and says that it is not certain, when it ended as %s",
    async (conclusion) => {
      const { checks, project, changed } = checksOf(
        await stage.open(),
        [[run("mutation shard 3", "completed", conclusion, 5)]],
        logAt(5, PAST_ITS_TIME),
        { certain: ["mutation"] },
      );

      expect(await checks.judge(project, COMMIT)).toEqual({
        kind: "failed",
        gate: "mutation shard 3",
        detail: `The check mutation shard 3 at the remote ended as ${conclusion}. ${SEEN(5)}\nThe end of what it printed:\n${PAST_ITS_TIME}`,
        certain: false,
      });
      expect(changed()).toEqual([]);
    },
  );

  it.each(["key-scan", "mutation shard 4"])(
    "is not put ahead of %s, which failed and is told first with no word on its certainty",
    async (other) => {
      const { checks, project } = checksOf(
        await stage.open(),
        [[timedOut("mutation shard 3", 5), failed(other, 6)]],
        {},
        { certain: ["mutation"] },
      );

      expect(await checks.judge(project, COMMIT)).toEqual({
        kind: "failed",
        gate: other,
        detail: `The check ${other} at the remote ended as failure. ${SEEN(6)}\nThe check mutation shard 3 at the remote ended as timed_out. ${SEEN(5)}`,
      });
    },
  );

  it("is not one that failed by itself, whatever its log says of time", async () => {
    const { checks, project } = checksOf(
      await stage.open(),
      [[failed("mutation shard 3", 5)]],
      logAt(5, PAST_ITS_TIME),
      { certain: ["mutation"] },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "mutation shard 3",
      detail: `The check mutation shard 3 at the remote ended as failure. ${SEEN(5)}\nThe end of what it printed:\n${PAST_ITS_TIME}`,
    });
  });
});
