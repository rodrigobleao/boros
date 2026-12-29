import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { isNoSuchProcess } from "../../shared/absent.ts";
import { makeProject, onePackage, patchOf } from "../../testing/projects.ts";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "boros-copies-stopped-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const moduleOfTool = (name: string) =>
  JSON.stringify(fileURLToPath(new URL(`../../${name}.ts`, import.meta.url)));

const PREPARES_THE_CHANGE_IT_IS_GIVEN = `import { readFileSync } from "node:fs";
import { offeredIn } from ${moduleOfTool("verdict/offer")};
import { changedLines } from ${moduleOfTool("shared/patch")};
import { findTestsOfChange, prepareRound } from ${moduleOfTool("preparation/preparation")};
import { settingsOf } from ${moduleOfTool("shared/settings")};
const [root, patch] = process.argv.slice(2);
const settings = settingsOf(root);
const { targets } = offeredIn(root, changedLines(readFileSync(patch, "utf8")), settings);
const { toRun } = findTestsOfChange(root, targets, settings, false);
await prepareRound(root, targets, toRun, { say: () => {}, settings });
`;

function copiesIn(temporary: string): string[] {
  return readdirSync(temporary).filter((name) => name.startsWith("boros-mutation-"));
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (isNoSuchProcess(error)) return true;
    throw error;
  }
}

describe("a preparation made apart from a round", () => {
  it.each(["SIGTERM", "SIGINT"] as const)(
    "ends the test run under way and takes its copies with it when the program is told %s",
    async (signal) => {
      const inside = join(folder, signal);
      const temporary = join(inside, "temporary");
      mkdirSync(temporary, { recursive: true });
      const pidOfTestRun = join(inside, "pid");
      const sample = onePackage(2);
      const neverEnds = `import { writeFileSync } from "node:fs";
import { it } from "vitest";
writeFileSync(${JSON.stringify(pidOfTestRun)}, String(process.pid));
it("never ends", async () => { await new Promise(() => setInterval(() => {}, 1_000)); }, 180_000);
`;
      const root = join(inside, "project");
      makeProject(root, { ...sample, files: { ...sample.files, "src/price.test.ts": neverEnds } });
      const patch = join(inside, "change.patch");
      writeFileSync(patch, patchOf(sample));
      const program = join(inside, "prepare.mjs");
      writeFileSync(program, PREPARES_THE_CHANGE_IT_IS_GIVEN);

      const preparing = spawn(process.execPath, [program, root, patch], {
        env: { ...process.env, TMPDIR: temporary },
        stdio: "ignore",
      });
      while (!existsSync(pidOfTestRun) || readFileSync(pidOfTestRun, "utf8") === "") await sleep(50);
      const pid = Number(readFileSync(pidOfTestRun, "utf8"));
      expect(isGone(pid)).toBe(false);
      expect(copiesIn(temporary)).toHaveLength(1);

      preparing.kill(signal);
      const [status] = await once(preparing, "close");

      expect(status).toBe(143);
      expect(copiesIn(temporary)).toEqual([]);
      while (!isGone(pid)) await sleep(50);
    },
  );
});
