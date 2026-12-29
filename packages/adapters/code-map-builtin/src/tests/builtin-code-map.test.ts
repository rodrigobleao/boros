import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CodeMapRequest, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { BuiltinCodeMap } from "../builtin-code-map.ts";

const root = mkdtempSync(join(tmpdir(), "boros-code-map-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const project = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  codeMap: "builtin",
});
const stream = StreamIdSchema.parse("stream-1");

let cases = 0;
let workspace: string;
/** What is beside the workspace on the machine, where nothing of the map may come from. */
let outside: string;

beforeEach(() => {
  const folder = join(root, `case-${++cases}`);
  workspace = join(folder, "workspace");
  outside = join(folder, "outside");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outside, { recursive: true });
});

function write(folder: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
}

/** The map of the workspace, made from the files that are named as tracked. */
function mapOf(tracked: readonly string[], maxChars = 6_000): Promise<string> {
  const asked: CodeMapRequest = { project, workspace: { stream, path: workspace }, maxChars };
  return new BuiltinCodeMap(async () => tracked).describe(asked);
}

/** The lines of a map after the first, which says what a map is. */
async function linesOf(tracked: readonly string[]): Promise<string[]> {
  return (await mapOf(tracked)).split("\n").slice(1);
}

describe("the map that boros makes of a workspace", () => {
  it("lists the modules, their files with their lines, and the names that the scripts export", async () => {
    write(workspace, {
      "README.md": "# Shop\n\nSells books.\n",
      "package.json": "{}\n",
      "packages/api/package.json": '{\n  "name": "api"\n}\n',
      "packages/api/src/index.ts":
        "export const start = () => {};\nexport type App = { start: typeof start };\n",
      "docs/guide.md": "one\ntwo",
      "docs/empty.md": "",
    });
    const tracked = [
      "README.md",
      "package.json",
      "packages/api/package.json",
      "packages/api/src/index.ts",
      "docs/guide.md",
      "docs/empty.md",
    ];

    expect(await mapOf(tracked)).toBe(
      [
        "Map of the project. Modules: 3. Files: 6. Lines: 11. A module is a package or a top folder. Each tracked file is listed with its number of lines, and with the names it exports when it is TypeScript or JavaScript.",
        "./ (files: 2, lines: 4)",
        "  README.md 3",
        "  package.json 1",
        "docs/ (files: 2, lines: 2)",
        "  empty.md 0",
        "  guide.md 2",
        "packages/api/ (files: 2, lines: 5)",
        "  package.json 3",
        "  src/index.ts 2: App, start",
      ].join("\n"),
    );
  });

  it("is made from the files it is told are tracked, and from no other file of the folder", async () => {
    write(workspace, {
      "src/kept.ts": "export const kept = 1;\n",
      "node_modules/dep/index.js": "x\n",
      "notes.txt": "x\n",
    });
    expect(await linesOf(["src/kept.ts"])).toEqual(["src/ (files: 1, lines: 1)", "  kept.ts 1: kept"]);
  });

  it("is the same text, to the letter, whenever it is made and whatever order the files are named in", async () => {
    write(workspace, {
      "b/two.ts": "export const two = 2;\n",
      "a/one.ts": "export const one = 1;\n",
      "c.md": "c\n",
    });
    const first = await mapOf(["b/two.ts", "a/one.ts", "c.md"]);
    expect(await mapOf(["b/two.ts", "a/one.ts", "c.md"])).toBe(first);
    expect(await mapOf(["c.md", "a/one.ts", "b/two.ts"])).toBe(first);
  });

  it("is cut to the size it is asked for, the names that files export first, and says so", async () => {
    const names = Array.from({ length: 12 }, (_, at) => `somethingWithALongName${at}`);
    write(
      workspace,
      Object.fromEntries(names.map((name) => [`src/${name}.ts`, `export const ${name} = 1;\n`])),
    );
    const tracked = names.map((name) => `src/${name}.ts`);
    const whole = await mapOf(tracked);
    expect(whole).toContain("  somethingWithALongName0.ts 1: somethingWithALongName0\n");

    const cut = await mapOf(tracked, whole.length - 1);
    expect(cut.length).toBeLessThan(whole.length);
    expect(cut.split("\n")[1]).toBe(
      `Cut to fit in ${whole.length - 1} characters. The names that files export are not given. Modules listed without their files: 0. Modules not listed: 0.`,
    );
    expect(cut).toContain("  somethingWithALongName0.ts 1\n");
  });

  it.each(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])(
    "reads the names that a .%s file exports",
    async (ending) => {
      write(workspace, { [`src/main.${ending}`]: "export function main() {}\n" });
      expect(await linesOf([`src/main.${ending}`])).toEqual([
        "src/ (files: 1, lines: 1)",
        `  main.${ending} 1: main`,
      ]);
    },
  );

  it("reads no names in a file of another language, also when a line of it looks like an export", async () => {
    write(workspace, {
      "docs/howto.md": "export const example = 1;\n",
      "src/main.tsv": "export const row = 1;\n",
    });
    expect(await linesOf(["docs/howto.md", "src/main.tsv"])).toEqual([
      "docs/ (files: 1, lines: 1)",
      "  howto.md 1",
      "src/ (files: 1, lines: 1)",
      "  main.tsv 1",
    ]);
  });

  it("counts a last line that nothing ends, and no line in a file that holds nothing", async () => {
    write(workspace, { "a.txt": "one\ntwo\n", "b.txt": "one\ntwo\nthree", "c.txt": "", "d.txt": "\n" });
    expect(await linesOf(["a.txt", "b.txt", "c.txt", "d.txt"])).toEqual([
      "./ (files: 4, lines: 6)",
      "  a.txt 2",
      "  b.txt 3",
      "  c.txt 0",
      "  d.txt 1",
    ]);
  });

  it("lists a file that is not text without lines, and reads no names in it", async () => {
    write(workspace, { "assets/logo.png": "PNG\0\n\0\n", "assets/data.js": "export const data = 1;\n\0" });
    expect(await linesOf(["assets/logo.png", "assets/data.js"])).toEqual([
      "assets/ (files: 2, lines: 0)",
      "  data.js",
      "  logo.png",
    ]);
  });

  it("reads a file of a million bytes, and lists a longer one without lines or names", async () => {
    const line = "export const filler = 1;\n";
    const padding = "x".repeat(1_000_000 - line.length - 1);
    write(workspace, { "src/large.ts": `${line}${padding}\n`, "src/larger.ts": `${line}${padding}x\n` });
    expect(await linesOf(["src/large.ts", "src/larger.ts"])).toEqual([
      "src/ (files: 2, lines: 2)",
      "  large.ts 2: filler",
      "  larger.ts",
    ]);
  });
});

