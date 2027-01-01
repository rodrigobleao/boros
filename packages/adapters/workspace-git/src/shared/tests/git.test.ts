import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { watchingGit } from "../../testing/index.ts";
import { whileShut } from "../../testing/shut-paths.ts";
import { git } from "../git.ts";

const root = mkdtempSync(join(tmpdir(), "boros-git-call-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let unwatch = () => {};
afterEach(() => unwatch());

const cutByLimitOf = (limitMs: number) => ({
  ok: false,
  output: `git was cut by its limit of ${limitMs} ms`,
  status: undefined,
  isCutByLimit: true,
});

function holdThisProcessPastLimit(limitMs: number, lastActOfGit: string): void {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  while (!existsSync(lastActOfGit)) Atomics.wait(cell, 0, 0, 5);
  Atomics.wait(cell, 0, 0, 2 * limitMs);
}

/** A folder that has the folder where a git leaves the file that says it is at work. Answers both. */
function keeping(name: string) {
  const place = join(root, name);
  const atWork = join(place, "boros-at-work");
  mkdirSync(atWork, { recursive: true });
  return { place, atWork };
}

/**
 * A call to git that goes on for as long as a file is there, and the test removes the file when it
 * has seen what it came to see. So no clock decides how long the git is at work: a call that a
 * limit of time ended could be over before a slow machine looked at it.
 */
function held(name: string) {
  const hold = join(root, `${name}.hold`);
  writeFileSync(hold, "");
  const args = ["-c", `alias.held=!while [ -e '${hold}' ]; do sleep 0.05; done`, "held"];
  return { args, letGo: () => rmSync(hold) };
}

/** What a folder holds a moment from now, when a git that was just started is at work. */
async function soon(folder: string): Promise<string[]> {
  for (let tries = 0; tries < 200 && readdirSync(folder).length === 0; tries++) {
    await new Promise((done) => setTimeout(done, 5));
  }
  return readdirSync(folder);
}

async function expectReasonWhenRecordsHaveMode(mode: number): Promise<void> {
  const { place, atWork } = keeping(`refusing-${mode}`);
  const notOnRecord = expect.stringMatching(
    new RegExp(`^EACCES: permission denied, open '${atWork}/[1-9][0-9]*\\.${process.pid}'$`),
  );
  const askGitForBoth = async () => {
    const printed = await git(place, ["-c", "alias.both=!echo printed; echo said >&2", "both"]);
    expect(printed).toStrictEqual({ ok: true, output: "printed", status: undefined, notOnRecord });
    const failed = await git(place, ["-c", "alias.fail=!echo said >&2; exit 3", "fail"]);
    expect(failed).toStrictEqual({ ok: false, output: "said", status: 3, notOnRecord });
  };
  await whileShut(atWork, askGitForBoth, mode);
  expect(readdirSync(atWork)).toEqual([]);
}

describe("a call to git", () => {
  it("is ended when it takes longer than it may, and answers that its limit cut it", async () => {
    // This command reads what it is given until that ends, and nothing ever ends it here.
    const waiting = await git(tmpdir(), ["hash-object", "--stdin"], undefined, {}, 300);
    expect(waiting).toStrictEqual(cutByLimitOf(300));
  });

  it.each([0, 1])(
    "is cut when this process was busy past the limit, though git printed and ended with %s",
    async (exitCode) => {
      const limitMs = 50;
      const ended = join(root, `ended-with-${exitCode}`);
      const said = `alias.say=!echo printed; echo said >&2; : > '${ended}'; exit ${exitCode}`;
      const asked = git(tmpdir(), ["-c", said, "say"], undefined, {}, limitMs);
      holdThisProcessPastLimit(limitMs, ended);

      expect(await asked).toStrictEqual(cutByLimitOf(limitMs));
    },
  );

  it("is cut when it goes on past the limit with its output closed, though it then ends with 0", async () => {
    const before = "trap 'exit 0' TERM; echo printed; exec >&- 2>&-; while :; do sleep 0.05; done";
    unwatch = watchingGit(join(root, "goes-on"), { before });
    expect(await git(tmpdir(), ["status"], undefined, {}, 300)).toStrictEqual(cutByLimitOf(300));
  });

  it.each([
    { exitCode: 0, held: "its output", closes: "2>/dev/null" },
    { exitCode: 1, held: "what it says beside that", closes: ">/dev/null" },
  ])(
    "is cut when it ended with $exitCode and what it started holds $held past the limit",
    async ({ exitCode, closes }) => {
      const hold = join(root, `held-after-${exitCode}`);
      writeFileSync(hold, "");
      const goesOn = `(while [ -e '${hold}' ]; do sleep 0.05; done) ${closes} &`;
      const said = `alias.say=!${goesOn} echo printed; echo said >&2; exit ${exitCode}`;
      const ended = await git(tmpdir(), ["-c", said, "say"], undefined, {}, 300);
      rmSync(hold);
      expect(ended).toStrictEqual(cutByLimitOf(300));
    },
  );

  it("leaves no record when its limit cut it, and still answers why it was on none", async () => {
    const { place, atWork } = keeping("cut");
    const waitForEver = () => git(place, ["hash-object", "--stdin"], undefined, {}, 300);
    expect(await waitForEver()).toStrictEqual(cutByLimitOf(300));
    expect(readdirSync(atWork)).toEqual([]);

    const notOnRecord = expect.stringMatching(/^EACCES: permission denied, open /);
    const expectReason = async () =>
      expect(await waitForEver()).toStrictEqual({ ...cutByLimitOf(300), notOnRecord });
    await whileShut(atWork, expectReason, 0o500);
  });

  it("is told as one that failed, and not as cut, when it printed more than is held", async () => {
    const tooMuch = "alias.much=!head -c 10000001 /dev/zero | tr '\\0' x";
    expect(await git(tmpdir(), ["-c", tooMuch, "much"])).toStrictEqual({
      ok: false,
      output: "x".repeat(10_000_000),
      status: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    });
  });

  it("is told as one that failed when it could not be started", async () => {
    const nowhere = join(root, "nowhere");
    expect(await git(nowhere, ["status"])).toStrictEqual({ ok: false, output: "", status: "ENOENT" });
  });

  it("may print far more than a megabyte", async () => {
    const big = await git(tmpdir(), ["-c", "alias.much=!head -c 3000000 /dev/zero | tr '\\0' x", "much"]);
    expect(big.ok).toBe(true);
    expect(big.output).toHaveLength(3_000_000);
  });

  it("answers what git printed when it succeeded, without what it said beside that", async () => {
    const both = await git(tmpdir(), ["-c", "alias.both=!echo printed; echo said beside >&2", "both"]);
    expect(both).toEqual({ ok: true, output: "printed", status: undefined });
  });

  it("answers the status that git ended with when it failed, and everything it printed and said", async () => {
    const failed = await git(tmpdir(), ["-c", "alias.fail=!echo printed; echo said >&2; exit 3", "fail"]);
    expect(failed).toEqual({ ok: false, output: "printed\nsaid", status: 3 });
  });

  it("is on record where it runs for as long as it runs: its process, and the process that started it", async () => {
    const { place, atWork } = keeping("a-repository");
    const call = held("a-repository");
    const going = git(place, call.args);

    const [record = "", ...others] = await soon(atWork);
    expect(others).toEqual([]);
    expect(record).toMatch(new RegExp(`^[1-9][0-9]*\\.${process.pid}$`));
    call.letGo();
    expect((await going).ok).toBe(true);
    expect(readdirSync(atWork)).toEqual([]);
  });

  it("is on record in the data of the checkout it is bound to, and not in the folder it runs in", async () => {
    const data = keeping("data-of-a-checkout");
    const folder = keeping("a-folder");
    const bound = { gitDir: data.place, workTree: folder.place };
    const call = held("a-checkout");
    const going = git(folder.place, call.args, bound);

    expect(await soon(data.atWork)).toHaveLength(1);
    expect(readdirSync(folder.atWork)).toEqual([]);
    call.letGo();
    await going;
    expect(readdirSync(data.atWork)).toEqual([]);
  });

  it("answers why it is not on record when the folder of records takes no file", async () => {
    await expectReasonWhenRecordsHaveMode(0o500);
  });

  it("answers why it is not on record when the folder of records may not be entered", async () => {
    await expectReasonWhenRecordsHaveMode(0o000);
  });

  it("answers nothing of a record where there is no folder of records", async () => {
    const place = join(root, "no-records");
    mkdirSync(place);
    const printed = await git(place, ["-c", "alias.say=!echo printed", "say"]);
    expect(printed).toStrictEqual({ ok: true, output: "printed", status: undefined });
    expect(readdirSync(place)).toEqual([]);
  });

  it("fetches by itself no object that a repository lacks, with the program that the repository names for a remote", async () => {
    const place = join(root, "promised");
    const marker = join(root, "fetched.txt");
    const program = join(root, "upload.sh");
    writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
    await git(root, ["init", "--quiet", place]);
    // The repository says that a remote was promised to hold what it lacks, and how that remote is reached.
    const said = { "extensions.partialClone": "origin", "remote.origin.promisor": "true" };
    const reached = { "remote.origin.url": join(root, "elsewhere"), "remote.origin.uploadpack": program };
    for (const [name, value] of Object.entries({ ...said, ...reached })) {
      await git(place, ["config", name, value]);
    }

    const lacked = await git(place, ["cat-file", "-e", "1234567890123456789012345678901234567890"]);
    expect(lacked.ok).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });
});
