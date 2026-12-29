import type { Finding, Installed } from "@boros/application";
import { partThatFinds, TEST_PROJECT } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { ClaudeCheckup } from "@boros/runtime-claude";
import { describe, expect, it } from "vitest";
import { RUNTIMES, type Runtimes } from "../../installation/runtimes.ts";
import { RuntimesCheckup, sandboxedAmong } from "../doctor-runtimes.ts";

const SIGNED_IN: Finding = { name: "runtime vendor", status: "ok", seen: "The vendor is signed in." };

/** Two runtimes of a test: one with something outside boros to look at, and one with nothing. */
function runtimesOfATest() {
  const part = partThatFinds("runtime vendor", [SIGNED_IN]);
  const never = async () => {
    throw new Error("A look starts no runtime.");
  };
  const runtimes: Runtimes = {
    vendor: { runtime: never, checkup: async () => part, sandboxed: true },
    plain: { runtime: never },
  };
  return { runtimes, part };
}

/** A policy as its file would say it, read by its schema: whoever implements is plain unless a test says otherwise. */
const policyWith = (routes: object) =>
  PolicySchema.parse({ routes: { implement: { runtime: "plain" }, ...routes } });

const PLAIN: Finding = {
  name: "runtime plain",
  status: "ok",
  seen: "The runtime plain is part of boros, and needs no program and no sign-in outside it.",
};

