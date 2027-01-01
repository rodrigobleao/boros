import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { ALL_OK, doctorBench, marked, USUAL } from "../../testing/doctor-command.ts";
import { readEverythingIn } from "../../testing/everything-in.ts";
import { TEST_POLICY_FILE, type TestInstallation } from "../../testing/installation.ts";
import { fileOfKnownPlace, putLinkInPlaceOf } from "../../testing/known-places-bench.ts";

const TIMEOUT_MS = 60_000;

const bench = doctorBench();
let installed: TestInstallation;
let cache: string;
let elsewhere: string;
beforeEach(() => {
  installed = bench.installed();
  const folder = realpathSync(installed.folder);
  cache = join(folder, "cache");
  elsewhere = join(folder, "elsewhere");
  for (const made of [cache, elsewhere]) mkdirSync(made);
  const record = fileOfKnownPlace(installed.dataDir, cache);
  mkdirSync(installed.dataDir, { mode: 0o700 });
  mkdirSync(dirname(record));
  writeFileSync(record, JSON.stringify({ name: cache, place: cache }));
  writeFileSync(
    join(installed.folder, "policy.yaml"),
    TEST_POLICY_FILE.replace("gates: open", `gates: open\n  writablePaths: ["${cache}"]`),
  );
});

const withOpenedFolders = (mark: string) =>
  ALL_OK.map((line) =>
    line
      .replace("--     folders opened to write", `${mark.padEnd(7)}folders opened to write`)
      .replace("--     data folder", "ok     data folder"),
  );

it(
  "ends the doctor with 0 while each folder that the policy opens to write leads where it did",
  () => {
    const result = bench.boros("doctor", ...USUAL);
    expect(result.stderr).toBe("");
    expect(marked(result.stdout)).toEqual(withOpenedFolders("ok"));
    expect(result.status).toBe(0);
  },
  TIMEOUT_MS,
);

it(
  "ends the doctor with failure once one of them is a link, names it, says what to do, and changes nothing",
  () => {
    putLinkInPlaceOf(cache, elsewhere);
    const before = readEverythingIn(installed.dataDir);
    const result = bench.boros("doctor", ...USUAL);

    expect(result.stderr).toBe("");
    expect(marked(result.stdout)).toEqual(withOpenedFolders("WRONG"));
    expect(result.stdout).toContain(
      [
        "WRONG  folders opened to write      A folder that the policy opens to write no longer leads where it did when boros first saw it: no command that opens it will start.",
        `       at: ${cache}`,
        `       said: It leads to ${elsewhere} now.`,
        `       said: ${cache}: put the folder back at ${cache}, or, if you moved it, `,
      ].join("\n"),
    );
    expect(result.stdout).toContain("       do: Put the folder back where it was, or, if you moved it, ");
    expect(result.status).toBe(1);
    expect(readEverythingIn(installed.dataDir)).toEqual(before);
  },
  TIMEOUT_MS,
);
