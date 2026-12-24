import {
  askForWork,
  ProjectConfigSchema,
  runUntilIdle,
  WorkRequestSchema,
  type WorkStore,
} from "@boros/application";
import {
  FakeInbox,
  handClock,
  MemoryStore,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { ActorIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Readings } from "./readings.ts";
import { closedAfterTroubles, TroublesSaidOnce } from "./troubles.ts";

const MAP_OF_SHOP = "the map of the project shop";
const MAP_OF_BLOG = "the map of the project blog";
const noGit = `${MAP_OF_SHOP} could not be made, and its planner goes without one: no git`;
const noDisk = `${MAP_OF_SHOP} could not be made, and its planner goes without one: no disk`;

/** The troubles as they are said, and the words that were said, in order. */
function listening(): { said: string[]; troubles: TroublesSaidOnce } {
  const said: string[] = [];
  return { said, troubles: new TroublesSaidOnce((words) => said.push(words)) };
}

/** Everything that is written on the error output from now on, as it is written. */
function errorOutput(): unknown[] {
  const written: unknown[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written.push(chunk);
    return true;
  });
  return written;
}

/** The troubles as they are said and kept in a store, whose next transaction waits while it is held. */
function keeping(store: WorkStore = new MemoryStore()) {
  const said: string[] = [];
  let opened = () => {};
  let shut = Promise.resolve();
  const hold = () => {
    shut = new Promise((resolve) => {
      opened = resolve;
    });
  };
  const gated: WorkStore = {
    transaction: (work) => {
      const waiting = shut;
      shut = Promise.resolve();
      return waiting.then(() => store.transaction(work));
    },
    close: () => store.close(),
  };
  const keeper = { store: gated, clock: handClock(), policy: TEST_POLICY };
  const troubles = new TroublesSaidOnce((words) => said.push(words), keeper);
  const kept = async () => (await store.transaction((tx) => tx.troubles())).map((t) => [t.about, t.words]);
  return { said, troubles, store: gated, hold, open: () => opened(), kept };
}

afterEach(() => vi.restoreAllMocks());

describe("the troubles of boros, as they are said", () => {
  it("say nothing while all is well", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, []);
    troubles.tell(MAP_OF_SHOP, []);
    expect(said).toEqual([]);
  });

  it("say once a trouble that lasts, however many times it is told", () => {
    const { said, troubles } = listening();
    for (let pass = 0; pass < 4; pass += 1) troubles.tell(MAP_OF_SHOP, [noGit]);
    expect(said).toEqual([noGit]);
  });

  it("say it again when it was over and came back", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_SHOP, []);
    expect(said).toEqual([noGit]);

    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_SHOP, [noGit]);
    expect(said).toEqual([noGit, noGit]);
  });

  it("say what is wrong now when it is another thing than before, and the first again if it comes back", () => {
    const { said, troubles } = listening();
    for (const wrong of [noGit, noGit, noDisk, noDisk, noGit]) troubles.tell(MAP_OF_SHOP, [wrong]);
    expect(said).toEqual([noGit, noDisk, noGit]);
  });

  it("say what is newly wrong with a thing while something else stays wrong with it, each once", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    troubles.tell(MAP_OF_SHOP, [noDisk, noGit]);
    expect(said).toEqual([noGit, noDisk]);
  });

  it("say once what is told twice in one telling", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, [noGit, noGit]);
    expect(said).toEqual([noGit]);
  });

  it("say the same words of another thing too, and what is over for one thing lasts for the other", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, ["no git"]);
    troubles.tell(MAP_OF_BLOG, ["no git"]);
    troubles.tell(MAP_OF_SHOP, ["no git"]);
    expect(said).toEqual(["no git", "no git"]);

    troubles.tell(MAP_OF_BLOG, []);
    troubles.tell(MAP_OF_SHOP, ["no git"]);
    troubles.tell(MAP_OF_BLOG, ["no git"]);
    expect(said).toEqual(["no git", "no git", "no git"]);
  });

  it("are said on the error output of boros, each as a line of its own, when told nowhere else to say them", () => {
    const written = errorOutput();
    const troubles = new TroublesSaidOnce();
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);

    expect(written).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: no git\n",
      "boros: the map of the project shop could not be made, and its planner goes without one: no disk\n",
    ]);
  });
});

