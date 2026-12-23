import { describe, expect, it } from "vitest";
import {
  canWork,
  checkUp,
  type Examinable,
  type Finding,
  FindingSchema,
  type Installed,
  PublicFindingSchema,
  publicOf,
} from "./checkup.ts";
import { partThatFails, partThatFinds, TEST_POLICY, TEST_PROJECT } from "./testing/index.ts";

const INSTALLED: Installed = { projects: [TEST_PROJECT], policy: TEST_POLICY };

const GIT: Finding = { name: "git", status: "ok", seen: "git 2.50.0 is here." };
const REMOTE: Finding = {
  name: "remote",
  project: TEST_PROJECT.id,
  status: "absent",
  seen: "The project names no remote.",
};
const DATABASE: Finding = {
  name: "database",
  status: "wrong",
  seen: "The database is at version 9, and this boros knows version 3.",
  where: "/data/boros.db",
  said: "pragma user_version = 9",
  advice: "Use the boros that made it.",
};

describe("a look at an installation", () => {
  it("gathers what every part found, the parts in the order given and the findings of each in its own", async () => {
    // The first part ends only after the second one did: the order is the one given, not the one of ending.
    const look = () => {
      const second = Promise.withResolvers<void>();
      const slow: Examinable = {
        about: "slow",
        examine: async () => {
          await second.promise;
          return [GIT, REMOTE];
        },
      };
      const quick: Examinable = {
        about: "database",
        examine: async () => {
          second.resolve();
          return [DATABASE];
        },
      };
      return checkUp([slow, quick], INSTALLED);
    };

    const found = await look();

    expect(found).toEqual([GIT, REMOTE, DATABASE]);
    expect(await look()).toEqual(found);
    for (const finding of found) expect(FindingSchema.parse(finding)).toEqual(finding);
  });

  it("tells every part what there is to look at", async () => {
    const part = partThatFinds("git", [GIT]);
    await checkUp([part], INSTALLED);
    expect(part.asked).toEqual([INSTALLED]);
  });

  it("makes a wrong finding of a part that fails, with what it said, and still looks at the others", async () => {
    const before = partThatFinds("git", [GIT]);
    const after = partThatFinds("database", [DATABASE]);
    const broken = partThatFails("sandbox", new Error("spawn bwrap ENOENT"));
    const thrower: Examinable = {
      about: "container",
      examine: () => {
        throw "docker is odd";
      },
    };

    const found = await checkUp([before, broken, thrower, after], INSTALLED);

    expect(found).toEqual([
      GIT,
      {
        name: "sandbox",
        status: "wrong",
        seen: "This could not be looked at: the check itself failed.",
        said: "spawn bwrap ENOENT",
        advice:
          "Run the check again. If it fails the same way, what it said is where to look, and it is worth reporting.",
      },
      expect.objectContaining({ name: "container", status: "wrong", said: "docker is odd" }),
      DATABASE,
    ]);
    expect(after.asked).toHaveLength(1);
  });

  it("looks at the parts at the same time, so that a slow one holds no other back", async () => {
    const order: string[] = [];
    const quickEnded = Promise.withResolvers<void>();
    const slow: Examinable = {
      about: "slow",
      examine: async () => {
        order.push("slow starts");
        await quickEnded.promise;
        order.push("slow ends");
        return [];
      },
    };
    const quick: Examinable = {
      about: "quick",
      examine: async () => {
        order.push("quick starts");
        quickEnded.resolve();
        return [];
      },
    };
    await checkUp([slow, quick], INSTALLED);
    expect(order).toEqual(["slow starts", "quick starts", "slow ends"]);
  });

  it("cuts what is too long instead of failing, each text at its own size", async () => {
    const long: Finding = {
      name: "n".repeat(61),
      project: TEST_PROJECT.id,
      status: "wrong",
      seen: "s".repeat(401),
      where: "w".repeat(4_097),
      said: "d".repeat(2_001),
      advice: "a".repeat(601),
    };
    const [cut] = await checkUp([partThatFinds("long", [long])], INSTALLED);

    expect(cut).toEqual({
      name: "n".repeat(60),
      project: TEST_PROJECT.id,
      status: "wrong",
      seen: "s".repeat(400),
      where: "w".repeat(4_096),
      said: "d".repeat(2_000),
      advice: "a".repeat(600),
    });
    expect(FindingSchema.safeParse(cut).success).toBe(true);
    expect(FindingSchema.safeParse(long).success).toBe(false);
  });

  it("keeps a finding that fits as it is, with no key it did not have", async () => {
    const atTheLimit: Finding = { name: "n".repeat(60), status: "ok", seen: "s".repeat(400) };
    const [same] = await checkUp([partThatFinds("fits", [atTheLimit])], INSTALLED);
    expect(same).toStrictEqual(atTheLimit);
  });

  it("cuts what a failure said too", async () => {
    const [failed] = await checkUp([partThatFails("n".repeat(70), new Error("e".repeat(2_500)))], INSTALLED);
    expect(failed).toMatchObject({ name: "n".repeat(60), said: "e".repeat(2_000) });
  });

  it("takes at most a hundred findings of one part, the first ones", async () => {
    const many = Array.from({ length: 101 }, (_, index): Finding => ({ ...GIT, name: `thing ${index}` }));
    const found = await checkUp([partThatFinds("many", many), partThatFinds("git", [GIT])], INSTALLED);
    expect(found).toHaveLength(101);
    expect(found.at(99)?.name).toBe("thing 99");
    expect(found.at(100)).toEqual(GIT);
  });
});

