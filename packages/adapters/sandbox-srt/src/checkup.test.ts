import { type Installed, IsolationSchema, ProjectConfigSchema } from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { SandboxCheckup, type SandboxNeeds } from "./checkup.ts";

const PROJECT = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/shop.git" });
const CONTAINED = ProjectConfigSchema.parse({ ...PROJECT, container: { image: "node:24" } });

const policyRoutingToRuntimes = (
  implement: string,
  plan?: string,
  rescue?: string,
  ...contenders: string[]
) => ({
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

function systemAnsweringSandboxNeeds(needs: SandboxNeeds) {
  const asked = { times: 0 };
  return {
    asked,
    needs: async () => {
      asked.times += 1;
      return needs;
    },
  };
}

const look = (installed: Installed, needs: SandboxNeeds = HAS_ALL) =>
  new SandboxCheckup(["claude"], systemAnsweringSandboxNeeds(needs).needs).examine(installed);

const NEVER = "Without it a run is refused and a gate fails: neither goes on unfenced.";
const WORKS = { name: "sandbox", status: "ok", seen: `This system has what the sandbox needs. ${NEVER}` };
const NOT_ASKED = {
  name: "sandbox",
  status: "absent",
  seen: "Nothing here is held in the sandbox: no route names a runtime that it fences, and the gates run open or in a container.",
};

describe("a look at the sandbox", () => {
  it("names itself", () => {
    expect(new SandboxCheckup([]).about).toBe("sandbox");
  });

  it("is ok when the system has what the sandbox needs and a route names a runtime that it fences", async () => {
    expect(
      await look({ projects: [PROJECT], policy: policyRoutingToRuntimes("claude"), isolation: OPEN }),
    ).toEqual([WORKS]);
  });

  it("counts a runtime that is fenced on any route, not only the first", async () => {
    const policy = policyRoutingToRuntimes("scripted", "scripted", "claude");
    expect(await look({ projects: [PROJECT], policy, isolation: OPEN })).toEqual([WORKS]);
  });

  it("counts a runtime that is fenced among the contenders, which the policy holds as a list", async () => {
    const policy = policyRoutingToRuntimes("scripted", undefined, undefined, "scripted", "claude");
    expect(await look({ projects: [PROJECT], policy, isolation: OPEN })).toEqual([WORKS]);
    const none = policyRoutingToRuntimes("scripted", undefined, undefined, "scripted", "scripted");
    expect(await look({ projects: [PROJECT], policy: none, isolation: OPEN })).toEqual([NOT_ASKED]);
  });

  it("counts a runtime that is fenced only where a route, or a contender, names it to use while it is held", async () => {
    const whileHeld = { runtime: "claude", model: "sonnet" };
    const plain = policyRoutingToRuntimes("scripted", "scripted", undefined, "scripted");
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
    const installed = {
      projects: [CONTAINED, PROJECT],
      policy: policyRoutingToRuntimes("scripted"),
      isolation: HELD,
    };
    expect(await look(installed)).toEqual([WORKS]);
    expect(await look({ ...installed, projects: [] })).toEqual([NOT_ASKED]);
  });

  it("is absent when no route is fenced and the gates run open, and the system is not even asked", async () => {
    const lacking = systemAnsweringSandboxNeeds({
      errors: ["bubblewrap (bwrap) not installed"],
      warnings: [],
    });
    const part = new SandboxCheckup(["claude"], lacking.needs);
    const found = await part.examine({
      projects: [PROJECT],
      policy: policyRoutingToRuntimes("scripted"),
      isolation: OPEN,
    });
    expect(found).toEqual([NOT_ASKED]);
    expect(lacking.asked.times).toBe(0);
  });

  it("is absent when every project runs its gates in a container", async () => {
    const installed = { projects: [CONTAINED], policy: policyRoutingToRuntimes("scripted"), isolation: HELD };
    expect(await look(installed)).toEqual([NOT_ASKED]);
  });

  it("is absent for a runtime that no sandbox fences, whatever its name", async () => {
    const found = await new SandboxCheckup([], systemAnsweringSandboxNeeds(HAS_ALL).needs).examine({
      projects: [PROJECT],
      policy: policyRoutingToRuntimes("claude"),
      isolation: OPEN,
    });
    expect(found).toEqual([NOT_ASKED]);
  });

  it("takes a policy that could not be read for one that asks for the sandbox", async () => {
    expect(await look({ projects: [PROJECT] })).toEqual([WORKS]);
    expect(await look({ projects: [PROJECT], policy: policyRoutingToRuntimes("scripted") })).toEqual([WORKS]);
    expect(await look({ projects: [PROJECT], isolation: OPEN })).toEqual([WORKS]);
  });

  it("is wrong when the system lacks what the sandbox needs, says what, and that nothing goes on unfenced", async () => {
    const needs = {
      errors: ["bubblewrap (bwrap) not installed", "socat not installed"],
      warnings: ["no seccomp"],
    };
    expect(
      await look({ projects: [PROJECT], policy: policyRoutingToRuntimes("claude"), isolation: HELD }, needs),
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
  });

  it("is ok with what the sandbox does less well on this system, and says it to the command line", async () => {
    const needs = { errors: [], warnings: ["seccomp not available", "bubblewrap is old"] };
    expect(await look({ projects: [PROJECT] }, needs)).toEqual([
      { ...WORKS, said: "seccomp not available; bubblewrap is old" },
    ]);
  });

  it("asks the Sandbox Runtime itself when it is given no other way, which answers for this system", async () => {
    const [found] = await new SandboxCheckup(["claude"]).examine({ projects: [PROJECT] });
    expect(found?.name).toBe("sandbox");
    expect(["ok", "wrong"]).toContain(found?.status);
  });
});
