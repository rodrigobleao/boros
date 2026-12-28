import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "./testing/found.ts";
import {
  addingAll,
  makeBare,
  makeShop,
  namesCode,
  namesTest,
  PRICE,
  PRICE_TEST,
  writeIn,
} from "./testing/shop.ts";

/** Each of these runs the tool as a program, and the tool runs a real test runner a few dozen times. */
vi.setConfig({ testTimeout: 180_000 });

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-cli-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let shops = 0;
/** A new small repository of two packages, whose tests hold some of its code and not all of it. */
function shop(more: Readonly<Record<string, string>> = {}): string {
  const root = join(folder, `shop-${++shops}`);
  makeShop(root);
  for (const [file, text] of Object.entries(more)) writeIn(root, file, text);
  return root;
}

/** A new repository of one package: so many names in the price file, and a test that holds every one. */
function names(count: number, more: Readonly<Record<string, string>> = {}): string {
  const root = join(folder, `names-${++shops}`);
  makeBare(root, { [PRICE]: namesCode(count), [PRICE_TEST]: namesTest(count), ...more });
  return root;
}

/** A file that holds the patch which adds every line of the price file of a small repository. */
function patchFor(root: string): string {
  const file = join(root, "..", `patch-${shops}.patch`);
  writeFileSync(file, addingAll(PRICE, readFileSync(join(root, PRICE), "utf8")));
  return file;
}

/** Runs the tool as the program it is, and answers how it ended and what it printed. */
function mutation(args: readonly string[], more: { cwd?: string; patchVariable?: string } = {}) {
  const { BOROS_PATCH: _, ...inherited } = process.env;
  const env =
    more.patchVariable === undefined ? inherited : { ...inherited, BOROS_PATCH: more.patchVariable };
  // Two copies at a time, unless a test says otherwise: these tests run beside many others.
  const asked = args.includes("--copies") || args.length === 0 ? args : [...args, "--copies", "2"];
  const ended = spawnSync(process.execPath, [CLI, ...asked], {
    cwd: more.cwd ?? folder,
    env,
    encoding: "utf8",
  });
  return { status: ended.status, printed: ended.stdout, complained: ended.stderr };
}

