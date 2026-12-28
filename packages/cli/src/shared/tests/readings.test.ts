import { ProjectConfigSchema, type WorkStore } from "@boros/application";
import {
  directoryOf,
  FakeInbox,
  historyOf,
  RecordedTroubles,
  TEST_PROJECT,
  testApplication,
  waitingRequest,
} from "@boros/application/testing";
import { MAX_TIMER_DELAY_MS, MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atAPace, READING_EVERY_MS, Readings } from "../readings.ts";
import { TroublesSaidOnce } from "../troubles.ts";

const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const books = waitingRequest(1, "Sell books");
const maps = waitingRequest(2, "Sell maps");
const posts = waitingRequest(3, "Write posts");

/** An application that works on the shop and on the blog, the inbox they are asked in, and what was said. */
function staged() {
  const inbox = new FakeInbox();
  const said: string[] = [];
  const troubles = new TroublesSaidOnce((line) => said.push(line));
  const app = { ...testApplication({ inbox, troubles }), projects: directoryOf(TEST_PROJECT, BLOG) };
  return { inbox, app, said, readings: new Readings(app) };
}

const AWAY = "What is asked of the project could not be read. The place is away.";

describe("a reading of what is asked of the projects", () => {
  it("takes in what waits for every project, and answers how many streams it opened", async () => {
    const { inbox, app, readings, said } = staged();
    inbox.ask(TEST_PROJECT, books, maps);
    inbox.ask(BLOG, posts);

    expect(await readings.read()).toBe(3);
    expect((await historyOf(app, posts.stream))[0]?.meta.project).toBe("blog");
    expect(await readings.read()).toBe(0);
    expect(said).toEqual([]);
  });

  it("says what went wrong, with the project it went wrong for, and goes on with the other projects", async () => {
    const { inbox, readings, said } = staged();
    inbox.ask(BLOG, posts);
    inbox.onWaiting = (project) => {
      if (project.id === "shop") throw new Error("The place is away.");
    };

    expect(await readings.read()).toBe(1);
    expect(said).toEqual([`In the project shop: ${AWAY}`]);
  });

  it("says once what stays wrong, and says it again when it went away and came back", async () => {
    const { inbox, readings, said } = staged();
    let away = true;
    inbox.onWaiting = (project) => {
      if (away && project.id === "shop") throw new Error("The place is away.");
    };
    await readings.read();
    await readings.read();
    expect(said).toEqual([`In the project shop: ${AWAY}`]);

    away = false;
    await readings.read();
    away = true;
    await readings.read();
    expect(said).toEqual([`In the project shop: ${AWAY}`, `In the project shop: ${AWAY}`]);
  });

  it("says what is newly wrong while something else stays wrong", async () => {
    const { inbox, readings, said } = staged();
    let also = false;
    inbox.onWaiting = (project) => {
      if (project.id === "shop" || also) throw new Error("The place is away.");
    };
    await readings.read();
    also = true;
    await readings.read();
    await readings.read();

    expect(said).toEqual([`In the project shop: ${AWAY}`, `In the project blog: ${AWAY}`]);
  });
});

