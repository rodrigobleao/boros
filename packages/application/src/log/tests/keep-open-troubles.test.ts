import { MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, WorkTransaction } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { keepOpenTroubles } from "../keep-open-troubles.ts";
import { listTroublesToShow } from "../open-troubles.ts";
import { subjectOfMomentaryTroubles, subjectThatEnded, subjectThatMayWorkAgain } from "../troubles.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const ISSUES = subjectThatMayWorkAgain("the issues of the project shop");
const NOTICE = subjectThatEnded("the effect effect-1");
const API = subjectOfMomentaryTroubles("the API");
const START_MS = 1_000;

class StoreThatNotesWrites extends MemoryStore {
  readonly writes: string[] = [];
  whyWritesFail: string | undefined;

  override transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return super.transaction((tx) =>
      work({
        ...tx,
        replaceOpenTroubles: (subject, wrong) => {
          if (this.whyWritesFail !== undefined) throw new Error(this.whyWritesFail);
          this.writes.push([subject.about, ...wrong.map(({ words }) => words)].join(" | "));
          return tx.replaceOpenTroubles(subject, wrong);
        },
        dropOpenTroubles: () => {
          if (this.whyWritesFail !== undefined) throw new Error(this.whyWritesFail);
          return tx.dropOpenTroubles();
        },
      }),
    );
  }
}

async function startKeeping() {
  const store = new StoreThatNotesWrites();
  const clock = handClock(START_MS);
  const troubles = new RecordedTroubles();
  const said: string[] = [];
  const app = { store, clock, troubles };
  const keeping = await keepOpenTroubles(app, (words) => said.push(words));
  const everyWriteEnded = () => store.transaction(() => {});
  const shown = async () => {
    for (let turn = 0; turn < 3; turn += 1) await everyWriteEnded();
    return (await listTroublesToShow(app)).map(({ about, words, since }) => ({ about, words, since }));
  };
  return { app, store, clock, troubles, said, keeping, shown };
}

describe("a trouble that is told while boros works", () => {
  it("opens, stays through many passes with one write, and closes with another", async () => {
    const { store, clock, troubles, shown } = await startKeeping();
    troubles.tell(DISK, []);
    for (let pass = 0; pass < 5; pass += 1) {
      troubles.tell(DISK, ["The disk is short."]);
      clock.advance(60_000);
      expect(await shown()).toEqual([{ about: "the disk", words: "The disk is short.", since: START_MS }]);
    }
    expect(store.writes).toEqual(["the disk | The disk is short."]);

    for (let pass = 0; pass < 3; pass += 1) troubles.tell(DISK, []);
    expect(await shown()).toEqual([]);
    expect(store.writes).toEqual(["the disk | The disk is short.", "the disk"]);
  });

  it("keeps the instant it was first told at while other things go wrong with the same subject", async () => {
    const { store, clock, troubles, shown } = await startKeeping();
    troubles.tell(ISSUES, ["The issue 7 has no title."]);
    clock.advance(10);
    troubles.tell(ISSUES, ["The issue 7 has no title.", "The issue 9 has no title."]);
    clock.advance(10);
    troubles.tell(ISSUES, ["The issue 9 has no title.", "The issue 7 has no title."]);
    expect(await shown()).toEqual([
      { about: ISSUES.about, words: "The issue 7 has no title.", since: START_MS },
      { about: ISSUES.about, words: "The issue 9 has no title.", since: START_MS + 10 },
    ]);
    expect(store.writes).toHaveLength(2);

    troubles.tell(ISSUES, ["The issue 9 has no title."]);
    expect(await shown()).toEqual([
      { about: ISSUES.about, words: "The issue 9 has no title.", since: START_MS + 10 },
    ]);
  });

  it("is open from when it came back, once it was over", async () => {
    const { clock, troubles, shown } = await startKeeping();
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(DISK, []);
    clock.advance(10);
    troubles.tell(DISK, ["The disk is short."]);
    expect(await shown()).toEqual([{ about: "the disk", words: "The disk is short.", since: START_MS + 10 }]);
  });

  it("is written in the order it was told, though nothing waited between the tellings", async () => {
    const { store, troubles, shown } = await startKeeping();
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(ISSUES, ["No secret."]);
    troubles.tell(DISK, []);
    troubles.tell(ISSUES, ["No secret.", "No secret.", "Away."]);
    await shown();
    expect(store.writes).toEqual([
      "the disk | The disk is short.",
      `${ISSUES.about} | No secret.`,
      "the disk",
      `${ISSUES.about} | No secret. | Away.`,
    ]);
  });

  it("is kept as it is said: on one line, and cut with a mark when it is longer than a trouble has", async () => {
    const { troubles, shown } = await startKeeping();
    troubles.tell(DISK, ["git failed:\n\tno repository\n"]);
    troubles.tell(ISSUES, ["x".repeat(1_000)]);
    troubles.tell(NOTICE, ["y".repeat(1_001)]);
    const words = Object.fromEntries((await shown()).map((each) => [each.about, each.words]));
    expect(words).toEqual({
      [DISK.about]: "git failed: no repository",
      [ISSUES.about]: "x".repeat(1_000),
      [NOTICE.about]: `${"y".repeat(994)} [cut]`,
    });
  });

  it("holds whoever tells it for nothing, also inside a transaction of the store that is still open", async () => {
    const { store, troubles, shown } = await startKeeping();
    await store.transaction(async (tx) => {
      expect(troubles.tell(DISK, ["The disk is short."])).toBeUndefined();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(store.writes).toEqual([]);
      expect(await tx.openTroubles()).toEqual([]);
    });
    expect(await shown()).toHaveLength(1);
  });
});

