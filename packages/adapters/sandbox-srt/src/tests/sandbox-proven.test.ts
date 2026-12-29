import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Isolation, IsolationSchema } from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxCheckup } from "../checkup.ts";
import { sandboxFor } from "../sandbox.ts";
import { runnerOfHeldCommands } from "../testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-proven-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });
const wrap = sandboxFor(IsolationSchema.parse({}), home)({ repository: join(home, "shop.git") });
const runHeld = runnerOfHeldCommands(join(home, "jobs"), workspace);
const probe = await waitForEndingOfProbe(runHeld(wrap, [process.execPath, "-e", "0"]));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

let temporaryFolder: string;
beforeEach(() => {
  temporaryFolder = mkdtempSync(join(root, "temporary-"));
  mkdirSync(join(temporaryFolder, "of-another-program"));
  writeFileSync(join(temporaryFolder, "of-another-program", "kept.txt"), "kept");
  vi.stubEnv("TMPDIR", temporaryFolder);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const listTemporaryFolder = () => readdirSync(temporaryFolder, { recursive: true }).toSorted();

function examine(checkup: SandboxCheckup, isolation: Isolation) {
  return checkup.examine({ projects: [], policy: TEST_POLICY, isolation });
}

const FENCED = [TEST_POLICY.routes.implement.runtime];

describe("a look at the sandbox of this machine", () => {
  it("tries it by itself in the temporary folder, where a policy that lets nothing be read leaves it not proven", async () => {
    const before = listTemporaryFolder();
    const checkup = new SandboxCheckup(FENCED, async () => ({ errors: [], warnings: [] }));
    const found = await examine(checkup, IsolationSchema.parse({ deniedReadPaths: ["/"] }));
    const name = `boros-sandbox-look-${process.pid}-[0-9a-f]{16}-[0-9A-Za-z]{6}`;
    expect(found).toMatchObject([
      {
        name: "sandbox",
        status: "wrong",
        said: expect.stringMatching(
          new RegExp(
            `^The probe stands in ${temporaryFolder}/${name}/probed-home, and the policy lets nothing be read in /, which holds it\\.$`,
          ),
        ),
      },
    ]);
    expect(listTemporaryFolder()).toEqual(before);
  });

  it.skipIf(!available)(
    "is ok under the default isolation, and the temporary folder holds what it held before",
    async () => {
      const before = listTemporaryFolder();
      const found = await examine(new SandboxCheckup(FENCED), IsolationSchema.parse({}));
      expect(found).toMatchObject([{ name: "sandbox", status: "ok" }]);
      expect(listTemporaryFolder()).toEqual(before);
    },
  );
});
