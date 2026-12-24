import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, logAt, run } from "./testing/judging.ts";
import { REPOSITORY, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;

const failed = (name: string, id: number) => run(name, "completed", "failure", id);

describe("checks that refused the work, of which the project says one is certain", () => {
  it("are told by the certain one first, whatever its name, and the other is named beside it", async () => {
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
      detail: `The check static at the remote ended as failure. ${SEEN(3)}\nThe end of what it printed:\npolicy.ts has 314 lines\n\nThese checks refused the work too: key-scan.`,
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
