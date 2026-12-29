import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MODULE } from "../../mutants/mutant.ts";
import { brokenAtTop, forget, markScopes, reached, reachKey } from "../reach.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-reach-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const marks = join(folder, "marks");

const CODE = [
  "export function once() {",
  '  return "once";',
  "}",
  "export function never() {",
  '  return "never";',
  "}",
  "export const arrow = (value) => {",
  "  return value;",
  "};",
].join("\n");

/** The place right after the brace that opens the body of what is declared by `name`. */
function bodyOf(name: string): number {
  return CODE.indexOf("{", CODE.indexOf(name)) + 1;
}

/** Writes a marked file and a program that uses it, runs the program, and answers what it printed. */
function run(name: string, markedCode: string, program: string): string {
  writeFileSync(join(folder, `${name}.mjs`), markedCode);
  writeFileSync(join(folder, `${name}-main.mjs`), program);
  return execFileSync(process.execPath, [join(folder, `${name}-main.mjs`)], { encoding: "utf8" });
}

describe("code that is marked", () => {
  it("does what it did, and says which of its scopes ran: the file itself, and each function that was called", () => {
    forget(marks);
    const scopes = [bodyOf("once"), bodyOf("never"), bodyOf("arrow"), MODULE];
    const program = 'import { once, arrow } from "./plain.mjs"; console.log(once(), arrow("x"));';
    const printed = run("plain", markScopes(CODE, scopes, "src/plain.ts", marks), program);

    expect(printed).toBe("once x\n");
    expect(reached(marks)).toEqual(
      new Set(["src/plain.ts:-1", `src/plain.ts:${bodyOf("once")}`, `src/plain.ts:${bodyOf("arrow")}`]),
    );
    expect(reachKey("src/plain.ts", 7)).toBe("src/plain.ts:7");
  });

  it("says a scope once for each program, however many times it runs", () => {
    forget(marks);
    const program = 'import { once } from "./often.mjs"; once(); once(); once();';
    run("often", markScopes(CODE, [bodyOf("once")], "src/often.ts", marks), program);
    run("often", markScopes(CODE, [bodyOf("once")], "src/often.ts", marks), program);

    const said = readFileSync(marks, "utf8").split("\n").filter(Boolean);
    const once = `src/often.ts:${bodyOf("once")}`;
    expect(said.sort()).toEqual(["src/often.ts:-1", "src/often.ts:-1", once, once]);
  });

  it("marks only the scopes that were asked for, each one once", () => {
    forget(marks);
    const program = 'import { once, never } from "./some.mjs"; once(); never();';
    const code = markScopes(CODE, [bodyOf("never"), bodyOf("never")], "src/some.ts", marks);
    run("some", code, program);

    expect(reached(marks)).toEqual(new Set(["src/some.ts:-1", `src/some.ts:${bodyOf("never")}`]));
    expect(code.split("__borosReached(").length - 1).toBe(3);
  });

  it("has the lines of the code where they were, so that what a test says of a line is still true", () => {
    const code = markScopes(CODE, [bodyOf("once"), bodyOf("never"), bodyOf("arrow")], "src/lines.ts", marks);
    const lines = code.split("\n");
    expect(lines).toHaveLength(CODE.split("\n").length);
    expect(lines.slice(1, 3)).toEqual(CODE.split("\n").slice(1, 3));
  });

  it("can be called by another file before it is done loading, as when two files need each other", () => {
    forget(marks);
    const first =
      'import { second } from "./ring-b.mjs";\nexport function hello() {\n  return "hello";\n}\nexport const b = second;';
    const place = first.indexOf("{", first.indexOf("hello")) + 1;
    writeFileSync(
      join(folder, "ring-b.mjs"),
      'import { hello } from "./ring.mjs";\nexport const second = hello();',
    );
    const printed = run(
      "ring",
      markScopes(first, [place], "src/ring.ts", marks),
      'import { b } from "./ring.mjs"; console.log(b);',
    );

    expect(printed).toBe("hello\n");
    expect(reached(marks)).toEqual(new Set(["src/ring.ts:-1", `src/ring.ts:${place}`]));
  });

  it("keeps the first line first when the system runs the file by that line", () => {
    const program = "#!/usr/bin/env node\nexport const answer = 42;";
    const code = markScopes(program, [], "src/program.ts", marks);
    const [first, second, ...more] = code.split("\n");
    expect(first).toBe("#!/usr/bin/env node");
    expect(more).toEqual([]);
    // The code of the file comes once, after the mark, and nothing of the first line is said again.
    expect(second?.startsWith("function __borosReached(scope) {")).toBe(true);
    expect(second?.endsWith("__borosReached(-1); export const answer = 42;")).toBe(true);
    expect(second?.split("export const answer").length).toBe(2);
    expect(second).not.toContain("#!");
  });

  it("goes on working when its marks cannot be written", () => {
    const nowhere = join(folder, "no-such-folder", "marks");
    const printed = run(
      "lost",
      markScopes(CODE, [bodyOf("once")], "src/lost.ts", nowhere),
      'import { once } from "./lost.mjs"; console.log(once());',
    );
    expect(printed).toBe("once\n");
  });
});

describe("the marks of a run", () => {
  it("are none when nothing ran, and none after they are forgotten", () => {
    expect(reached(join(folder, "never-written"))).toEqual(new Set());
    writeFileSync(marks, "0:1\n0:2\n");
    expect(reached(marks)).toEqual(new Set(["0:1", "0:2"]));
    forget(marks);
    expect(reached(marks)).toEqual(new Set());
  });
});

describe("the marks of a run that cannot be read", () => {
  it("are a failure, and are not taken for none", () => {
    const unreadable = join(folder, "marks-that-are-a-folder");
    mkdirSync(unreadable);

    expect(() => reached(unreadable)).toThrow("EISDIR");
  });

  it("are none when a file stands where their folder would be", () => {
    writeFileSync(join(folder, "a-file"), "");

    expect(reached(join(folder, "a-file", "marks"))).toEqual(new Set());
  });
});

describe("a file broken at its top", () => {
  it("fails as soon as it is loaded, saying why, before any line of its own runs", () => {
    writeFileSync(join(folder, "broken.mjs"), brokenAtTop('console.log("ran");\nexport const a = 1;'));
    const program =
      'import("./broken.mjs").then(() => console.log("loaded"), (error) => console.log(error.message));';
    writeFileSync(join(folder, "broken-main.mjs"), program);
    const printed = execFileSync(process.execPath, [join(folder, "broken-main.mjs")], { encoding: "utf8" });
    expect(printed).toBe(
      "boros-mutation: this file is broken at its top, and a test that loads it has to fail\n",
    );
  });

  it("keeps its lines where they were, and the first one first when the system runs the file by it", () => {
    expect(brokenAtTop("a();\nb();").split("\n")).toEqual([
      'throw new Error("boros-mutation: this file is broken at its top, and a test that loads it has to fail"); a();',
      "b();",
    ]);
    const [first, second] = brokenAtTop("#!/usr/bin/env node\na();").split("\n");
    expect(first).toBe("#!/usr/bin/env node");
    expect(second?.startsWith('throw new Error("boros-mutation:')).toBe(true);
    expect(second?.endsWith(" a();")).toBe(true);
  });
});
