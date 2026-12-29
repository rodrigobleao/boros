import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { tallyOutcomesUnderFolders } from "../tally-outcomes.ts";

vi.setConfig({ testTimeout: 180_000 });

const TALLY = fileURLToPath(new URL("../tally.ts", import.meta.url));

const top = mkdtempSync(join(tmpdir(), "boros-mutation-tally-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

function writeUnderTop(path: string, text: string): string {
  const whole = join(top, path);
  mkdirSync(dirname(whole), { recursive: true });
  writeFileSync(whole, text);
  return whole;
}

function writeArtifact(path: string, results: readonly (readonly [file: string, result: string])[]): void {
  const entries = results.map(([file, result], index) => ({ file, line: index + 1, shown: "wrong", result }));
  writeUnderTop(path, JSON.stringify(entries));
}

function startTally(...folders: readonly string[]) {
  const ended = spawnSync(process.execPath, [TALLY, ...folders], { cwd: top, encoding: "utf8" });
  return { status: ended.status, printed: ended.stdout, complained: ended.stderr };
}

writeArtifact("download/shard-1/outcomes.json", [
  ["src/held.ts", "noticed"],
  ["src/zone.ts", "unnoticed"],
  ["src/price.ts", "noticed"],
  ["src/price.ts", "unnoticed"],
  ["src/price.ts", "timed out"],
]);
writeArtifact("download/shard-2/outcomes.json", [
  ["src/price.ts", "unreached"],
  ["src/price.ts", "unheld"],
  ["src/price.ts", "noticed"],
  ["src/area.ts", "timed out"],
  ["src/area.ts", "unheld"],
]);
writeUnderTop("download/shard-2/output", "what the gate printed");
writeArtifact("elsewhere/shard-3/outcomes.json", [["src/area.ts", "unreached"]]);
writeArtifact("untried/shard-1/outcomes.json", []);

describe("the tally of the outcome files", () => {
  it("adds up each file across the artifacts, with the most not noticed first and then by path", () => {
    expect(startTally("download")).toEqual({
      status: 0,
      printed: `Outcome files read: 2

| File | Tried | Not noticed |
| --- | ---: | ---: |
| src/price.ts | 6 | 3 |
| src/area.ts | 2 | 1 |
| src/zone.ts | 1 | 1 |
| src/held.ts | 1 | 0 |
| Total | 10 | 5 |
`,
      complained: "",
    });
  });

  it("adds up every folder that is named", () => {
    expect(tallyOutcomesUnderFolders([join(top, "download"), join(top, "elsewhere")])).toEqual({
      kind: "counted",
      filesRead: 3,
      rows: [
        { file: "src/price.ts", tried: 6, notNoticed: 3 },
        { file: "src/area.ts", tried: 3, notNoticed: 2 },
        { file: "src/zone.ts", tried: 1, notNoticed: 1 },
        { file: "src/held.ts", tried: 1, notNoticed: 0 },
      ],
    });
  });

  it("counts a wrong change that was not judged as neither tried nor not noticed", () => {
    writeArtifact("in-a-run/shard-1/outcomes.json", [
      ["src/price.ts", "unjudged"],
      ["src/price.ts", "unnoticed"],
      ["src/price.ts", "noticed"],
      ["src/serve.ts", "unjudged"],
    ]);
    expect(tallyOutcomesUnderFolders([join(top, "in-a-run")])).toEqual({
      kind: "counted",
      filesRead: 1,
      rows: [
        { file: "src/price.ts", tried: 2, notNoticed: 1 },
        { file: "src/serve.ts", tried: 0, notNoticed: 0 },
      ],
    });
  });

  it("counts the file of a shard that tried nothing", () => {
    expect(tallyOutcomesUnderFolders([join(top, "untried")])).toEqual({
      kind: "counted",
      filesRead: 1,
      rows: [],
    });
  });

  it("counts nothing when one of the folders holds no outcomes file, and says which", () => {
    writeUnderTop("bare/shard-1/output", "what the gate printed");
    expect(startTally("download", "bare")).toEqual({
      status: 2,
      printed: "",
      complained: "The folder bare holds no outcomes file (**/*.json), so nothing is tallied.\n",
    });
  });

  it("counts nothing when a folder is not there, or none is named", () => {
    const missing = join(top, "missing");
    expect(tallyOutcomesUnderFolders([missing])).toEqual({
      kind: "uncounted",
      reason: `The folder ${missing} holds no outcomes file (**/*.json), so nothing is tallied.`,
    });
    expect(tallyOutcomesUnderFolders([])).toEqual({
      kind: "uncounted",
      reason: "No folder was named. Usage: node tools/mutation/src/shards/tally.ts <folder>...",
    });
  });

  it("counts nothing when a file is not JSON, and names the file and the cause", () => {
    writeUnderTop("cut/shard-1/outcomes.json", '[{"file":');
    expect(startTally("download", "cut")).toEqual({
      status: 2,
      printed: "",
      complained: expect.stringMatching(
        /^The file cut\/shard-1\/outcomes\.json does not parse as a list of outcomes, so nothing is tallied: SyntaxError: .+\n$/,
      ),
    });
  });

  it("counts nothing when a file holds a result that is none, and names the file and the place", () => {
    writeArtifact("strange/shard-1/outcomes.json", [["src/price.ts", "passed"]]);
    const path = join(top, "strange/shard-1/outcomes.json");
    const tally = tallyOutcomesUnderFolders([join(top, "strange")]);
    const own = `The file ${path} does not parse as a list of outcomes, so nothing is tallied: `;
    const reason = tally.kind === "uncounted" ? tally.reason : "it was counted";
    expect(reason.slice(0, own.length)).toBe(own);
    expect(reason.slice(own.length)).toMatch(/^✖ .+\n {2}→ at \[0\]\.result$/);
  });
});