describe("a look at the runtimes of the routes", () => {
  it("names itself, and has nothing to look at when the policy could not be read", async () => {
    const { runtimes, part } = runtimesOfATest();
    const looked = new RuntimesCheckup(runtimes);
    expect(looked.about).toBe("runtime");
    expect(await looked.examine({ projects: [TEST_PROJECT] })).toEqual([]);
    expect(part.asked).toEqual([]);
  });

  it("is ok with a runtime that needs nothing outside boros", async () => {
    const { runtimes } = runtimesOfATest();
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy: policyWith({}) })).toEqual([
      PLAIN,
    ]);
  });

  it("passes over a route that a policy made by hand holds with nothing in it", async () => {
    const { runtimes } = runtimesOfATest();
    const read = policyWith({});
    // A schema leaves out a route that is not named. A policy built in code may hold the key all the same.
    const policy = { ...read, routes: { ...read.routes, review: undefined } };
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy })).toEqual([PLAIN]);
  });

  it("lets the adapter of a runtime look at what it needs, once, whatever the number of routes that name it", async () => {
    const { runtimes, part } = runtimesOfATest();
    const policy = policyWith({ plan: { runtime: "vendor" }, review: { runtime: "vendor" } });
    const installed: Installed = { projects: [TEST_PROJECT], policy };

    expect(await new RuntimesCheckup(runtimes).examine(installed)).toEqual([PLAIN, SIGNED_IN]);
    expect(part.asked).toEqual([installed]);
  });

  it("looks at the runtime that implements first, then at the others in the order the policy holds its routes", async () => {
    const { runtimes } = runtimesOfATest();
    const policy = policyWith({
      compete: [{ runtime: "seventh" }, { runtime: "eighth" }],
      diagnose: { runtime: "sixth" },
      propose: { runtime: "fifth" },
      rescue: { runtime: "fourth" },
      review: { runtime: "third" },
      plan: { runtime: "second" },
    });
    const found = await new RuntimesCheckup(runtimes).examine({ projects: [], policy });
    expect(found.map((finding) => finding.name)).toEqual([
      "runtime plain",
      "runtime second",
      "runtime third",
      "runtime fourth",
      "runtime fifth",
      "runtime sixth",
      "runtime seventh",
      "runtime eighth",
    ]);
  });

  it("walks every route that the policy can name, so that one it gains is looked at too", async () => {
    const { runtimes } = runtimesOfATest();
    const every = Object.keys(PolicySchema.unwrap().shape.routes.unwrap().shape);
    const single = every.filter((route) => route !== "compete");
    const routes = Object.fromEntries(single.map((route) => [route, { runtime: `of-${route}` }]));
    const policy = PolicySchema.parse({ routes: { ...routes, compete: [{ runtime: "of-compete" }] } });

    const found = await new RuntimesCheckup(runtimes).examine({ projects: [], policy });

    expect(found.map((finding) => finding.name).sort()).toEqual(
      every.map((route) => `runtime of-${route}`).sort(),
    );
  });

  it("lets the adapter look once at a runtime that the diagnoser and two contenders share", async () => {
    const { runtimes, part } = runtimesOfATest();
    const policy = policyWith({
      diagnose: { runtime: "vendor" },
      compete: [{ runtime: "vendor" }, { runtime: "plain" }, { runtime: "vendor" }],
    });
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy })).toEqual([PLAIN, SIGNED_IN]);
    expect(part.asked).toHaveLength(1);
  });

  it("names a contender by its place in the list, counted from one, and says where that is written", async () => {
    const { runtimes } = runtimesOfATest();
    const policy = policyWith({
      compete: [{ runtime: "plain" }, { runtime: "nobody" }, { runtime: "nobody" }],
    });
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy })).toEqual([
      PLAIN,
      {
        name: "runtime nobody",
        status: "wrong",
        seen: "The policy names the runtime nobody for compete 2, compete 3, and there is none by that name. The ones that exist are: vendor, plain.",
        advice: "Name one that exists in the runtime of entry 2 of `routes.compete` of the policy file.",
      },
    ]);
  });

  it("is wrong with a runtime that does not exist, names the routes and says where to correct the first", async () => {
    const { runtimes } = runtimesOfATest();
    const policy = policyWith({ review: { runtime: "nobody" }, rescue: { runtime: "nobody" } });
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy })).toEqual([
      PLAIN,
      {
        name: "runtime nobody",
        status: "wrong",
        seen: "The policy names the runtime nobody for review, rescue, and there is none by that name. The ones that exist are: vendor, plain.",
        advice: "Name one that exists in `routes.review.runtime` of the policy file.",
      },
    ]);
  });

  it("is wrong with a runtime that does not exist and that only an interview or its stand-in names", async () => {
    const { runtimes } = runtimesOfATest();
    const examineInterview = (interview: object) =>
      new RuntimesCheckup(runtimes).examine({ projects: [], policy: policyWith({ interview }) });
    expect(await examineInterview({ runtime: "nobody" })).toEqual([
      PLAIN,
      {
        name: "runtime nobody",
        status: "wrong",
        seen: "The policy names the runtime nobody for interview, and there is none by that name. The ones that exist are: vendor, plain.",
        advice: "Name one that exists in `routes.interview.runtime` of the policy file.",
      },
    ]);
    expect(await examineInterview({ runtime: "plain", whileHeld: { runtime: "nobody" } })).toEqual([
      PLAIN,
      {
        name: "runtime nobody",
        status: "wrong",
        seen: "The policy names the runtime nobody for interview while it is held, and there is none by that name. The ones that exist are: vendor, plain.",
        advice: "Name one that exists in `whileHeld.runtime` under `routes.interview` of the policy file.",
      },
    ]);
  });

  it("looks at a runtime that a route names only to use while it is held, and says where that is written", async () => {
    const { runtimes, part } = runtimesOfATest();
    const policy = policyWith({
      review: { runtime: "plain", whileHeld: { runtime: "vendor" } },
      compete: [{ runtime: "plain" }, { runtime: "plain", whileHeld: { runtime: "nobody" } }],
    });
    const installed: Installed = { projects: [], policy };
    expect(await new RuntimesCheckup(runtimes).examine(installed)).toEqual([
      PLAIN,
      SIGNED_IN,
      {
        name: "runtime nobody",
        status: "wrong",
        seen: "The policy names the runtime nobody for compete 2 while it is held, and there is none by that name. The ones that exist are: vendor, plain.",
        advice:
          "Name one that exists in `whileHeld.runtime` under entry 2 of `routes.compete` of the policy file.",
      },
    ]);
    expect(part.asked).toEqual([installed]);
    const named = policyWith({ implement: { runtime: "plain", whileHeld: { runtime: "nobody" } } });
    expect(await new RuntimesCheckup(runtimes).examine({ projects: [], policy: named })).toMatchObject([
      PLAIN,
      {
        seen: expect.stringContaining("for implement while it is held,"),
        advice: "Name one that exists in `whileHeld.runtime` under `routes.implement` of the policy file.",
      },
    ]);
  });
});

describe("the runtimes of boros, as a look knows them", () => {
  it("looks at Claude with what its adapter offers, and has nothing to look at of a script", async () => {
    expect(await RUNTIMES["claude"]?.checkup?.()).toBeInstanceOf(ClaudeCheckup);
    expect(RUNTIMES["scripted"]?.checkup).toBeUndefined();
  });

  it("knows that the runs of Claude are held in the sandbox, and those of a script are not", () => {
    expect(sandboxedAmong()).toEqual(["claude"]);
    expect(sandboxedAmong(runtimesOfATest().runtimes)).toEqual(["vendor"]);
  });

  it("finds the runtime that follows a script, of the real ones, with no program started", async () => {
    const policy = PolicySchema.parse({ routes: { implement: { runtime: "scripted" } } });
    expect(await new RuntimesCheckup().examine({ projects: [], policy })).toEqual([
      {
        name: "runtime scripted",
        status: "ok",
        seen: "The runtime scripted is part of boros, and needs no program and no sign-in outside it.",
      },
    ]);
  });
});
