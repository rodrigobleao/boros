import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { flagsThatNameInstallation } from "../../installation/installation-flags.ts";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { PASSED } from "../../testing/trunk-rehearsals.ts";
import {
  openUpdateBench,
  scriptOfRehearsal,
  scriptThatAnswersFindings,
  type UpdateBench,
} from "../../testing/update-bench.ts";

const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const TIMEOUT_MS = 60_000;
const startedIn = process.cwd();

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
});
afterEach(() => {
  process.chdir(startedIn);
  bench.remove();
});

async function installShopWithRealDoctor(policy: string, whereItSays = ""): Promise<string[]> {
  const { root, repository, project } = bench;
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(join(root, "policy.yaml"), policy);
  writeFileSync(join(root, "shop.json"), JSON.stringify({ ...project, repository: basename(repository) }));
  bench.writePrograms({
    node: scriptOfRehearsal(
      scriptThatAnswersFindings(PASSED),
      `shift\nHOME='${home}' exec '${process.execPath}' '${BOROS}' "$@"${whereItSays}`,
    ),
  });
  process.chdir(root);
  const given = { dataDir: "data", projectFiles: ["shop.json"], policyFile: "policy.yaml" };
  return flagsThatNameInstallation({ ...given, listen: "127.0.0.1:8787" });
}

it(
  "the doctor of a new commit reads relative paths, also inside a project file, as the boros that serves does",
  async () => {
    const said = join(bench.root, "said-by-doctor");
    const doctorFlags = await installShopWithRealDoctor(TEST_POLICY_FILE, ` > '${said}'`);
    await bench.commitToTrunk("new\n");

    await bench.look({ doctorFlags });

    expect(readFileSync(said, "utf8")).toMatch(
      /^ok +repository \(shop\) +The repository is there and holds the trunk main\.$/m,
    );
  },
  TIMEOUT_MS,
);

it(
  "a new commit whose doctor cannot prove the sandbox that holds the gates is refused there and is not taken",
  async () => {
    const policyThatNoMachinePasses = TEST_POLICY_FILE.replace(
      "gates: open",
      'gates: sandboxed\n  deniedReadPaths: ["/"]',
    );
    const doctorFlags = await installShopWithRealDoctor(policyThatNoMachinePasses);
    const before = bench.filesOfRuntime();
    const tried = await bench.commitToTrunk("new\n");
    const updates = bench.updates({ doctorFlags });

    await updates.lookAtFollowedTrunk(new AbortController().signal);

    const records = await bench.records();
    expect(records).toMatchObject([
      { kind: "updateRefused", running: bench.running, tried, stage: "doctor" },
    ]);
    const said = records.map((record) => ("said" in record ? record.said : "")).join("\n");
    expect(said).toMatch(/^WRONG +sandbox +/m);
    expect(said).toMatch(/ 1 wrong, .* boros cannot work here until what is WRONG is put right\.$/m);
    expect(bench.callsOfPrograms().filter((call) => call.startsWith("node "))).toHaveLength(1);
    expect(await updates.takeReadyCopy()).toBeUndefined();
    expect(existsSync(bench.copy)).toBe(false);
    expect(bench.filesOfRuntime()).toEqual(before);
  },
  TIMEOUT_MS,
);