describe("the troubles of boros, as they are kept", () => {
  it("keep each telling in the words it was said in, until its thing is told with nothing wrong", async () => {
    const { said, troubles, kept } = keeping();
    troubles.tell(MAP_OF_SHOP, ["no  git\n", "y".repeat(1_001), "no git"]);
    troubles.tell(MAP_OF_BLOG, [noDisk]);
    await troubles.recorded();
    const cut = `${"y".repeat(994)} [cut]`;
    expect(said).toEqual(["no git", cut, noDisk]);
    expect(await kept()).toEqual([
      [MAP_OF_BLOG, noDisk],
      [MAP_OF_SHOP, "no git"],
      [MAP_OF_SHOP, cut],
    ]);
    troubles.tell(MAP_OF_SHOP, []);
    await troubles.recorded();
    expect(await kept()).toEqual([[MAP_OF_BLOG, noDisk]]);
  });

  it("keep the same when the same thing is told twice", async () => {
    const { troubles, store } = keeping();
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    await troubles.recorded();
    const once = await store.transaction((tx) => tx.troubles());
    troubles.tell(MAP_OF_SHOP, [noGit, noDisk]);
    await troubles.recorded();
    expect(await store.transaction((tx) => tx.troubles())).toEqual(once);
  });

  it("are recorded one after another, in the order they were told", async () => {
    const { troubles, hold, open, kept } = keeping();
    hold();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_BLOG, [noDisk]);
    troubles.tell(MAP_OF_SHOP, []);
    open();
    await troubles.recorded();
    expect(await kept()).toEqual([[MAP_OF_BLOG, noDisk]]);
  });

  it("that could not be kept are said, once while that lasts and again when it comes back, and never thrown", async () => {
    let broken = true;
    const memory = new MemoryStore();
    const failing: WorkStore = {
      transaction: (work) =>
        broken ? Promise.reject(new Error("the disk\nis full")) : memory.transaction(work),
      close: () => memory.close(),
    };
    const { said, troubles } = keeping(failing);
    const lost = "The troubles could not be kept, and are only said here: the disk is full";
    expect(() => troubles.tell(MAP_OF_SHOP, [noGit])).not.toThrow();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.recorded();
    expect(said).toEqual([noGit, lost]);
    broken = false;
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.recorded();
    broken = true;
    troubles.tell(MAP_OF_SHOP, [noGit]);
    await troubles.recorded();
    expect(said).toEqual([noGit, lost, lost]);
  });

  it("are all kept before the store closes", async () => {
    const memory = new MemoryStore();
    const closed: unknown[] = [];
    const watched: WorkStore = {
      transaction: (work) => memory.transaction(work),
      close: async () => void closed.push(await memory.transaction((tx) => tx.troubles())),
    };
    const { troubles, store, hold, open } = keeping(watched);
    hold();
    troubles.tell(MAP_OF_SHOP, [noGit]);
    const closing = closedAfterTroubles(store, troubles).close();
    open();
    await closing;
    expect(closed).toEqual([[expect.objectContaining({ about: MAP_OF_SHOP, words: noGit })]]);
  });
});

describe("a trouble that quotes a program", () => {
  it("is said on one line, whatever the program wrote over several", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, ["git failed: fatal: no repository\n  at the top\r\n\tand below\n"]);
    expect(said).toEqual(["git failed: fatal: no repository at the top and below"]);
  });

  it("is cut when it is longer than a person reads at a glance, with a mark where it was cut", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, ["x".repeat(999)]);
    troubles.tell(MAP_OF_BLOG, ["y".repeat(1_000)]);
    troubles.tell(MAP_OF_BLOG, ["y".repeat(1_001)]);
    expect(said.map((words) => words.length)).toEqual([999, 1_000, 1_000]);
    expect(said[1]).toBe("y".repeat(1_000));
    expect(said[2]).toBe(`${"y".repeat(994)} [cut]`);
  });

  it("is said once while it lasts, though the program wrote it apart each time", () => {
    const { said, troubles } = listening();
    troubles.tell(MAP_OF_SHOP, ["no git\n"]);
    troubles.tell(MAP_OF_SHOP, ["no  git"]);
    expect(said).toEqual(["no git"]);
  });
});

describe("what boros writes on its error output, word for word", () => {
  const mapped = ProjectConfigSchema.parse({ ...TEST_PROJECT, codeMap: "builtin" });

  it("for a map that could not be made: once for the plannings that fail alike, again when the reason is another", async () => {
    const written = errorOutput();
    const app = testApplication({ project: mapped, troubles: new TroublesSaidOnce() });
    const reasons = ["git ls-files -z failed", "git ls-files -z failed", "the disk is gone"];
    app.world.onMap = () => {
      throw new Error(reasons[app.world.maps.length - 1]);
    };
    const ana = { project: mapped, actor: { kind: "person" as const, id: ActorIdSchema.parse("ana") } };
    for (const name of ["books", "maps", "posts"]) {
      await askForWork(app, ana, WorkRequestSchema.parse({ intent: "Sell them.", stream: name }));
      await runUntilIdle(app);
    }
    expect(app.world.maps).toHaveLength(3);

    expect(written).toEqual([
      "boros: the map of the project shop could not be made, and its planner goes without one: git ls-files -z failed\n",
      "boros: the map of the project shop could not be made, and its planner goes without one: the disk is gone\n",
    ]);
  });

  it("for a place where work is asked that could not be read", async () => {
    const written = errorOutput();
    const inbox = new FakeInbox();
    inbox.onWaiting = () => {
      throw new Error("The place is away.");
    };
    const readings = new Readings(testApplication({ inbox, troubles: new TroublesSaidOnce() }));
    await readings.read();
    await readings.read();

    expect(written).toEqual([
      "boros: In the project shop: What is asked of the project could not be read. The place is away.\n",
    ]);
  });

  it("for a project whose id is boros: the line starts with the name of boros once", async () => {
    const written = errorOutput();
    const inbox = new FakeInbox();
    inbox.onWaiting = () => {
      throw new Error("The place is away.");
    };
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "boros" });
    await new Readings(testApplication({ project, inbox, troubles: new TroublesSaidOnce() })).read();

    expect(written).toEqual([
      "boros: In the project boros: What is asked of the project could not be read. The place is away.\n",
    ]);
    for (const line of written) {
      expect(String(line).startsWith("boros: ")).toBe(true);
      expect(String(line).startsWith("boros: boros: ")).toBe(false);
    }
  });
});
