import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseTrunkFollowedWhileServing } from "../../commands/followed-project.ts";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { nodeCommand } from "../../testing/trunk-rehearsals.ts";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";

vi.setConfig({ testTimeout: 120_000 });

const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const FAILS = nodeCommand("tests", 'console.log("FAIL a.test.ts\\n1 failed"); process.exit(3)');

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  const home = join(bench.root, "home");
  mkdirSync(home);
  bench.writePrograms({ node: `shift\nHOME='${home}' exec '${process.execPath}' '${BOROS}' "$@"` });
});
afterEach(() => bench.remove());

async function lookBesideProjectWhoseGateFails(gate: ReturnType<typeof nodeCommand>): Promise<CommitId> {
  const { root } = bench;
  const shop = ProjectConfigSchema.parse({ ...bench.project, gates: [gate], selfUpdate: true });
  const blog = ProjectConfigSchema.parse({ ...bench.project, id: "blog", gates: [FAILS] });
  const projects = [blog, shop];
  const projectFiles = projects.map((project) => {
    const file = join(root, `${project.id}.json`);
    writeFileSync(file, JSON.stringify(project));
    return file;
  });
  const policyFile = join(root, "policy.yaml");
  writeFileSync(policyFile, TEST_POLICY_FILE);
  const given = {
    dataDir: join(root, "data"),
    accessFile: join(root, "data", "access.yaml"),
    projectFiles,
    policyFile,
    listen: "127.0.0.1:8787",
  };
  const followed = chooseTrunkFollowedWhileServing(given, projects);
  if (followed === undefined) throw new Error("No trunk is followed.");
  const { project, doctorFlags, rehearsalFlags } = followed;
  const tried = await bench.commitToTrunk("new\n");
  await bench.look({ project, doctorFlags, rehearsalFlags });
  return tried;
}

describe("a commit rehearsed by the real boros doctor --rehearse", () => {
  it("is left ready when the gate of the followed project passes, whatever the gates of another do", async () => {
    const readsTheTrunk =
      'process.exit(require("node:fs").readFileSync("said.txt", "utf8") === "new\\n" ? 0 : 1)';

    const tried = await lookBesideProjectWhoseGateFails(nodeCommand("reads", readsTheTrunk));

    expect(await bench.records()).toEqual([]);
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
  });

  it("is refused with the name of the gate that fails and its first lines", async () => {
    const before = bench.filesOfRuntime();

    const tried = await lookBesideProjectWhoseGateFails(FAILS);

    const said = [
      'The gate "tests" ran on the trunk and failed: it ended with exit code 3.',
      "The first lines that it printed:",
      "FAIL a.test.ts",
      "1 failed",
      `${bench.runtime.node} ended with 1.`,
    ].join("\n");
    expect(await bench.records()).toMatchObject([{ tried, stage: "rehearsal", said }]);
    expect(existsSync(bench.copy)).toBe(false);
    expect(bench.filesOfRuntime()).toEqual(before);
  });
});
