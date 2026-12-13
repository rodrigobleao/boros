import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Settings } from "@boros/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { brain, git } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { SettingsStore } from "../settings/store";
import { checkCriteria, proofSection, quickChecks, sandboxedCheckExec, touchedPackages } from "./proof";

function repo(files: Record<string, string>): string {
  const dir = tempDir("proof");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return dir;
}

describe("the criteria map", () => {
  const files = {
    "src/a.test.ts": `describe("auth", () => { it('rejects an \\'old\\' token', () => {}); });\n`,
  };
  const check = (acceptance: string[], criteria: unknown) =>
    checkCriteria(new Git(repo(files)), acceptance, criteria);

  it("accepts a test found in the tree and a reasoned exception", async () => {
    const r = await check(
      ["rejects old tokens", "documented"],
      [
        { criterion: 1, file: "src/a.test.ts", test: "auth > rejects an 'old' token" },
        { criterion: 2, untested: "wording of the README" },
      ],
    );
    expect(r.problems).toEqual([]);
    expect(r.entries).toHaveLength(2);
  });

  it("names a criterion the map misses", async () => {
    const r = await check(["one", "two"], [{ criterion: 1, untested: "docs" }]);
    expect(r.problems).toEqual([`Criterion 2 is not in the map: "two"`]);
  });

  it("counts 'CI is green' and 'the checks pass' as proven by the merge gate", async () => {
    const r = await check(
      ["rejects old tokens", "CI is green.", "The project's checks pass.", "the checks pass"],
      [{ criterion: 1, file: "src/a.test.ts", test: "auth > rejects an 'old' token" }],
    );
    expect(r.problems).toEqual([]);
  });

  it("still requires a test for a compound criterion that adds behaviour to 'CI is green'", async () => {
    const r = await check(["CI is green and the login page rejects expired tokens"], []);
    expect(r.problems).toHaveLength(1);
  });

  it("still requires a test for a criterion that only mentions the checks", async () => {
    const r = await check(["Lint passes for the checks module and reports every rule"], []);
    expect(r.problems).toHaveLength(1);
  });

  it("names a test absent from the tree, and a file outside it", async () => {
    const r = await check(
      ["one"],
      [
        { criterion: 1, file: "src/a.test.ts", test: "does something else" },
        { criterion: 1, file: "../../etc/hosts", test: "localhost" },
      ],
    );
    expect(r.problems).toHaveLength(2);
    expect(r.entries).toEqual([]);
  });

  it("refuses an unreadable map or entry", async () => {
    expect((await check(["one"], "all of them")).problems[0]).toContain("not a list");
    expect((await check(["one"], [{ criterion: 1 }])).problems[0]).toContain("cannot be read");
  });

  it("lists each criterion with its test", () => {
    const section = proofSection(["one", "two"], [{ criterion: 2, file: "t.ts", test: "works" }]);
    expect(section).toContain("1. one\n2. two\n   - test: `t.ts` > works");
  });
});

