import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Application,
  askForWork,
  Closing,
  giveUpLongWaitsOnClosing,
  type Passes,
  type Shift,
  WorkRequestSchema,
  type WorkStore,
  workUntilTold,
} from "@boros/application";
import {
  type FakeEnding,
  MemoryStore,
  oneStep,
  RecordedTroubles,
  TEST_PROJECT,
  testApplication,
  until,
} from "@boros/application/testing";
import { ActorIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordFirstPassThatEndedWell } from "../first-pass.ts";

const disk = vi.hoisted((): { refuses: "nothing" | "the write" | "the rename" } => ({ refuses: "nothing" }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const refuse = (call: typeof disk.refuses) => {
    if (disk.refuses === call) throw new Error(`The disk refused ${call}.`);
  };
  return {
    ...fs,
    writeSync: (file: number, text: string) => {
      refuse("the write");
      return fs.writeSync(file, text);
    },
    renameSync: (from: string, to: string) => {
      refuse("the rename");
      fs.renameSync(from, to);
    },
  };
});

const HOLDER = { pid: 4242, startedAt: "Tue Dec 29 05:42:53 2026" };
const FILE_OF_HOLDER = '{"pid":4242,"startedAt":"Tue Dec 29 05:42:53 2026"}';
const FILE_OF_DEAD_PROCESS = '{"pid":987654,"startedAt":"Mon Dec 28 23:59:59 2026"}';
const SUBJECT = "the file of the first pass of the work";
const nothing = () => {};
const UNWATCHED: Passes = { began: nothing, ended: nothing, idle: nothing };

let dataDir: string;
let file: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-first-pass-"));
  file = join(dataDir, "first-pass.json");
});
afterEach(() => {
  disk.refuses = "nothing";
  rmSync(dataDir, { recursive: true, force: true });
});

function workRecordingFirstPass(
  app: Application,
  shift: Pick<Shift, "wait"> & Partial<Shift>,
  watched = UNWATCHED,
): Promise<void> {
  const passes = recordFirstPassThatEndedWell(watched, app.troubles, dataDir, HOLDER);
  return workUntilTold(app, { before: nothing, passes, afterFailure: "goesOn", ...shift });
}

function appWhoseStoreBreaks() {
  const memory = new MemoryStore();
  const state = { broken: false };
  const store: WorkStore = {
    close: nothing,
    transaction: (work) =>
      state.broken ? Promise.reject(new Error("The store is gone.")) : memory.transaction(work),
  };
  const breakStore = () => {
    state.broken = true;
  };
  return { app: testApplication({ store, troubles: new RecordedTroubles() }), state, breakStore };
}

