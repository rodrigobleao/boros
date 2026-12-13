/**
 * What a fang's work must prove before its pull request opens (HEART-115): a test for every acceptance criterion,
 * found in the tree, and lint and typecheck of the packages it touched passing in a quick re-run by the heart.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Settings } from "@boros/shared";
import { z } from "zod";
import { SANDBOX_EXEC } from "../evals/run";
import type { Git } from "../git";
import { buildPolicy, seatbeltProfile } from "../sandbox/policy";

const CriterionRef = z.number().int().min(1);

/** One entry of a report's criteria map: the test of a criterion, or why no test can cover it. */
const ProofEntry = z.union([
  z.object({
    criterion: CriterionRef,
    test: z.string().trim().min(1).max(500),
    file: z.string().trim().min(1).max(300),
  }),
  z.object({ criterion: CriterionRef, untested: z.string().trim().min(1).max(500) }),
]);
export type ProofEntry = z.infer<typeof ProofEntry>;

/** Whether `content` holds the test `name`; `describe > it` names are matched part by part. */
function holdsTest(content: string, name: string): boolean {
  const plain = content.replace(/\\(["'`])/g, "$1");
  return name
    .split(" > ")
    .every((part) => part.trim() !== "" && (content.includes(part.trim()) || plain.includes(part.trim())));
}

/**
 * A criterion the merge gate proves: CI runs the project's checks on every pull request and no merge happens
 * without them, so no test can cover "CI is green" or "the project's checks pass" (FIX-239).
 */
const MERGE_GATE =
  /^\s*(?:ci\s+is\s+green|(?:the\s+)?(?:project'?s\s+)?(?:checks|ci)\s+(?:pass|is\s+green|are\s+green))\s*[.!]?\s*$/i;

/** Whether the criterion only asks for what the merge gate already proves. */
export function provenByMergeGate(criterion: string): boolean {
  return MERGE_GATE.test(criterion);
}

/**
 * Check a report's criteria map against the card's criteria (numbered from 1) and the committed tree. Resolves with
 * the entries that hold and what is missing.
 */
export async function checkCriteria(
  git: Git,
  acceptance: string[],
  criteria: unknown,
): Promise<{ entries: ProofEntry[]; problems: string[] }> {
  const entries: ProofEntry[] = [];
  const problems: string[] = [];
  const named = new Set<number>();
  const items = Array.isArray(criteria) ? criteria : [];
  if (!Array.isArray(criteria)) problems.push("`criteria` is not a list.");
  for (const [i, item] of items.entries()) {
    const read = ProofEntry.safeParse(item);
    if (!read.success) {
      problems.push(
        `Entry ${i + 1} of \`criteria\` cannot be read: give "criterion" with "test" and "file", or with "untested".`,
      );
      continue;
    }
    const entry = read.data;
    if (entry.criterion > acceptance.length) continue;
    named.add(entry.criterion);
    if ("test" in entry) {
      // Read from the committed tree, never from the disk: a path cannot lead outside the repository.
      const blob = await git.tryRun("show", `HEAD:${entry.file}`);
      if (!blob.ok || !holdsTest(blob.out, entry.test)) {
        problems.push(
          `Criterion ${entry.criterion} names the test "${entry.test}" in ${entry.file}, which is not in the tree.`,
        );
        continue;
      }
    }
    entries.push(entry);
  }
  acceptance.forEach((text, i) => {
    if (!named.has(i + 1) && !provenByMergeGate(text))
      problems.push(`Criterion ${i + 1} is not in the map: "${text}"`);
  });
  return { entries, problems };
}

/** The criteria map as the pull request body and the reviewer's brief show it; empty without entries. */
export function proofSection(acceptance: string[], entries: ProofEntry[]): string {
  if (entries.length === 0) return "";
  const lines = acceptance.flatMap((text, i) => {
    const own = entries.filter((e) => e.criterion === i + 1);
    return [
      `${i + 1}. ${text}`,
      ...own.map((e) =>
        "test" in e ? `   - test: \`${e.file}\` > ${e.test}` : `   - no test: ${e.untested}`,
      ),
    ];
  });
  return ["### Acceptance criteria and their tests", "", ...lines].join("\n");
}

/** The scripts of a touched package the heart runs again. */
const CHECK_SCRIPTS = ["lint", "typecheck"] as const;

/** Files whose change can break a package's lint or typecheck. */
const SOURCE = /\.([cm]?[jt]sx?|json|css|vue|svelte)$/;

function scriptsOf(dir: string): Record<string, unknown> {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return typeof manifest?.scripts === "object" && manifest.scripts !== null ? manifest.scripts : {};
  } catch {
    // Unreadable manifest: there is no script to run, and the project's CI judges it.
    return {};
  }
}

/** The packages (nearest `package.json`) of the changed source files, as folders relative to the worktree. */
export function touchedPackages(worktree: string, changed: string[]): string[] {
  const found = new Set<string>();
  for (const file of changed.filter((f) => SOURCE.test(f))) {
    let dir = dirname(file);
    while (dir !== "." && !existsSync(join(worktree, dir, "package.json"))) dir = dirname(dir);
    if (existsSync(join(worktree, dir, "package.json"))) found.add(dir);
  }
  return [...found].sort();
}

/** Runs one check; `skipped` says why it could not tell anything about the code. */
export type CheckExec = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ ok: boolean; out: string; skipped?: string }>;

/**
 * Whether a failed check's output only says a package is missing from `node_modules` (every `error TS…` is TS2307
 * for a package specifier): a half-installed tree, not a fault of the card's code. A relative import that cannot be
 * found is the card's own code and never counts.
 */
export function brokenInstall(out: string): boolean {
  const errors = out.split("\n").filter((l) => /\berror TS\d+:/.test(l));
  if (errors.length === 0) return false;
  return errors.every((l) => {
    const m = /\berror TS2307: Cannot find module '([^']+)'/.exec(l);
    return m !== null && !/^[./]/.test(m[1] ?? "");
  });
}

/** Run `lint` and `typecheck` of every touched package that has them. */
export async function quickChecks(
  worktree: string,
  changed: string[],
  exec: CheckExec,
  /** Repairs the install of a package folder once; resolves true when it did something. */
  repair?: (dir: string) => Promise<boolean>,
): Promise<{ failures: string[]; skipped: string[] }> {
  let repaired = false;
  const failures: string[] = [];
  const skipped: string[] = [];
  for (const pkg of touchedPackages(worktree, changed)) {
    const dir = join(worktree, pkg);
    const scripts = scriptsOf(dir);
    for (const script of CHECK_SCRIPTS) {
      if (typeof scripts[script] !== "string") continue;
      const name = `\`${script}\` of ${pkg === "." ? "the root package" : pkg}`;
      let r = await exec("npm", ["run", script], dir);
      if (!r.skipped && !r.ok && brokenInstall(r.out)) {
        // Once per run: a second repair would loop on an install that stays broken.
        if (repair && !repaired) {
          repaired = true;
          if (await repair(dir)) r = await exec("npm", ["run", script], dir);
        }
        if (!r.skipped && !r.ok && brokenInstall(r.out)) {
          skipped.push(
            `${name}: its dependencies are half-installed (TS2307 for packages): delete node_modules, apps/*/node_modules and packages/*/node_modules, then run \`CI=true npx -y pnpm@10.28.0 install --frozen-lockfile --force\``,
          );
          continue;
        }
      }
      if (r.skipped) skipped.push(`${name}: ${r.skipped}`);
      else if (!r.ok) failures.push(`${name} fails:\n${r.out.slice(-3_000)}`);
    }
  }
  return { failures, skipped };
}

const CHECK_TIMEOUT_MS = 10 * 60_000;

/** Output that says the machine or the sandbox stopped the check, not the code. */
const NOT_THE_CODE = /ERR_PNPM_|Operation not permitted|\bEPERM\b|ENOTFOUND|EAI_AGAIN|^sandbox-exec:/m;

/**
 * The default check runner. The script is code the fang wrote, so it runs under `sandbox-exec` with an executor's
 * policy over the worktree, without network and with nothing of the heart's environment. The script is run by the
 * shell with the packages' `node_modules/.bin` on PATH, so no package manager installs or downloads anything.
 */
export function sandboxedCheckExec(
  settings: Settings,
  worktree: string,
  sandboxExec: string = SANDBOX_EXEC,
): CheckExec {
  return async (_cmd, args, cwd) => {
    const script = scriptsOf(cwd)[args.at(-1) ?? ""];
    if (typeof script !== "string") return { ok: true, out: "", skipped: "no such script" };
    if (!existsSync(sandboxExec)) return { ok: false, out: "", skipped: "no sandbox on this machine" };
    const modules = [cwd, worktree].map((d) => join(d, "node_modules"));
    if (!modules.some((d) => existsSync(d)))
      return { ok: false, out: "", skipped: "its dependencies are not installed" };
    const temp = mkdtempSync(join(tmpdir(), "boros-check-"));
    try {
      const policy = buildPolicy({
        settings,
        runtime: "fake",
        level: "executor",
        project: null,
        storesDir: "",
        workDir: realpathSync(worktree),
        readDirs: [],
        allowWebSearch: false,
        tempDir: temp,
      });
      const env: Record<string, string> = {
        CI: "1",
        ...policy.env,
        PATH: [...modules.map((d) => join(d, ".bin")), process.env.PATH ?? ""].join(":"),
      };
      for (const name of ["HOME", "LANG"]) {
        const value = process.env[name];
        if (value !== undefined) env[name] = value;
      }
      const profile = `${seatbeltProfile(policy)}\n(deny network*)`;
      return await new Promise((resolve) => {
        execFile(
          sandboxExec,
          ["-p", profile, "/bin/sh", "-c", script],
          { cwd, env, timeout: CHECK_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
          (err, stdout, stderr) => {
            const out = `${stdout}${stderr}`.trim();
            if (!err) return resolve({ ok: true, out });
            // A number is the script's exit code; 126 and 127 mean a command could not be run at all.
            const ran = typeof err.code === "number" && err.code !== 126 && err.code !== 127;
            if (ran && !NOT_THE_CODE.test(out)) return resolve({ ok: false, out });
            resolve({ ok: false, out, skipped: `it could not run here (${out.slice(-200) || err.message})` });
          },
        );
      });
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}

/** The one message that sends a fang back before its pull request. */
export function proofMessage(missing: string[], failures: string[]): string {
  return [
    "boros does not open the pull request yet:",
    ...(missing.length > 0 ? ["", "The criteria map is incomplete:", ...missing.map((m) => `- ${m}`)] : []),
    ...(failures.length > 0
      ? [
          "",
          "The heart ran these checks again and they fail (a failure you cannot fix within your write scope: report_bug):",
          ...failures.map((f) => `- ${f}`),
        ]
      : []),
    "",
    "Fix this, then finish with the boros-report block, with the complete `criteria` map.",
  ].join("\n");
}