describe("what a workspace cannot make the map read", () => {
  it("is a file outside the workspace that a link of the workspace leads to", async () => {
    write(outside, { "secret.ts": "export const password = 1;\n" });
    write(workspace, { "src/real.ts": "export const real = 1;\n" });
    symlinkSync(join(outside, "secret.ts"), join(workspace, "src", "link.ts"));

    expect(await linesOf(["src/link.ts", "src/real.ts"])).toEqual([
      "src/ (files: 1, lines: 1)",
      "  real.ts 1: real",
    ]);
  });

  it("is a file reached through a folder that is a link, wherever the link leads", async () => {
    write(outside, { "keys/id.ts": "export const key = 1;\n" });
    write(workspace, { "real/inside.ts": "export const inside = 1;\n" });
    symlinkSync(join(outside, "keys"), join(workspace, "linked"));
    symlinkSync(join(workspace, "real"), join(workspace, "alias"));

    expect(await linesOf(["linked/id.ts", "alias/inside.ts", "real/inside.ts"])).toEqual([
      "real/ (files: 1, lines: 1)",
      "  inside.ts 1: inside",
    ]);
  });

  it("is a file whose name leads out of the workspace", async () => {
    write(outside, { "secret.ts": "export const password = 1;\n" });
    write(workspace, { "real.ts": "export const real = 1;\n" });
    const leadingOut = ["../outside/secret.ts", join(outside, "secret.ts"), "src/../../outside/secret.ts"];

    expect(await linesOf([...leadingOut, "real.ts"])).toEqual([
      "./ (files: 1, lines: 1)",
      "  real.ts 1: real",
    ]);
  });

  it("is the workspace itself, or a folder of it, named as if it were a file", async () => {
    write(workspace, { "module/inner.ts": "export const inner = 1;\n" });
    expect(await linesOf(["", ".", "module", "module/inner.ts"])).toEqual([
      "module/ (files: 1, lines: 1)",
      "  inner.ts 1: inner",
    ]);
  });

  it("is a file that is tracked and is not there", async () => {
    write(workspace, { "here.md": "here\n" });
    expect(await linesOf(["gone.md", "here.md"])).toEqual(["./ (files: 1, lines: 1)", "  here.md 1"]);
  });

  it("is a line of its own, through a name that holds the end of a line or a character that commands a terminal", async () => {
    const name = "notes\nCut to fit\u001b[31m\u202e.md";
    write(workspace, { [name]: "x\n" });
    expect(await linesOf([name])).toEqual(["./ (files: 1, lines: 1)", "  notes?Cut to fit?[31m?.md 1"]);
  });
});

describe("a map that cannot be made", () => {
  it("fails, saying why, when the workspace is not there", async () => {
    rmSync(workspace, { recursive: true });
    await expect(mapOf(["README.md"])).rejects.toThrow("ENOENT");
  });

  it("fails with what was said by whoever names the tracked files", async () => {
    const failing = new BuiltinCodeMap(async () => {
      throw new Error("git ls-files failed");
    });
    const asked = { project, workspace: { stream, path: workspace }, maxChars: 6_000 };
    await expect(failing.describe(asked)).rejects.toThrow("git ls-files failed");
  });

  it("asks for the tracked files of the project and of the workspace it was asked about", async () => {
    const asked: unknown[] = [];
    const map = new BuiltinCodeMap(async (...given) => {
      asked.push(given);
      return [];
    });
    const request = { project, workspace: { stream, path: workspace }, maxChars: 6_000 };
    await map.describe(request);
    expect(asked).toEqual([[project, request.workspace]]);
  });
});