describe("the quick re-run", () => {
  const manifest = (scripts: Record<string, string>) => JSON.stringify({ scripts });
  const files = {
    "package.json": manifest({ lint: "true" }),
    "apps/web/package.json": manifest({ lint: "true", typecheck: "true", test: "true" }),
    "apps/web/src/a.ts": "a\n",
    "docs/x.md": "x\n",
  };

  it("takes the nearest package of each changed source file, none for documents", () => {
    const dir = repo(files);
    expect(touchedPackages(dir, ["apps/web/src/a.ts", "docs/x.md"])).toEqual(["apps/web"]);
    expect(touchedPackages(dir, ["docs/x.md"])).toEqual([]);
  });

  it("runs lint and typecheck of the touched packages and reports the ones that fail", async () => {
    const dir = repo(files);
    const ran: string[] = [];
    const r = await quickChecks(dir, ["apps/web/src/a.ts"], async (_cmd, args) => {
      ran.push(args.join(" "));
      return args[1] === "typecheck" ? { ok: false, out: "TS2322" } : { ok: true, out: "" };
    });
    expect(ran).toEqual(["run lint", "run typecheck"]);
    expect(r.failures).toEqual(["`typecheck` of apps/web fails:\nTS2322"]);
  });

  describe("a half-installed node_modules", () => {
    const dir = () => repo(files);
    const pkgs = "error TS2307: Cannot find module 'vitest' or its corresponding type declarations.";
    const rel = "error TS2307: Cannot find module './gone' or its corresponding type declarations.";
    const typecheck = (out: string) => async (_c: string, args: string[]) =>
      args[1] === "typecheck" ? { ok: false, out } : { ok: true, out: "" };

    it("does not hand TS2307 for package specifiers to the fang as a code failure", async () => {
      const r = await quickChecks(dir(), ["apps/web/src/a.ts"], typecheck(`a.ts(1,1): ${pkgs}`));
      expect(r.failures).toEqual([]);
      expect(r.skipped[0]).toContain("install --frozen-lockfile --force");
    });

    it("still fails a relative import of the card's own code", async () => {
      const r = await quickChecks(
        dir(),
        ["apps/web/src/a.ts"],
        typecheck(`a.ts(1,1): ${rel}\na.ts(2,1): ${pkgs}`),
      );
      expect(r.failures).toHaveLength(1);
      expect(r.skipped).toEqual([]);
    });

    it("repairs once and does not repeat the repair when the recheck fails the same way", async () => {
      let repairs = 0;
      const r = await quickChecks(
        dir(),
        ["apps/web/src/a.ts", "apps/web/src/b.ts"],
        typecheck(pkgs),
        async () => {
          repairs++;
          return true;
        },
      );
      expect(repairs).toBe(1);
      expect(r.failures).toEqual([]);
      expect(r.skipped).toHaveLength(1);
    });
  });

  // Built in a hook: folders made while the file is collected are left behind by a filtered run.
  let settings: Settings;
  beforeAll(() => {
    settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(tempDir("proof-settings"), "settings.yaml"),
      changelogFile: join(tempDir("proof-log"), "changelog.jsonl"),
    }).get();
  });

  /** A stand-in for sandbox-exec: it drops `-p <profile>` and runs the command. */
  function fakeSandbox(): string {
    const path = join(tempDir("proof-sandbox"), "sandbox-exec");
    writeFileSync(path, '#!/bin/sh\nshift 2\nexec "$@"\n');
    chmodSync(path, 0o755);
    return path;
  }

  const run = async (script: string, installed = true, sandbox = fakeSandbox()) => {
    const dir = repo({ "package.json": manifest({ lint: script }) });
    if (installed) mkdirSync(join(dir, "node_modules"));
    return sandboxedCheckExec(settings, dir, sandbox)("npm", ["run", "lint"], dir);
  };

  it("tells a failing script from a passing one", async () => {
    expect(await run("exit 0")).toMatchObject({ ok: true });
    const failed = await run("echo bad import; exit 1");
    expect(failed).toMatchObject({ ok: false, out: "bad import" });
    expect(failed.skipped).toBeUndefined();
  });

  it("gives the script nothing of the heart's environment", async () => {
    process.env.BOROS_PROOF_SECRET = "s3cret";
    try {
      const r = await run('echo "[$BOROS_PROOF_SECRET]"');
      expect(r.out).toBe("[]");
    } finally {
      delete process.env.BOROS_PROOF_SECRET;
    }
  });

  it("says nothing about the code when the check cannot run", async () => {
    expect((await run("exit 1", false)).skipped).toContain("not installed");
    expect((await run("exit 1", true, "/no/sandbox-exec")).skipped).toContain("no sandbox");
    expect((await run("no-such-linter")).skipped).toContain("could not run");
    expect((await run("echo EPERM; exit 1")).skipped).toContain("could not run");
  });
});
