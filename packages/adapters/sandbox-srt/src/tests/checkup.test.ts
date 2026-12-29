import { type Installed, type Isolation, IsolationSchema, ProjectConfigSchema } from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { SandboxCheckup, type SandboxNeeds } from "../checkup.ts";
import type { SandboxLook } from "../sandbox-look.ts";

const PROJECT = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/shop.git" });
const CONTAINED = ProjectConfigSchema.parse({ ...PROJECT, container: { image: "node:24" } });

/** A policy whose routes name these runtimes: who implements, who plans and who rescues. */
const policyWith = (implement: string, plan?: string, rescue?: string, ...contenders: string[]) => ({
  ...TEST_POLICY,
  routes: {
    implement: { runtime: implement },
    ...(plan === undefined ? {} : { plan: { runtime: plan } }),
    ...(rescue === undefined ? {} : { rescue: { runtime: rescue } }),
    compete: contenders.map((runtime) => ({ runtime })),
  },
});

const OPEN = IsolationSchema.parse({ gates: "open" });
const HELD = IsolationSchema.parse({});

const HAS_ALL: SandboxNeeds = { errors: [], warnings: [] };

/** A system that answers what a test says of what the sandbox needs, and counts how often it was asked. */
function system(needs: SandboxNeeds) {
  const asked = { times: 0 };
  return {
    asked,
    needs: async () => {
      asked.times += 1;
      return needs;
    },
  };
}

const AS_IT_SHOULD_BE = { kind: "as-it-should-be" } as const;
const ALL_PROVEN: SandboxLook = {
  probe: {
    kind: "made",
    works: { node: AS_IT_SHOULD_BE, git: AS_IT_SHOULD_BE },
    fences: {
      "read-home": AS_IT_SHOULD_BE,
      "write-outside": AS_IT_SHOULD_BE,
      "write-repository": AS_IT_SHOULD_BE,
      connect: AS_IT_SHOULD_BE,
    },
  },
  notCleared: [],
};

function lookThatFindsAllProven() {
  const askedWith: Isolation[] = [];
  return {
    askedWith,
    look: async (isolation: Isolation) => {
      askedWith.push(isolation);
      return ALL_PROVEN;
    },
  };
}

const look = (installed: Installed, needs: SandboxNeeds = HAS_ALL) =>
  new SandboxCheckup(["claude"], system(needs).needs, lookThatFindsAllProven().look).examine(installed);

const NEVER = "Without it a run is refused and a gate fails: neither goes on unfenced.";
const WORKS = {
  name: "sandbox",
  status: "ok",
  seen: `The sandbox was tried and holds: node and git work in it, and it refuses reading the home, writing outside the workspace or to the repository, and opening a connection. ${NEVER}`,
};
const NOT_KNOWN = {
  name: "sandbox",
  status: "wrong",
  seen: "The sandbox is not proven: the policy could not be read, so what the sandbox has to let through and to refuse here is not known.",
  advice: "Correct the policy file, then look again.",
};
const NOT_ASKED = {
  name: "sandbox",
  status: "absent",
  seen: "Nothing here is held in the sandbox: no route names a runtime that it fences, and the gates run open or in a container.",
};

