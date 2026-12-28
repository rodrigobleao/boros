import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

it(
  "the doctor of a new commit reads relative paths, also inside a project file, as the boros that serves does",
  async () => {
    const { root, repository, project } = bench;
    const home = join(root, "home");
    mkdirSync(home);
    writeFileSync(join(root, "policy.yaml"), TEST_POLICY_FILE);
    writeFileSync(join(root, "shop.json"), JSON.stringify({ ...project, repository: basename(repository) }));
    const said = join(root, "said-by-doctor");
    bench.writePrograms({
      node: scriptOfRehearsal(
        scriptThatAnswersFindings(PASSED),
        `shift\nHOME='${home}' exec '${process.execPath}' '${BOROS}' "$@" > '${said}'`,
      ),
    });
    await bench.commitToTrunk("new\n");
    process.chdir(root);
    const given = { dataDir: "data", projectFiles: ["shop.json"], policyFile: "policy.yaml" };

    await bench.look({ doctorFlags: flagsThatNameInstallation({ ...given, listen: "127.0.0.1:8787" }) });

    expect(readFileSync(said, "utf8")).toMatch(
      /^ok +repository \(shop\) +The repository is there and holds the trunk main\.$/m,
    );
  },
  TIMEOUT_MS,
);
