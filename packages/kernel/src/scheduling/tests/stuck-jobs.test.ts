import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type IdleLooksOfWaitingJobs,
  type JobsAfterLook,
  type LookAtJobsAsked,
  tellStuckJobsAfterLook,
} from "../stuck-jobs.ts";

const JOBS = ["a", "b", "c"];
const COULD_NOT_SAY: LookAtJobsAsked = { kind: "forge_could_not_say" };

const seen = (waiting: readonly string[], running = 0): LookAtJobsAsked => ({
  kind: "seen",
  waiting,
  running,
});

const readRow = (looks: readonly LookAtJobsAsked[]): JobsAfterLook[] => {
  let known: IdleLooksOfWaitingJobs = new Map();
  return looks.map((look) => {
    const after = tellStuckJobsAfterLook(known, look);
    known = after.known;
    return after;
  });
};

const stuckAtEachLook = (...looks: LookAtJobsAsked[]) => readRow(looks).map(({ stuck }) => stuck);

const isStuckByWholeRow = (row: readonly LookAtJobsAsked[], job: string): boolean => {
  const lastThree = row.slice(-3);
  return (
    lastThree.length === 3 &&
    lastThree.every((look) => look.kind === "seen" && look.running === 0 && look.waiting.includes(job))
  );
};

const waitingJobs = fc.subarray(JOBS);
const idleLook = fc
  .oneof({ weight: 2, arbitrary: fc.constant(JOBS) }, { weight: 1, arbitrary: waitingJobs })
  .map((waiting) => seen(waiting));
const lookWithOneRunning = fc
  .tuple(waitingJobs, fc.integer({ min: 1, max: 20 }))
  .map(([waiting, running]) => seen(waiting, running));
const anyLook = fc.oneof(
  { weight: 8, arbitrary: idleLook },
  { weight: 1, arbitrary: lookWithOneRunning },
  { weight: 1, arbitrary: fc.constant(COULD_NOT_SAY) },
);
const rowOfLooks = fc.array(anyLook, { maxLength: 20 });

describe("a job that waits for a machine, over any row of looks at the forge", () => {
  it("is stuck exactly when the last three looks all showed it waiting and none running", async () => {
    await fc.assert(
      fc.property(rowOfLooks, (looks) => {
        for (const [place, { stuck }] of readRow(looks).entries()) {
          const row = looks.slice(0, place + 1);
          expect([...stuck].sort()).toEqual(JOBS.filter((job) => isStuckByWholeRow(row, job)));
        }
      }),
    );
  });

  it("is not stuck after a look in which a job ran, and its row starts again", async () => {
    await fc.assert(
      fc.property(rowOfLooks, lookWithOneRunning, (looks, oneRuns) => {
        expect(readRow([...looks, oneRuns]).at(-1)).toEqual({ known: new Map(), stuck: [] });
      }),
    );
  });

  it("is not stuck after a look that the forge could not answer, and its row starts again", async () => {
    await fc.assert(
      fc.property(rowOfLooks, (looks) => {
        expect(readRow([...looks, COULD_NOT_SAY]).at(-1)).toEqual({ known: new Map(), stuck: [] });
      }),
    );
  });

  it("is never stuck in hundreds of looks that each show a job running", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 200, max: 500 }), fc.integer({ min: 1, max: 20 }), (count, running) => {
        const looks = Array.from({ length: count }, () => seen(JOBS, running));

        expect(readRow(looks).flatMap(({ stuck }) => stuck)).toEqual([]);
      }),
    );
  });
});

describe("the jobs told stuck", () => {
  it("are two at once when both waited at three looks with none running", () => {
    expect(stuckAtEachLook(seen(["a", "b"]), seen(["a", "b"]), seen(["a", "b"]))).toEqual([
      [],
      [],
      ["a", "b"],
    ]);
  });

  it("have one that came a look later only after three looks of its own", () => {
    const both = seen(["a", "b"]);

    expect(stuckAtEachLook(seen(["a"]), both, both, both)).toEqual([[], [], ["a"], ["a", "b"]]);
  });

  it("stay stuck at each further look that shows the same", () => {
    const alone = seen(["a"]);

    expect(stuckAtEachLook(alone, alone, alone, alone, alone)).toEqual([[], [], ["a"], ["a"], ["a"]]);
  });

  it("leave out one that did not wait in a look, until three more show it waiting", () => {
    const both = seen(["a", "b"]);

    expect(stuckAtEachLook(both, both, seen(["b"]), both, both, both)).toEqual([
      [],
      [],
      ["b"],
      ["b"],
      ["b"],
      ["a", "b"],
    ]);
  });

  it("are none until three looks follow one that the forge could not answer", () => {
    const alone = seen(["a"]);

    expect(stuckAtEachLook(alone, alone, COULD_NOT_SAY, alone, alone, alone)).toEqual([
      [],
      [],
      [],
      [],
      [],
      ["a"],
    ]);
  });
});