describe("the mutation tool, run as a program on a small repository", () => {
  it("refuses a change whose tests let a wrong change through, and says where and what to do", () => {
    const root = shop();
    const before = performance.now();
    const { status, printed } = mutation(["--root", root, "--patch", patchFor(root)]);
    const wholeSeconds = Math.ceil((performance.now() - before) / 1_000);

    expect(status).toBe(1);
    expect(printed.split("\n").slice(0, 2)).toEqual([
      "Mutation: 11 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.",
      "Running the tests of the packages on the code as it is, in 2 copies, to see which code each one runs.",
    ]);
    // What it found is said as it is found, and then how long the round took, in seconds.
    expect(printed).toContain(
      '\nNot noticed: packages/shop/src/price.ts:11 the text "Welcome back," cut to "back,"\n',
    );
    const took = /\nThe round took (\d+) s\.\n\n/.exec(printed)?.[1];
    expect(Number(took)).toBeGreaterThan(0);
    // The unit is seen with no limit of time: the round is a part of the program, so in seconds
    // it took no longer than the whole program did, and in a smaller unit it would say far more.
    expect(Number(took)).toBeLessThanOrEqual(wholeSeconds);
    expect(printed.slice(printed.indexOf("Mutation: 11 wrong changes were")).trimEnd().split("\n")).toEqual([
      "Mutation: 11 wrong changes were made to the lines of this change, one at a time, and a test noticed 8. Every one has to be noticed.",
      SEED_GIVEN,
      "The work is refused: 3 went unnoticed, on these lines:",
      "packages/shop/src/price.ts: 11, 15",
      "The first of them:",
      '1. packages/shop/src/price.ts:11 the text "Welcome back," cut to "back,"',
      '2. packages/shop/src/price.ts:15 the text "never called" cut to "called", in code that no test of its package runs',
      '3. packages/shop/src/price.ts:15 the text "never called" cut to "never", in code that no test of its package runs',
      "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.",
    ]);
  });

  it("passes a change whose tests notice every wrong change", () => {
    const root = names(2);
    const { status, printed } = mutation(["--root", root, "--patch", patchFor(root)]);

    expect(printed.trimEnd().split("\n").slice(-2)).toEqual([
      "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
    ]);
    expect(status).toBe(0);
  });

  it("does not try a line that says no test can see it go wrong, names it, and passes on the rest", () => {
    const code = `${namesCode(1)}// unobservable: quiet: this one is shown to nobody\n${namesCode(2).split("\n")[1]}\n`;
    const root = names(1, { [PRICE]: code });
    const { status, printed } = mutation(["--root", root, "--patch", patchFor(root)]);

    expect(printed.slice(printed.indexOf("Lines that say")).trimEnd().split("\n")).toEqual([
      "Lines that say no test can see them go wrong, and were not tried:",
      "packages/shop/src/price.ts:3 quiet: this one is shown to nobody",
      "",
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one. 1 line says that no test can see it go wrong.",
      SEED_GIVEN,
    ]);
    expect(status).toBe(0);
  });

  it("says so when every line it could have tried says that no test can see it go wrong", () => {
    const code = '// unobservable: quiet: this name is shown to nobody\nexport const NAME = "shop";\n';
    const root = shop({ [PRICE]: code });
    expect(mutation(["--root", root, "--patch", patchFor(root)])).toEqual({
      status: 0,
      printed: [
        "Lines that say no test can see them go wrong, and were not tried:",
        "packages/shop/src/price.ts:2 quiet: this name is shown to nobody",
        "",
        "Mutation: 0 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 1 line says that no test can see it go wrong.",
        "",
      ].join("\n"),
      complained: "",
    });
  });

  it("reads the change from the file that boros names, when it is given no other", () => {
    const root = names(1);
    const { status, printed } = mutation(["--root", root], { patchVariable: patchFor(root) });
    expect(printed).toContain("and a test noticed every one.");
    expect(status).toBe(0);
  });

  it("works in the folder it is started in, and on what that folder changed since a commit", () => {
    const root = names(2);
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", ...args], { cwd: root });
    git("init", "--quiet");
    writeFileSync(join(root, ".gitignore"), "node_modules\n");
    writeFileSync(join(root, PRICE), namesCode(2).replace('"name1";', '"name" + "1";'));
    git("add", "--all");
    git("commit", "--quiet", "--message", "start");
    writeFileSync(join(root, PRICE), namesCode(2));

    const { status, printed } = mutation(["--since", "HEAD"], { cwd: root });
    expect(printed.trimEnd().split("\n").slice(-2)).toEqual([
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
    ]);
    expect(status).toBe(0);
  });

  it("tells nothing, and says why, when the test runner cannot be run on a wrong change", () => {
    const config = `import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";
if (existsSync(new URL("./the-runner-is-broken", import.meta.url))) throw new Error("this machine has no runner");
export default defineConfig({ test: { include: ["packages/**/src/**/*.test.ts"] } });
`;
    const breaker = `import { writeFileSync } from "node:fs";
import { it } from "vitest";
it("breaks the runner for every run after this one", () => {
  writeFileSync(new URL("../../../the-runner-is-broken", import.meta.url), "");
});
`;
    const root = names(1, { "vitest.config.ts": config, "packages/shop/src/zz-breaker.test.ts": breaker });
    const { status, printed } = mutation(["--root", root, "--patch", patchFor(root)]);

    expect(status).toBe(2);
    const last = printed.slice(printed.indexOf("Mutation: nothing can be told."));
    expect(last).toMatch(
      /^Mutation: nothing can be told\. The test runner could not be run on a wrong change, twice\. The end of what it printed:\n[\s\S]*this machine has no runner/,
    );
  });

  it("ends the test runs it started and takes its copies with it when it is told to stop", async () => {
    const slow = `import { it } from "vitest";
it("takes a minute", async () => { await new Promise((done) => setTimeout(done, 60_000)); }, 120_000);
`;
    const root = shop({ "packages/shop/src/slow.test.ts": slow });
    // Its copies go where the system keeps what is temporary: here, a folder that is watched.
    const temporary = join(folder, "temporary-of-the-stopped");
    mkdirSync(temporary);
    const ofIts = (): boolean => spawnSync("pgrep", ["-f", temporary]).status === 0;
    const tool = spawn(process.execPath, [CLI, "--root", root, "--patch", patchFor(root), "--copies", "2"], {
      env: { ...process.env, TMPDIR: temporary },
      stdio: "ignore",
    });
    for (let tries = 0; tries < 400 && !ofIts(); tries++) await sleep(50);
    expect(ofIts()).toBe(true);
    expect(readdirSync(temporary)).toEqual([expect.stringMatching(/^boros-mutation-\w+$/)]);

    tool.kill("SIGTERM");
    const [status] = await once(tool, "close");

    expect(status).toBe(143);
    expect(readdirSync(temporary)).toEqual([]);
    for (let tries = 0; tries < 100 && ofIts(); tries++) await sleep(50);
    expect(ofIts()).toBe(false);
  });

  it("tries four at a time when it is not told how many, or as many as the machine has processors for", () => {
    const root = names(5);
    const ended = spawnSync(process.execPath, [CLI, "--root", root, "--patch", patchFor(root)], {
      encoding: "utf8",
    });

    const copies = Math.min(4, availableParallelism());
    expect(ended.stdout.split("\n")[1]).toBe(
      `Running the tests of the packages on the code as it is, in ${copies} copies, to see which code each one runs.`,
    );
    expect(ended.status).toBe(0);
  });

  it("tries only as many as it is told, spread over the change, and refuses the work for those it left out", () => {
    const root = names(5);
    const asked = ["--root", root, "--patch", patchFor(root), "--most", "3", "--copies", "1"];
    const { status, printed } = mutation(asked);

    expect(printed.split("\n").slice(0, 2)).toEqual([
      "Mutation: 3 wrong changes to try, in 1 files. The verdict comes last, at the end of what is printed: until then nothing is judged.",
      "Running the tests of the packages on the code as it is, in 1 copy, to see which code each one runs.",
    ]);
    expect(printed.trimEnd().split("\n").slice(-3)).toEqual([
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 2 more were not tried.",
      SEED_GIVEN,
      "The work is refused: 2 wrong changes that the change offers were not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.",
    ]);
    expect(status).toBe(1);
  });

  it("tells nothing, and says why, when it is given a count that is none, or a file that is not there", () => {
    const root = shop();
    for (const count of ["0", "-1", "1.5", "many"]) {
      expect(mutation(["--root", root, "--patch", patchFor(root), `--most=${count}`])).toEqual({
        status: 2,
        printed: `Mutation: nothing can be told. ${count} is not a count: give a whole number above zero.\n`,
        complained: "",
      });
    }
    expect(mutation(["--root", root, "--patch", patchFor(root), "--copies", "none"]).printed).toBe(
      "Mutation: nothing can be told. none is not a count: give a whole number above zero.\n",
    );
    const lost = mutation(["--root", root, "--patch", join(folder, "no-such.patch")]);
    expect(lost.status).toBe(2);
    expect(lost.printed).toMatch(
      /^Mutation: nothing can be told\. ENOENT: no such file or directory, open '.*no-such\.patch'\n$/,
    );
  });

  it("passes a change that has no line of code to try, without running anything", () => {
    const root = shop();
    const patch = join(folder, "docs.patch");
    writeFileSync(patch, addingAll("README.md", "A shop.\n"));
    expect(mutation(["--root", root, "--patch", patch])).toEqual({
      status: 0,
      printed: "Mutation: the change has no line of code to make a wrong change to.\n",
      complained: "",
    });
  });

  it("says how it is used, and that it could tell nothing, when it is given no change", () => {
    const { status, printed, complained } = mutation([]);
    expect(status).toBe(2);
    expect(printed).toBe("");
    expect(complained).toContain(
      "Usage: pnpm mutation [--since <commit>] [--patch <file>] [--root <folder>] [--most <n>] [--copies <n>]\n",
    );
    expect(complained).toContain(
      "the file that the variable\nBOROS_PATCH names, which boros sets for the gates of a stream",
    );
    expect(complained).toContain(
      "--most tries at most that many wrong changes, spread evenly over the change, and refuses the work\nwhen it left some out.",
    );
    expect(complained).toContain(
      "The wrong changes are: a condition taken as true and as false; a limit moved by one; one sign for\nanother, between two values or before one; a `!`, a statement, an argument, a field, an entry or a\n`case` left out; the stand-in after `??` left out, and `?.` made plain; `filter` left out, `some`\nfor `every` and `min` for `max`; a constraint of a schema left out, and a strict object made loose;\nan anchor of a pattern left out, and a class of it turned around; a text cut in half or emptied.\n",
    );
  });
});