describe("whether boros can work", () => {
  it("can when nothing is wrong, also when parts are absent or nothing was looked at", () => {
    expect(canWork([GIT, REMOTE])).toBe(true);
    expect(canWork([])).toBe(true);
  });

  it("cannot as soon as one thing is wrong", () => {
    expect(canWork([GIT, DATABASE, REMOTE])).toBe(false);
  });
});

describe("a finding that leaves the machine", () => {
  it("keeps its name, its project, how the thing is, what was seen and the advice", () => {
    expect(publicOf(DATABASE)).toStrictEqual({
      name: "database",
      status: "wrong",
      seen: "The database is at version 9, and this boros knows version 3.",
      advice: "Use the boros that made it.",
    });
    expect(publicOf(REMOTE)).toStrictEqual(REMOTE);
  });

  it("has no place for a path of the machine or for what a program said", () => {
    expect(PublicFindingSchema.safeParse(publicOf(DATABASE)).success).toBe(true);
    expect(PublicFindingSchema.safeParse(DATABASE).success).toBe(false);
    expect(PublicFindingSchema.safeParse({ ...GIT, where: "/home" }).success).toBe(false);
    expect(PublicFindingSchema.safeParse({ ...GIT, said: "anything" }).success).toBe(false);
  });
});

describe("the shape of a finding", () => {
  it("asks for advice with a wrong one, and takes none with another", () => {
    const { advice: _advice, ...silent } = DATABASE;
    expect(FindingSchema.safeParse(silent).success).toBe(false);
    expect(FindingSchema.safeParse({ ...GIT, advice: "Do something." }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...REMOTE, advice: "Do something." }).success).toBe(false);
    expect(PublicFindingSchema.safeParse({ ...GIT, advice: "Do something." }).success).toBe(false);
  });

  it("takes the three ways a thing can be, and no other", () => {
    for (const status of ["ok", "absent"]) {
      expect(FindingSchema.safeParse({ ...GIT, status }).success).toBe(true);
      expect(PublicFindingSchema.safeParse({ ...GIT, status }).success).toBe(true);
    }
    expect(FindingSchema.safeParse({ ...GIT, status: "warning" }).success).toBe(false);
  });

  it("has a place for a path of the machine and for what a program said, however the thing is", () => {
    for (const finding of [GIT, REMOTE, DATABASE]) {
      const whole = { ...finding, where: "/usr/bin/git", said: "git version 2.50.0" };
      expect(FindingSchema.parse(whole)).toEqual(whole);
    }
  });

  it("refuses a finding with no name or with nothing seen", () => {
    expect(FindingSchema.safeParse({ ...GIT, name: "" }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...GIT, seen: "" }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...DATABASE, advice: "" }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...GIT, project: "" }).success).toBe(false);
  });
});
