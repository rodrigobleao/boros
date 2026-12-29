import {
  askForWork,
  ProjectConfigSchema,
  runUntilIdle,
  type SubjectOfTrouble,
  subjectOfMomentaryTroubles,
  subjectThatEnded,
  subjectThatMayWorkAgain,
  WorkRequestSchema,
} from "@boros/application";
import { FakeInbox, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { ActorIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Readings } from "../readings.ts";
import { TroublesSaidOnce } from "../troubles.ts";

const MAP_OF_SHOP = subjectThatMayWorkAgain("the map of the project shop");
const MAP_OF_BLOG = subjectThatMayWorkAgain("the map of the project blog");
const noGit = `${MAP_OF_SHOP.about} could not be made, and its planner goes without one: no git`;
const noDisk = `${MAP_OF_SHOP.about} could not be made, and its planner goes without one: no disk`;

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

  it("say a momentary trouble each time it is told, since each is over once it is said", () => {
    const { said, troubles } = listening();
    const api = subjectOfMomentaryTroubles("the API");
    for (let request = 0; request < 2; request += 1) troubles.tell(api, ["There are no ids left."]);
    for (let pass = 0; pass < 2; pass += 1) troubles.tell(MAP_OF_SHOP, [noGit]);
    expect(said).toEqual(["There are no ids left.", "There are no ids left.", noGit]);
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

  it("hand each telling on to whoever hears them, also one that is not said again, until it hears no more", () => {
    const { said, troubles } = listening();
    const heard: [SubjectOfTrouble, readonly string[]][] = [];
    const stopHearing = troubles.hearEachTelling((subject, wrong) => heard.push([subject, wrong]));
    const notice = subjectThatEnded("the effect effect-1");
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(MAP_OF_SHOP, [noGit]);
    troubles.tell(notice, ["The notice was given up."]);
    troubles.tell(MAP_OF_SHOP, []);
    stopHearing();
    troubles.tell(MAP_OF_SHOP, [noGit]);

    expect(heard).toEqual([
      [MAP_OF_SHOP, [noGit]],
      [MAP_OF_SHOP, [noGit]],
      [notice, ["The notice was given up."]],
      [MAP_OF_SHOP, []],
    ]);
    expect(said).toEqual([noGit, "The notice was given up.", noGit]);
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