describe("a look at the sandbox", () => {
  it("names itself", () => {
    expect(new SandboxCheckup([]).about).toBe("sandbox");
  });

  it("is ok when the sandbox is proven and a route names a runtime that it fences", async () => {
    expect(await look({ projects: [PROJECT], policy: policyWith("claude"), isolation: OPEN })).toEqual([
      WORKS,
    ]);
  });

  it("counts a runtime that is fenced on any route, not only the first", async () => {
    const policy = policyWith("scripted", "scripted", "claude");
    expect(await look({ projects: [PROJECT], policy, isolation: OPEN })).toEqual([WORKS]);
  });

  it("counts a runtime that is fenced among the contenders, which the policy holds as a list", async () => {
    const policy = policyWith("scripted", undefined, undefined, "scripted", "claude");
    expect(await look({ projects: [PROJECT], policy, isolation: OPEN })).toEqual([WORKS]);
    const none = policyWith("scripted", undefined, undefined, "scripted", "scripted");
    expect(await look({ projects: [PROJECT], policy: none, isolation: OPEN })).toEqual([NOT_ASKED]);
  });

  it("counts a runtime that is fenced only where a route, or a contender, names it to use while it is held", async () => {
    const whileHeld = { runtime: "claude", model: "sonnet" };
    const plain = policyWith("scripted", "scripted", undefined, "scripted");
    const ofRoute = { ...plain.routes, plan: { runtime: "scripted", whileHeld } };
    const ofContender = { ...plain.routes, compete: [{ runtime: "scripted", whileHeld }] };
    const lacking = { errors: ["bubblewrap (bwrap) not installed"], warnings: [] };
    for (const routes of [ofRoute, ofContender]) {
      const installed = { projects: [PROJECT], policy: { ...plain, routes }, isolation: OPEN };
      expect(await look(installed)).toEqual([WORKS]);
      expect(await look(installed, lacking)).toMatchObject([{ name: "sandbox", status: "wrong" }]);
    }
    expect(await look({ projects: [PROJECT], policy: plain, isolation: OPEN }, lacking)).toEqual([NOT_ASKED]);
  });

  it("is ok for the gates alone, when the policy holds them and a project names no container", async () => {
    const installed = { projects: [CONTAINED, PROJECT], policy: policyWith("scripted"), isolation: HELD };
    expect(await look(installed)).toEqual([WORKS]);
    expect(await look({ ...installed, projects: [] })).toEqual([NOT_ASKED]);
  });

  it("proves the sandbox with the isolation of the installation, once", async () => {
    const isolation = IsolationSchema.parse({ readablePaths: ["/opt/tools"], localPorts: true });
    const { askedWith, look: lookOnce } = lookThatFindsAllProven();
    const part = new SandboxCheckup(["claude"], system(HAS_ALL).needs, lookOnce);
    expect(await part.examine({ projects: [PROJECT], policy: policyWith("claude"), isolation })).toEqual([
      WORKS,
    ]);
    expect(askedWith).toEqual([isolation]);
  });

  it("is absent when no route is fenced and the gates run open, and neither the system nor the sandbox is asked", async () => {
    const lacking = system({ errors: ["bubblewrap (bwrap) not installed"], warnings: [] });
    const { askedWith, look: neverAsked } = lookThatFindsAllProven();
    const part = new SandboxCheckup(["claude"], lacking.needs, neverAsked);
    const found = await part.examine({
      projects: [PROJECT],
      policy: policyWith("scripted"),
      isolation: OPEN,
    });
    expect(found).toEqual([NOT_ASKED]);
    expect(lacking.asked.times).toBe(0);
    expect(askedWith).toEqual([]);
  });

  it("is absent when every project runs its gates in a container", async () => {
    const installed = { projects: [CONTAINED], policy: policyWith("scripted"), isolation: HELD };
    expect(await look(installed)).toEqual([NOT_ASKED]);
  });

  it("is absent for a runtime that no sandbox fences, whatever its name", async () => {
    const found = await new SandboxCheckup([], system(HAS_ALL).needs).examine({
      projects: [PROJECT],
      policy: policyWith("claude"),
      isolation: OPEN,
    });
    expect(found).toEqual([NOT_ASKED]);
  });

  it("takes a policy that could not be read for one that asks for the sandbox", async () => {
    expect(await look({ projects: [PROJECT], isolation: OPEN })).toEqual([WORKS]);
  });

  it("is wrong, and tries nothing, when it is not known how the policy sets the sandbox up", async () => {
    for (const installed of [
      { projects: [PROJECT] },
      { projects: [PROJECT], policy: policyWith("scripted") },
    ]) {
      const { askedWith, look: neverAsked } = lookThatFindsAllProven();
      const part = new SandboxCheckup(["claude"], system(HAS_ALL).needs, neverAsked);
      expect(await part.examine(installed)).toEqual([NOT_KNOWN]);
      expect(askedWith).toEqual([]);
    }
  });

  it("is wrong when the system lacks what the sandbox needs, says what, and that nothing goes on unfenced", async () => {
    const needs = {
      errors: ["bubblewrap (bwrap) not installed", "socat not installed"],
      warnings: ["no seccomp"],
    };
    const { askedWith, look: neverAsked } = lookThatFindsAllProven();
    const part = new SandboxCheckup(["claude"], system(needs).needs, neverAsked);
    expect(
      await part.examine({ projects: [PROJECT], policy: policyWith("claude"), isolation: HELD }),
    ).toEqual([
      {
        name: "sandbox",
        status: "wrong",
        seen: `This system cannot run the sandbox. ${NEVER}`,
        said: "bubblewrap (bwrap) not installed; socat not installed",
        advice:
          "Install what is named as missing: on Linux that is bubblewrap, socat and ripgrep. On a machine that is isolated as a whole the gates may run open, with `gates: open` under `isolation` in the policy file. The runs of an agent need the sandbox all the same.",
      },
    ]);
    expect(askedWith).toEqual([]);
  });

  it("is ok with what the sandbox does less well on this system, and says it to the command line", async () => {
    const needs = { errors: [], warnings: ["seccomp not available", "bubblewrap is old"] };
    expect(await look({ projects: [PROJECT], isolation: HELD }, needs)).toEqual([
      { ...WORKS, said: "seccomp not available; bubblewrap is old" },
    ]);
  });

  it("asks the Sandbox Runtime itself when it is given no other way, which answers for this system", async () => {
    const part = new SandboxCheckup(["claude"], undefined, lookThatFindsAllProven().look);
    const [found] = await part.examine({ projects: [PROJECT], isolation: HELD });
    expect(found?.name).toBe("sandbox");
    expect(["ok", "wrong"]).toContain(found?.status);
  });
});