describe("a trouble of something that ended", () => {
  it("shows a trouble of something that ended for a day, and again when it is told after that", async () => {
    const { store, clock, troubles, shown } = await startKeeping();
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(NOTICE, ["The notice was given up."]);
    const disk = { about: "the disk", words: "The disk is short.", since: START_MS };
    const notice = { about: NOTICE.about, words: "The notice was given up.", since: START_MS };
    clock.advance(MS_PER_DAY - 1);
    troubles.tell(NOTICE, ["The notice was given up."]);
    expect(await shown()).toEqual([disk, notice]);
    expect(store.writes).toHaveLength(2);

    clock.advance(1);
    expect(await shown()).toEqual([disk]);

    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(NOTICE, ["The notice was given up."]);
    expect(await shown()).toEqual([disk, { ...notice, since: START_MS + MS_PER_DAY }]);
    expect(store.writes.slice(2)).toEqual([NOTICE.about, `${NOTICE.about} | The notice was given up.`]);
  });

  it("is over sooner when it is told to work again", async () => {
    const { troubles, shown } = await startKeeping();
    troubles.tell(NOTICE, ["The notice was given up."]);
    troubles.tell(NOTICE, []);
    expect(await shown()).toEqual([]);
  });
});

describe("a momentary trouble", () => {
  const ofApi = (words: string, since: number) => ({ about: "the API", words, since });

  it("is shown for a day from when it happened, beside another of its subject that happens meanwhile", async () => {
    const { clock, troubles, shown } = await startKeeping();
    troubles.tell(API, ["There are no ids left."]);
    clock.advance(10);
    troubles.tell(API, ["The database is locked."]);
    const [first, second] = [
      ofApi("There are no ids left.", START_MS),
      ofApi("The database is locked.", START_MS + 10),
    ];
    clock.advance(MS_PER_DAY - 11);
    expect(await shown()).toEqual([first, second]);
    clock.advance(1);
    expect(await shown()).toEqual([second]);
    clock.advance(9);
    expect(await shown()).toEqual([second]);
    clock.advance(1);
    expect(await shown()).toEqual([]);
  });

  it("that happens again in the same words is shown once, for a day from the last time", async () => {
    const { store, clock, troubles, shown } = await startKeeping();
    troubles.tell(API, ["There are no ids left."]);
    troubles.tell(API, ["The database is locked."]);
    clock.advance(MS_PER_DAY - 1);
    troubles.tell(API, ["There are no ids left."]);
    const again = ofApi("There are no ids left.", START_MS + MS_PER_DAY - 1);
    expect(await shown()).toEqual([ofApi("The database is locked.", START_MS), again]);
    expect(store.writes).toEqual([
      "the API | There are no ids left.",
      "the API | There are no ids left. | The database is locked.",
      "the API | The database is locked. | There are no ids left.",
    ]);

    clock.advance(MS_PER_DAY - 1);
    expect(await shown()).toEqual([again]);
    clock.advance(1);
    expect(await shown()).toEqual([]);
  });

  it("is over sooner when its subject is told to work again", async () => {
    const { troubles, shown } = await startKeeping();
    troubles.tell(API, ["There are no ids left."]);
    troubles.tell(API, []);
    expect(await shown()).toEqual([]);
  });
});

describe("a write of the open troubles that fails", () => {
  it("is said once while it lasts, is no trouble itself, and is made again with all that is open at the next telling", async () => {
    const { store, clock, troubles, said, shown } = await startKeeping();
    store.whyWritesFail = "The database is locked.";
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(ISSUES, ["No secret."]);
    expect(await shown()).toEqual([]);
    const failed =
      "The store could not be told which troubles are open, so what it shows of them is behind. The database is locked.";
    expect(said).toEqual([failed]);
    expect(troubles.told).toHaveLength(1);

    store.whyWritesFail = undefined;
    clock.advance(10);
    troubles.tell(DISK, ["The disk is short."]);
    expect(await shown()).toEqual([
      { about: "the disk", words: "The disk is short.", since: START_MS },
      { about: ISSUES.about, words: "No secret.", since: START_MS },
    ]);
    troubles.tell(DISK, ["The disk is short."]);
    await shown();
    expect(store.writes).toHaveLength(2);

    store.whyWritesFail = "The database is locked.";
    troubles.tell(DISK, []);
    await shown();
    expect(said).toEqual([failed, failed]);
  });
});

describe("a boros that starts", () => {
  it("drops what the boros before it left, since its own passes tell again whatever still goes wrong", async () => {
    const { app, troubles, keeping, shown } = await startKeeping();
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(NOTICE, ["The notice was given up."]);
    await keeping.endAfterLastWrite();
    expect(await shown()).toHaveLength(2);

    await keepOpenTroubles(app, () => {});
    expect(await shown()).toEqual([]);
    troubles.tell(DISK, ["The disk is short."]);
    expect(await shown()).toEqual([{ about: "the disk", words: "The disk is short.", since: START_MS }]);
  });

  it("does not start when it cannot drop what the one before it left", async () => {
    const { app, store } = await startKeeping();
    store.whyWritesFail = "The database is locked.";
    await expect(keepOpenTroubles(app, () => {})).rejects.toThrow("The database is locked.");
  });
});

describe("a boros that closes", () => {
  it("waits for the last write of what was told, and writes nothing that is told after", async () => {
    const { app, store, troubles, keeping } = await startKeeping();
    troubles.tell(DISK, ["The disk is short."]);
    troubles.tell(ISSUES, ["No secret."]);
    const closed = keeping.endAfterLastWrite();
    troubles.tell(DISK, []);
    await closed;
    expect(store.writes).toEqual(["the disk | The disk is short.", `${ISSUES.about} | No secret.`]);
    await keeping.endAfterLastWrite();
    expect(await listTroublesToShow(app)).toHaveLength(2);
  });
});
