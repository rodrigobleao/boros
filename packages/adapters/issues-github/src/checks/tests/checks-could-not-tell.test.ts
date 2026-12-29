import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, run } from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;
const COULD_NOT_TELL = `${NOT_JUDGED} the check mutation ran and could tell nothing about the change.`;

const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const passed = (name: string, id: number) => run(name, "completed", "success", id);

/** What the mutation job of the workflow prints when the tool reaches no verdict, and what GitHub prints after it. */
const BLIND = [
  "2026-12-22T10:00:00.0000000Z Mutation: nothing can be told. The trunk could not be read.",
  "2026-12-22T10:00:01.0000000Z The mutation gate could tell nothing about this change.",
  "2026-12-22T10:00:02.0000000Z ##[error]Process completed with exit code 2.",
  "2026-12-22T10:00:03.0000000Z Cleaning up orphan processes",
  "",
].join("\n");

describe("a check that ran and said it could tell nothing about the change", () => {
  it("refuses nothing: the question fails, names the check, and nothing is run again", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(
      opened,
      [[passed("verify", 7), failed("mutation", 5)]],
      logAt(5, BLIND),
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(new Error(`${COULD_NOT_TELL} ${SEEN(5)}`));
    expect(changed()).toEqual([]);
  });

  it("is told so whichever way the lines of its log end", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(
      opened,
      [[failed("mutation", 5)]],
      logAt(5, BLIND.replaceAll("\n", "\r\n")),
    );
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(new Error(`${COULD_NOT_TELL} ${SEEN(5)}`));
  });

  it("says so without an address when GitHub gave none", async () => {
    const bare = { id: 5, name: "mutation", status: "completed", conclusion: "failure" };
    const { checks, project } = checksOf(await stage.open(), [[bare]], logAt(5, BLIND));
    await expect(checks.judge(project, COMMIT)).rejects.toThrow(new Error(COULD_NOT_TELL));
  });

  it("is not the one named beside a check that refused the work for real", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(opened, [[failed("mutation", 5), failed("verify", 7)]], {
      ...logAt(5, BLIND),
      ...logAt(7, "3 tests failed\n"),
    });

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: mutation (failure).`,
    });
    expect(changed()).toEqual([]);
  });

  it("refuses nothing either when it comes after one that refused the work and before another", async () => {
    const opened = await stage.open();
    const runs = [failed("audit", 3), failed("mutation", 5), failed("verify", 7), passed("lint", 2)];
    const { checks, project, changed } = checksOf(
      opened,
      [[...runs, run("build", "completed", "stale", 4)]],
      {
        ...logAt(3, "a flaw was found\n"),
        ...logAt(5, BLIND),
        ...logAt(7, "3 tests failed\n"),
      },
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "audit",
      detail: `The check audit at the remote ended as failure. ${SEEN(3)}\nThe end of what it printed:\na flaw was found\n\nThe check verify at the remote ended as failure. ${SEEN(7)}\nThe end of what it printed:\n3 tests failed\n\nThese checks did not end well either: mutation (failure), build (stale).`,
    });
    expect(changed()).toEqual([]);
  });

  it("leaves the only check that refused the work to be told with all that is kept of its log", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(opened, [[failed("audit", 3), failed("mutation", 5)]], {
      ...logAt(3, `${"x".repeat(7_000)}\n`),
      ...logAt(5, BLIND),
    });

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "audit",
      detail: `The check audit at the remote ended as failure. ${SEEN(3)}\nThe end of what it printed:\n${"x".repeat(5_999)}\n\nThese checks did not end well either: mutation (failure).`,
    });
  });

  it("does not end the wait while another check runs, which may still refuse the work", async () => {
    const opened = await stage.open();
    const blind = failed("mutation", 5);
    const { checks, project, waits } = checksOf(
      opened,
      [
        [blind, run("lint", "in_progress", null, 2)],
        [blind, failed("lint", 2)],
      ],
      { ...logAt(5, BLIND), ...logAt(2, "a line too long\n") },
    );

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "lint" });
    expect(waits).toEqual([15_000]);
  });

  it("is passed over at the time limit too: the check that did not end is the one that is named", async () => {
    const { checks, project } = checksOf(
      await stage.open(),
      [[failed("mutation", 5), run("verify", "in_progress", null, 7)]],
      logAt(5, BLIND),
    );

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "verify",
      detail: "The check verify at the remote did not end in 10 minutes.",
    });
  });

  it("is not run again, nor is a check beside it that GitHub ended", async () => {
    const opened = await stage.open();
    const runs = [failed("mutation", 5), run("verify", "completed", "cancelled", 7)];
    const { checks, project, changed } = checksOf(opened, [runs], logAt(5, BLIND));

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(new Error(`${COULD_NOT_TELL} ${SEEN(5)}`));
    expect(changed()).toEqual([]);
  });

  it("is a refusal when the words only sit inside a longer line", async () => {
    const opened = await stage.open();
    const log =
      "Mutation: The mutation gate could tell nothing about this change. 3 lines were left untried.\n";
    const { checks, project, changed } = checksOf(opened, [[failed("mutation", 5)]], logAt(5, log));

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: "mutation",
      detail: `The check mutation at the remote ended as failure. ${SEEN(5)}\nThe end of what it printed:\n${log}`,
    });
    expect(changed()).toEqual([]);
  });
});

const NOT_PULLED = [
  '2026-12-24T09:44:00.0000000Z Error response from daemon: Head "https://registry-1.docker.io/v2/library/busybox/manifests/sha256:5b0d": unauthorized: incorrect username or password',
  "2026-12-24T09:44:01.0000000Z The image of the tests could not be pulled, so this check could tell nothing about this change.",
  "2026-12-24T09:44:02.0000000Z ##[error]Process completed with exit code 1.",
  "",
].join("\n");

describe("a check whose image the registry would not give", () => {
  it("did not judge the change: the question fails, names the check, and nothing is run again", async () => {
    const opened = await stage.open();
    const { checks, project, changed } = checksOf(
      opened,
      [[failed("verify", 7), passed("static", 3)]],
      logAt(7, NOT_PULLED),
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the check verify ran and could tell nothing about the change. ${SEEN(7)}`),
    );
    expect(changed()).toEqual([]);
  });

  it("is no certain refusal either, in a job that the project names as certain", async () => {
    const opened = await stage.open();
    const { checks, project } = checksOf(
      opened,
      [[failed("mutation", 5)]],
      logAt(5, NOT_PULLED.replaceAll("\n", "\r\n")),
      {
        certain: ["mutation"],
      },
    );

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(new Error(`${COULD_NOT_TELL} ${SEEN(5)}`));
  });

  it("is a refusal when the words only start a longer line", async () => {
    const opened = await stage.open();
    const log =
      "The image of the tests could not be pulled, so this check could tell nothing about this change. Or so it seems.\n";
    const { checks, project } = checksOf(opened, [[failed("verify", 7)]], logAt(7, log));

    expect(await checks.judge(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
  });
});

describe("a pattern scan whose image the registry would not give", () => {
  it("did not judge the change: the question fails, names the check, and nothing is run again", async () => {
    const opened = await stage.open();
    const log = [
      "2026-12-24T09:44:00.0000000Z Error response from daemon: toomanyrequests: You have reached your pull rate limit.",
      "2026-12-24T09:44:01.0000000Z The image of the pattern scanner could not be pulled, so this check could tell nothing about this change.",
      "2026-12-24T09:44:02.0000000Z ##[error]Process completed with exit code 1.",
      "",
    ].join("\n");
    const { checks, project, changed } = checksOf(opened, [[failed("pattern-scan", 8)]], logAt(8, log));

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(
        `${NOT_JUDGED} the check pattern-scan ran and could tell nothing about the change. ${SEEN(8)}`,
      ),
    );
    expect(changed()).toEqual([]);
  });
});