describe("readings at a pace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are a minute apart when boros serves", () => {
    expect(READING_EVERY_MS).toBe(60_000);
  });

  it("start at once, and come again each time the pace has passed, and not before", async () => {
    const { inbox, readings } = staged();
    const pace = readings.every(1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(inbox.readings).toBe(2);

    await vi.advanceTimersByTimeAsync(999);
    expect(inbox.readings).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(inbox.readings).toBe(4);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inbox.readings).toBe(8);
    void pace.stop();
  });

  it("with a pace longer than a timer of Node can hold, come again once the cap has passed, not at once", async () => {
    const { inbox, readings } = staged();
    const pace = readings.every(30 * MS_PER_DAY, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(inbox.readings).toBe(2);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(inbox.readings).toBe(2);
    await vi.advanceTimersByTimeAsync(MAX_TIMER_DELAY_MS - 1_001);
    expect(inbox.readings).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(inbox.readings).toBe(4);
    void pace.stop();
  });

  it("tell that streams were opened when a reading opened some, and only then", async () => {
    const { inbox, readings } = staged();
    let told = 0;
    const pace = readings.every(1_000, () => {
      told += 1;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(told).toBe(0);

    inbox.ask(TEST_PROJECT, books, maps);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(told).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(told).toBe(1);
    void pace.stop();
  });

  it("end when they are stopped: nothing is read after that", async () => {
    const { inbox, readings } = staged();
    const pace = readings.every(1_000, () => {});
    await vi.advanceTimersByTimeAsync(1_000);
    void pace.stop();
    const read = inbox.readings;
    inbox.ask(TEST_PROJECT, books);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(inbox.readings).toBe(read);
  });

  it("end when they are stopped during a reading: it tells nothing, says nothing, and no other follows", async () => {
    const { inbox, readings, said } = staged();
    inbox.ask(TEST_PROJECT, books);
    let release: () => void = () => {};
    inbox.onAcknowledge = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    let told = 0;
    const pace = readings.every(1_000, () => {
      told += 1;
    });
    await vi.advanceTimersByTimeAsync(0);
    void pace.stop();
    release();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(told).toBe(0);
    expect(said).toEqual([]);
    expect(inbox.readings).toBe(2);
  });

  it.each([
    ["an error", new Error("The database is locked."), "The database is locked."],
    ["something that is no error", "locked", "locked"],
  ])(
    "go on after a reading that failed outright with %s, which is said like anything that went wrong",
    async (_what, thrown, heard) => {
      const { inbox, app, said } = staged();
      inbox.ask(TEST_PROJECT, books);
      let broken = true;
      const store: WorkStore = {
        close: () => {},
        transaction: (work) => {
          if (broken) throw thrown;
          return app.store.transaction(work);
        },
      };
      let told = 0;
      const pace = new Readings({ ...app, store }).every(1_000, () => {
        told += 1;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(said).toEqual([heard]);
      expect(told).toBe(0);

      broken = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(told).toBe(1);
      void pace.stop();
    },
  );

  it("tell at each reading what is wrong with what is asked of each project, and then with the readings", async () => {
    const inbox = new FakeInbox();
    inbox.onWaiting = (project) => {
      if (project.id === "shop") throw new Error("The place is away.");
    };
    const troubles = new RecordedTroubles();
    const app = { ...testApplication({ inbox, troubles }), projects: directoryOf(TEST_PROJECT, BLOG) };
    const pace = new Readings(app).every(1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    void pace.stop();

    expect(troubles.told).toEqual([
      { about: "what is asked of the project shop", wrong: [`In the project shop: ${AWAY}`] },
      { about: "what is asked of the project blog", wrong: [] },
      { about: "the readings of what is asked", wrong: [] },
    ]);
  });

  it("say once that the readings fail outright for as long as they do, and again when they went well in between", async () => {
    const { inbox, app, said } = staged();
    inbox.ask(TEST_PROJECT, books);
    let broken = true;
    const store: WorkStore = {
      close: () => {},
      transaction: (work) => (broken ? Promise.reject(new Error("locked")) : app.store.transaction(work)),
    };
    const pace = new Readings({ ...app, store }).every(1_000, () => {});
    await vi.advanceTimersByTimeAsync(2_000);
    expect(said).toEqual(["locked"]);

    broken = false;
    await vi.advanceTimersByTimeAsync(1_000);
    broken = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(said).toEqual(["locked", "locked"]);
    void pace.stop();
  });

  it("say nothing of a reading that failed after they were stopped", async () => {
    const { inbox, app, said } = staged();
    inbox.ask(TEST_PROJECT, books);
    let fail: (failure: unknown) => void = () => {};
    const store: WorkStore = {
      close: () => {},
      transaction: () =>
        new Promise<never>((_resolve, reject) => {
          fail = reject;
        }),
    };
    const pace = new Readings({ ...app, store }).every(1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    void pace.stop();
    fail("The database was closed.");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(said).toEqual([]);
  });
});

describe("a pace that is stopped during a round", () => {
  it("is over only once that round has ended, and no other round starts", async () => {
    const held = Promise.withResolvers<void>();
    let rounds = 0;
    let ended = false;
    const once = async (): Promise<number> => {
      rounds += 1;
      await held.promise;
      ended = true;
      return 1;
    };
    let told = 0;
    const pace = atAPace(new RecordedTroubles(), "the rounds", once, {
      everyMs: 1_000,
      onOpened: () => {
        told += 1;
      },
    });

    const stopped = pace.stop().then(() => ({ ended, rounds }));
    held.resolve();

    expect(await stopped).toEqual({ ended: true, rounds: 1 });
    expect(told).toBe(0);
    expect(rounds).toBe(1);
  });
});
