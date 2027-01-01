import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, RUNS, run } from "../../testing/judging.ts";
import { type Stage, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const running = [run("verify", "in_progress")];
const ended = [run("verify", "completed", "success")];

function failListingAt({ github }: Stage, listing: number, status: number): void {
  const answerListing = github.answer;
  let listings = 0;
  github.answer = (call) => {
    if (call.path === RUNS) listings += 1;
    return call.path === RUNS && listings === listing
      ? { status, body: { message: "Not now" } }
      : answerListing(call);
  };
}

function askAndNoteLooksHeard(opened: Stage, rounds: Parameters<typeof checksOf>[1]) {
  const { checks, project, waits } = checksOf(opened, rounds);
  const waitsBeforeEachHeard: number[] = [];
  const ask = () =>
    checks.judge(project, COMMIT, undefined, () => {
      waitsBeforeEachHeard.push(waits.length);
    });
  return { ask, waitsBeforeEachHeard };
}

describe("each look at the checks of a commit that GitHub answered", () => {
  it("is heard before the wait for the next one, and the last one too", async () => {
    const { ask, waitsBeforeEachHeard } = askAndNoteLooksHeard(await stage.open(), [running, running, ended]);
    expect(await ask()).toEqual({ kind: "passed" });
    expect(waitsBeforeEachHeard).toEqual([0, 1, 2]);
  });

  it.each([
    { listing: 1, heard: [1, 2] },
    { listing: 2, heard: [0, 2] },
  ])(
    "is heard, and not the one whose listing GitHub failed at, number $listing",
    async ({ listing, heard }) => {
      const opened = await stage.open();
      const { ask, waitsBeforeEachHeard } = askAndNoteLooksHeard(opened, [running, ended]);
      failListingAt(opened, listing, 502);
      expect(await ask()).toEqual({ kind: "passed" });
      expect(waitsBeforeEachHeard).toEqual(heard);
    },
  );

  it("is heard, and not the one that GitHub refused", async () => {
    const opened = await stage.open();
    const { ask, waitsBeforeEachHeard } = askAndNoteLooksHeard(opened, [running]);
    failListingAt(opened, 2, 403);
    await expect(ask()).rejects.toThrow("GitHub answered 403");
    expect(waitsBeforeEachHeard).toEqual([0]);
  });
});