describe("the first pass of the work that ended well", () => {
  it("is one file of the data folder, whose name and text never change, since an older boros may read them", async () => {
    await workRecordingFirstPass(testApplication({}), { wait: () => false });

    expect(readdirSync(dataDir)).toEqual(["first-pass.json"]);
    expect(readFileSync(file, "utf8")).toBe('{"pid":4242,"startedAt":"Tue Dec 29 05:42:53 2026"}');
  });

  it("is written when the second pass ends well after a first one that failed", async () => {
    const { app, state, breakStore } = appWhoseStoreBreaks();
    const foundAtEachWait: string[][] = [];

    await workRecordingFirstPass(app, {
      before: breakStore,
      wait: () => {
        foundAtEachWait.push(readdirSync(dataDir));
        state.broken = false;
        return foundAtEachWait.length < 2;
      },
    });

    expect(foundAtEachWait).toEqual([[], ["first-pass.json"]]);
  });

  it("is never written while every pass fails", async () => {
    const { app, breakStore } = appWhoseStoreBreaks();
    let waits = 0;

    await workRecordingFirstPass(app, {
      before: breakStore,
      wait: () => {
        waits += 1;
        return waits < 3;
      },
    });

    expect(waits).toBe(3);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("is not written by a boros that is told to close when every pass of its work had failed", async () => {
    const { app, state, breakStore } = appWhoseStoreBreaks();
    const closing = new Closing();
    const heard: string[] = [];
    const watched: Passes = { ...UNWATCHED, ended: (end) => heard.push(end) };

    await workRecordingFirstPass(
      giveUpLongWaitsOnClosing(app, closing),
      {
        before: breakStore,
        wait: () => {
          state.broken = false;
          closing.beginClosing();
          return false;
        },
      },
      watched,
    );

    expect(heard).toEqual(["failed", "closing"]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("is written while a run goes on, before the work was ever idle", async () => {
    const app = testApplication({});
    const running = Promise.withResolvers<FakeEnding>();
    app.world.onRun = () => running.promise;
    const asker = {
      project: TEST_PROJECT,
      actor: { kind: "person", id: ActorIdSchema.parse("ana") },
    } as const;
    await askForWork(app, asker, WorkRequestSchema.parse({ intent: "Sell books.", steps: oneStep }));
    let timesIdle = 0;
    const countIdle = () => {
      timesIdle += 1;
    };

    const working = workRecordingFirstPass(app, { wait: () => false }, { ...UNWATCHED, idle: countIdle });
    await until(() => readdirSync(dataDir).includes("first-pass.json"));

    expect(timesIdle).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(FILE_OF_HOLDER);
    running.resolve({ kind: "succeeded", summary: "done" });
    await working;
    expect(timesIdle).toBe(1);
  });

  it("is written once, and whoever watches the passes is told of all of them as before", async () => {
    const heard: string[] = [];
    const watched: Passes = {
      began: () => heard.push("began"),
      ended: (end) => heard.push(`ended ${end}`),
      idle: () => heard.push("idle"),
    };
    let waits = 0;

    await workRecordingFirstPass(
      testApplication({}),
      {
        wait: () => {
          waits += 1;
          rmSync(file, { force: waits > 1 });
          return waits < 3;
        },
      },
      watched,
    );

    expect(readdirSync(dataDir)).toEqual([]);
    const pass = ["began", "ended well", "idle"];
    expect(heard).toEqual([...pass, ...pass, ...pass]);
  });

  it("takes the place of the file of a dead process, which names that one until then", async () => {
    writeFileSync(file, `${FILE_OF_DEAD_PROCESS}\n\n`);
    const { app, state, breakStore } = appWhoseStoreBreaks();
    const foundAtEachWait: string[] = [];

    await workRecordingFirstPass(app, {
      before: breakStore,
      wait: () => {
        foundAtEachWait.push(readFileSync(file, "utf8"));
        state.broken = false;
        return foundAtEachWait.length < 2;
      },
    });

    expect(foundAtEachWait).toEqual([`${FILE_OF_DEAD_PROCESS}\n\n`, FILE_OF_HOLDER]);
  });
});

describe("a file of the first pass that cannot be written", () => {
  it.each(["the write", "the rename"] as const)(
    "when the disk refuses %s is a trouble until a later pass writes it, stops no work, and leaves the old file whole",
    async (call) => {
      writeFileSync(file, FILE_OF_DEAD_PROCESS);
      const troubles = new RecordedTroubles();
      disk.refuses = call;
      const foundAtEachWait: string[] = [];

      await workRecordingFirstPass(testApplication({ troubles }), {
        wait: () => {
          foundAtEachWait.push(readFileSync(file, "utf8"));
          if (foundAtEachWait.length === 2) disk.refuses = "nothing";
          return foundAtEachWait.length < 4;
        },
      });

      expect(foundAtEachWait).toEqual([
        FILE_OF_DEAD_PROCESS,
        FILE_OF_DEAD_PROCESS,
        FILE_OF_HOLDER,
        FILE_OF_HOLDER,
      ]);
      const refused = {
        about: SUBJECT,
        wrong: [
          `That a pass of the work ended well could not be written, and is tried again when the next one does: The disk refused ${call}.`,
        ],
      };
      expect(troubles.told.filter(({ about }) => about === SUBJECT)).toEqual([
        refused,
        refused,
        { about: SUBJECT, wrong: [] },
      ]);
      expect(troubles.kindOfEachSubject.get(SUBJECT)).toBe("lasting");
      expect(troubles.told.filter(({ about }) => about === "the work")).toEqual(
        Array.from({ length: 4 }, () => ({ about: "the work", wrong: [] })),
      );
      expect(readdirSync(dataDir)).toEqual(["first-pass.json"]);
    },
  );
});
