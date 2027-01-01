import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AnswerToHeldCommand,
  describeHolderOfCommands,
  type FolderCommandsMayWrite,
  type HolderOfCommandsUnderTest,
} from "@boros/application/testing";
import { type HeldCommand, PathLeadsElsewhere } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { containerFor } from "../container.ts";
import { readArgumentsGivenToDocker, replaceByLinkTo } from "../testing/changed-folders.ts";
import { harness } from "../testing/harness.ts";

const benches: ReturnType<typeof harness>[] = [];
afterAll(() => {
  for (const bench of benches) bench.remove();
});

function answerWithArgumentsOfDocker(held: HeldCommand, dir: string): AnswerToHeldCommand {
  const { makeFolderReady, ...spec } = held;
  try {
    makeFolderReady?.();
  } catch (failure) {
    if (failure instanceof PathLeadsElsewhere) return { kind: "refused", said: failure.message };
    throw failure;
  }
  return { kind: "held", given: { spec, docker: readArgumentsGivenToDocker(dir) } };
}

function makeRoundInContainer() {
  const bench = harness();
  benches.push(bench);
  const { root, tree } = bench;
  const patch = join(root, "tree.patch");
  writeFileSync(patch, "+++ b/src/price.txt\n+12\n");
  const elsewhere = join(root, "elsewhere");
  const workspace = join(root, "workspace");
  const dir = bench.newFolder();
  for (const folder of [elsewhere, workspace, dir]) mkdirSync(folder, { recursive: true });
  const asked = bench.requestFor({ patch });
  const request = { ...asked, workspace: { ...asked.workspace, path: workspace } };
  const spec = { program: "true", args: [], cwd: workspace, env: {}, timeoutMs: 1_000 };
  return {
    ...{ root, tree, patch, elsewhere, workspace, dir },
    makeRound: () => {
      const wrap = containerFor(request);
      return () => answerWithArgumentsOfDocker(wrap(spec, dir), dir);
    },
  };
}

type RoundInContainer = ReturnType<typeof makeRoundInContainer>;

function makeFolderToChange(
  changed: FolderCommandsMayWrite,
  { root, workspace, dir }: RoundInContainer,
): { named: string; itself: string } {
  const cache = join(root, "cache");
  switch (changed) {
    case "the workspace":
      return { named: workspace, itself: workspace };
    case "the temporary folder of the job":
      return { named: join(dir, "tmp"), itself: join(dir, "tmp") };
    case "a folder of the policy that is not there yet":
      return { named: cache, itself: cache };
    case "a folder of the policy":
      mkdirSync(cache);
      return { named: cache, itself: cache };
    case "a folder of the policy named through a link of the system":
      mkdirSync(cache);
      replaceByLinkTo(cache, join(root, "link"));
      return { named: join(root, "link"), itself: cache };
  }
}

function holderInContainers(rounds: "one round" | "two rounds"): HolderOfCommandsUnderTest {
  const round = makeRoundInContainer();
  return {
    holdTwoCommands: (changed, left) => {
      const { named, itself } = makeFolderToChange(changed, round);
      const answerCommand = round.makeRound();
      const first = answerCommand();
      if (left === "as it was") mkdirSync(itself, { recursive: true });
      else replaceByLinkTo(round.elsewhere, itself);
      const next = rounds === "one round" ? answerCommand() : round.makeRound()();
      return { folder: named, first, next };
    },
  };
}

describeHolderOfCommands("the container, in one round", () => holderInContainers("one round"));
describeHolderOfCommands("the container, in two rounds", () => holderInContainers("two rounds"));

describe("the container of the command after one that changed its folders", () => {
  it("is given the same files and the same patch as the first, both for reading only, and nothing else", () => {
    const round = makeRoundInContainer();
    const answerCommand = round.makeRound();
    const mountsGiven = () => {
      expect(answerCommand().kind).toBe("held");
      const given = readArgumentsGivenToDocker(round.dir);
      return given.filter((_, index) => given[index - 1] === "--mount");
    };
    const mounts = [
      `type=bind,source=${round.tree},target=/src,readonly`,
      `type=bind,source=${round.patch},target=/src.patch,readonly`,
    ];
    expect(mountsGiven()).toEqual(mounts);
    for (const folder of [round.workspace, join(round.root, "home"), join(round.dir, "tmp")])
      replaceByLinkTo(round.elsewhere, folder);
    expect(mountsGiven()).toEqual(mounts);
  });
});
