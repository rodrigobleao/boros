import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutGates } from "../../gates/carry-out-gates.ts";
import type { GateRequest, PendingEffect } from "../../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { callsIn } from "../../testing/deaths.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import {
  BOTH_WAYS_TO_HOLD_GATES,
  NOTHING_LEFT,
  namesOfGatesIn,
  REHEARSED,
  REHEARSED_IN_CONTAINER,
} from "../../testing/rehearsals.ts";
import { stream } from "../../testing/requests.ts";
import { rehearseTrunk } from "../rehearsal.ts";

const gatesOfStream: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

async function roundOfStream(project: ProjectConfig): Promise<GateRequest | undefined> {
  const app = testApplication({ project });
  await app.workspaces.prepare(project, stream);
  await carryOutGates(app, project, gatesOfStream, { purpose: "step" });
  return app.world.rounds[0];
}

function withoutItsNames(request: GateRequest | undefined): string {
  const { stream: streamName = "", id = "" } = request?.ref ?? {};
  return JSON.stringify(request).replaceAll(streamName, "<stream>").replaceAll(id, "<round>");
}

describe("the round of a rehearsal", () => {
  it.each(BOTH_WAYS_TO_HOLD_GATES)(
    "is the one that a stream of the project asks for, but for the names and paths, $held",
    async ({ project }) => {
      const app = testApplication({ project });
      await rehearseTrunk(app, project);

      const rehearsed = app.world.rounds.at(-1);
      const ofStream = await roundOfStream(project);
      expect(rehearsed?.ref.stream).not.toBe(ofStream?.ref.stream);
      expect(withoutItsNames(rehearsed)).toBe(withoutItsNames(ofStream));
      expect(rehearsed?.environment).toEqual({ STORE_DIR: "/caches/store" });
      expect(rehearsed?.patch).toBe(`memory://${rehearsed?.ref.stream}/patch-after-0-runs`);
    },
  );

  it("has the setup and then the gates, in the order of the project, on the files of the trunk", async () => {
    const app = testApplication({ project: REHEARSED });
    app.world.memory.repository.land("README.md", "A shop.\n");
    const read: (string | undefined)[] = [];
    app.world.onGate = (_gate, _seen, { workspace }) => {
      read.push(app.world.memory.read(workspace.path, "README.md"));
      return { kind: "passed" };
    };

    expect(await rehearseTrunk(app, REHEARSED)).toEqual({ kind: "passed", cleaning: NOTHING_LEFT });
    expect(app.world.rounds.map(namesOfGatesIn)).toEqual([["install", "lint", "tests"]]);
    expect(read).toEqual(["A shop.\n", "A shop.\n", "A shop.\n"]);
    expect(app.world.requests).toEqual([]);
  });

  it("comes after a setup in the workspace, whose files its candidate holds, when the gates run in a container", async () => {
    const app = testApplication({ project: REHEARSED_IN_CONTAINER });
    const { memory, rounds } = app.world;
    const read: (string | undefined)[] = [];
    app.world.onGate = ({ name }, _seen, { workspace, inContainer }) => {
      if (name === "install") memory.write(workspace.path, "made.txt", "by the setup\n");
      else read.push(memory.read(inContainer?.tree ?? "", "made.txt"));
      return { kind: "passed" };
    };

    expect(await rehearseTrunk(app, REHEARSED_IN_CONTAINER)).toEqual({
      kind: "passed",
      cleaning: NOTHING_LEFT,
    });
    expect(rounds.map(namesOfGatesIn)).toEqual([["install"], ["lint", "tests"]]);
    const [setup, gates] = rounds;
    expect(setup).toEqual({
      ref: { stream: gates?.ref.stream, id: setup?.ref.id },
      workspace: gates?.workspace,
      repository: REHEARSED_IN_CONTAINER.repository,
      gates: REHEARSED_IN_CONTAINER.setup,
      environment: { STORE_DIR: "/caches/store" },
    });
    expect(setup?.ref.id).not.toBe(gates?.ref.id);
    expect(gates?.inContainer?.container).toEqual({ image: "shop-checks:3", prepare: [] });
    expect(read).toEqual(["by the setup\n", "by the setup\n"]);
  });

  it("is the only one in a container when the project names no setup", async () => {
    const project = ProjectConfigSchema.parse({ ...REHEARSED_IN_CONTAINER, setup: [] });
    const app = testApplication({ project });
    expect(await rehearseTrunk(app, project)).toMatchObject({ kind: "passed" });
    expect(app.world.rounds.map(namesOfGatesIn)).toEqual([["lint", "tests"]]);
  });

  it("is rehearsed of a project that names only a setup, and not at all of one that names no command", async () => {
    const onlySetup = ProjectConfigSchema.parse({ ...REHEARSED, gates: [] });
    const app = testApplication({ project: onlySetup });
    expect(await rehearseTrunk(app, onlySetup)).toEqual({ kind: "passed", cleaning: NOTHING_LEFT });
    expect(app.world.rounds.map(namesOfGatesIn)).toEqual([["install"]]);

    const noCommand = ProjectConfigSchema.parse({ ...REHEARSED, gates: [], setup: [] });
    const calls = await callsIn(testApplication({ project: noCommand }), async (counted) => {
      expect(await rehearseTrunk(counted, noCommand)).toEqual({ kind: "nothing_to_rehearse" });
    });
    expect(calls).toBe(0);
  });
});

describe("the names of a rehearsal", () => {
  async function namesFor(project: ProjectConfig): Promise<string[]> {
    const app = testApplication({ project });
    await rehearseTrunk(app, project);
    return app.world.rounds.flatMap(({ ref }) => [ref.stream, ref.id]);
  }

  it("are the same at every rehearsal of a project, and others for another project or organization", async () => {
    const names = await namesFor(REHEARSED_IN_CONTAINER);
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name).toMatch(/^rehearsal-derived-\d+$/);
    expect(await namesFor(REHEARSED_IN_CONTAINER)).toEqual(names);

    for (const other of [{ id: "library" }, { organization: "umbrella" }]) {
      const project = ProjectConfigSchema.parse({ ...REHEARSED_IN_CONTAINER, ...other });
      expect((await namesFor(project)).filter((name) => names.includes(name))).toEqual([]);
    }
  });

  it("are made from texts that stay as they are, or the next rehearsal finds nothing of an earlier boros", async () => {
    const texts: string[] = [];
    const of = (text: string) => `digest-${texts.push(text)}`;
    await rehearseTrunk(testApplication({ ids: { next: () => "next", of } }), TEST_PROJECT);
    expect(texts).toEqual([
      '["rehearsal of the trunk","stream","acme","shop"]',
      '["rehearsal of the trunk","setup","acme","shop"]',
      '["rehearsal of the trunk","gates","acme","shop"]',
    ]);
  });

  it("fit the id of a stream and of a round when they hold a digest as long as those of boros", async () => {
    const digest = "f".repeat(48);
    const app = testApplication({ ids: { next: () => "next", of: () => digest } });
    expect(await rehearseTrunk(app, TEST_PROJECT)).toMatchObject({ kind: "passed" });
    expect(app.world.rounds[0]?.ref).toEqual({ stream: `rehearsal-${digest}`, id: `rehearsal-${digest}` });
  });
});
